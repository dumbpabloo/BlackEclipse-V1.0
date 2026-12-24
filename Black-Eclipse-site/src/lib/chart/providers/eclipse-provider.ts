'use client';

// ── Eclipse Chart Provider — native ECharts financial chart engine ──────────
// The BlackEclipse-controlled chart. Renders candlestick/OHLC/line/area with a
// volume pane, crosshair, zoom/pan, and a frosted terminal look. Phase 2 adds
// the registry-driven indicator engine with multiple panes (overlay + separate).
// It implements the ChartProvider contract so the ChartWidget can swap it for
// the terminal without changing anything else.

import * as echarts from '@/lib/chart/echarts';
import type { EChartsOption } from 'echarts';
import { getChartPalette, subscribeChartPalette } from '@/lib/chart-palette-store';
import { calculateIndicator } from '@/lib/chart/indicators/registry';
import { normalizePaneHeights } from '@/lib/chart/panes';
import {
  createWorld,
  normalizeSpacing,
  percentToWorld,
  worldToPercent,
  zoomAroundScreen,
  type HorizontalWorld,
} from '@/lib/chart/viewport';
import type {
  ChartBarHighlight, ChartCompareSeries, ChartData, ChartDrawing, ChartIndicatorConfig, ChartPaneLayout,
  ChartProvider, ChartState, ChartType, ChartViewport,
  IndicatorResult, Timeframe,
} from '@/lib/chart/types';
import { applyCandleHighlights, type CandleDatum } from '@/lib/chart/highlights';

/**
 * Chart chrome tuned for the active color scheme. ECharts renders to a
 * canvas, so it cannot read the theme's CSS custom properties directly — the
 * colors are resolved here at render time. Read the `dark` class off <html>
 * (the scheme token the theme store owns) rather than guessing from the
 * background, so the grid/tooltip/axis always match the surrounding chrome.
 */
interface ChartChrome {
  grid: string;
  axis: string;
  axisDim: string;
  pointerBg: string;
  pointerText: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  tooltipShadow: string;
  zoomBg: string;
  tagBg: string;
}

function isLightScheme(): boolean {
  if (typeof document === 'undefined') return false;
  return !document.documentElement.classList.contains('dark');
}

function chartChrome(): ChartChrome {
  if (isLightScheme()) {
    return {
      grid: 'rgba(0,0,0,0.08)',
      axis: 'rgba(63,63,70,0.85)',
      axisDim: 'rgba(63,63,70,0.65)',
      pointerBg: 'rgba(255,255,255,0.92)',
      pointerText: '#18181b',
      tooltipBg: 'rgba(255,255,255,0.72)',
      tooltipBorder: 'rgba(0,0,0,0.12)',
      tooltipText: '#18181b',
      tooltipShadow: '0 8px 30px rgba(0,0,0,0.14), inset 0 1px 0 rgba(255,255,255,0.55)',
      zoomBg: 'rgba(0,0,0,0.05)',
      tagBg: 'rgba(255,255,255,0.94)',
    };
  }
  return {
    grid: 'rgba(255,255,255,0.04)',
    axis: 'rgba(160,160,160,0.8)',
    axisDim: 'rgba(160,160,160,0.5)',
    pointerBg: 'rgba(15,15,15,0.9)',
    pointerText: '#e5e7eb',
    tooltipBg: 'rgba(18,18,20,0.5)',
    tooltipBorder: 'rgba(255,255,255,0.12)',
    tooltipText: '#e5e7eb',
    tooltipShadow: '0 8px 30px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.06)',
    zoomBg: 'rgba(255,255,255,0.02)',
    tagBg: 'rgba(16,16,18,0.92)',
  };
}

interface Pane {
  id: string;
  type: 'main' | 'volume' | 'indicator' | 'tool' | 'surface';
  indicatorId?: string;
  toolId?: string;
  surface?: string;
  height: number; // fraction of chart height
}

export class EclipseChartProvider implements ChartProvider {
  readonly id = 'eclipse' as const;
  readonly label = 'Eclipse Chart';

  private chart: echarts.ECharts | null = null;
  private container: HTMLElement | null = null;
  private ro: ResizeObserver | null = null;
  private unsubscribePalette: (() => void) | null = null;
  // Watches <html class> so a light/dark scheme flip repaints the canvas chrome
  // (grid/axis/tooltip), which cannot track CSS custom properties by itself.
  private themeObserver: MutationObserver | null = null;

  private state: ChartState;
  private data: ChartData | null = null;
  private indicatorResults = new Map<string, IndicatorResult>();
  // Persisted dataZoom window so re-renders (indicator add, resize, etc.)
  // don't snap the user's pan/zoom back to the full range.
  private zoomStart = 0;
  private zoomEnd = 100;
  // False until the user pans/zooms. While false, new data loads show the most
  // recent window (terminal-style) instead of the entire history, so there is
  // room to pan left.
  private userAdjustedZoom = false;
  // Live last price from /api/quote — drawn as a dashed line + tag on the main pane.
  private livePrice: number | null = null;
  // Compare overlays — extra symbols rebased to % change on the main pane.
  private compareSeries: ChartCompareSeries[] = [];
  // Right gutter (px) reserved for the live-price tag; shared with the badge.
  private readonly rightGutter = 54;
  // Dense mode for small multi-chart panels: slimmer axes + fewer labels.
  private compact = false;
  // Linked-chart observers.
  private crosshairCb: ((time: number | null) => void) | null = null;
  private rangeCb: ((range: { start: number; end: number }) => void) | null = null;
  // True while a linked peer is driving our crosshair/range (echo suppression).
  private applyingExternal = false;
  // Bar open timestamps (ms), indexed to the current data — resolves crosshair
  // category indices back to a shared timestamp across instruments.
  private barTimes: number[] = [];
  // Bar-unit viewport: pixels per bar + bars from the live edge. This is the
  // source of truth when set; dataZoom percentages are derived from it.
  private world: HorizontalWorld | null = null;
  private viewportCb: ((viewport: ChartViewport) => void) | null = null;
  // Pane heights are user-resizable; buildPanes() normalizes them.
  private paneHeights: Record<string, number> = {};
  private panesCb: ((panes: ChartPaneLayout[]) => void) | null = null;
  private lastViewportKey = '';

  constructor(initial: ChartState) {
    this.state = { ...initial };
  }

  /** Show the most recent ~90 bars on first load (terminal-style). */
  private defaultZoom(bars: { length: number }): { start: number; end: number } {
    const total = bars.length;
    const visible = Math.min(90, total);
    if (total <= visible) return { start: 0, end: 100 };
    return { start: +(((total - visible) / total) * 100).toFixed(2), end: 100 };
  }

  /** Expose the live ECharts instance for the drawing overlay. */
  getEChartsInstance(): echarts.ECharts | null {
    return this.chart;
  }

  initialize(container: HTMLElement): void {
    this.container = container;
    this.chart = echarts.init(container, undefined, { renderer: 'canvas' });
    this.ro = new ResizeObserver(() => this.chart?.resize());
    this.ro.observe(container);
    // Track the user's zoom window so re-renders preserve it, and keep the
    // bar-unit world in sync so footprint/axis maths has px-per-bar.
    this.chart.on('datazoom', (e: unknown) => {
      const batch = (e as { batch?: Array<{ start?: number; end?: number }> }).batch;
      const first = batch?.[0] ?? (e as { start?: number; end?: number });
      if (first && typeof first.start === 'number') this.zoomStart = first.start;
      if (first && typeof first.end === 'number') this.zoomEnd = first.end;
      this.userAdjustedZoom = true;
      const world = this.worldFromZoom();
      if (world) this.world = world;
      if (!this.applyingExternal) this.rangeCb?.({ start: this.zoomStart, end: this.zoomEnd });
      this.emitViewport();
    });
    // Crosshair moves → resolve the category index to a bar timestamp so linked
    // charts can snap to the same moment in time.
    this.chart.on('updateAxisPointer', (e: unknown) => {
      if (!this.crosshairCb) return;
      const idx = (e as { axesInfo?: Array<{ value?: unknown; axisDim?: string }> }).axesInfo
        ?.find((a) => a.axisDim === 'x')?.value;
      const i = typeof idx === 'number' ? idx : null;
      const t = i != null ? this.barTimes[i] ?? null : null;
      if (!this.applyingExternal) this.crosshairCb(t);
    });
    this.unsubscribePalette?.();
    this.unsubscribePalette = subscribeChartPalette(() => {
      this.recomputeIndicators();
      this.render();
    });
    // Repaint when the scheme flips so chrome colors stay in sync.
    if (typeof MutationObserver !== 'undefined') {
      this.themeObserver = new MutationObserver(() => this.render());
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
    this.recomputeIndicators();
    this.render();
  }

  destroy(): void {
    this.unsubscribePalette?.();
    this.unsubscribePalette = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.ro?.disconnect();
    this.ro = null;
    this.chart?.dispose();
    this.chart = null;
    this.container = null;
  }

  setSymbol(symbol: string, market: string): void {
    if (this.state.symbol !== symbol || this.state.market !== market) {
      this.zoomStart = 0;
      this.zoomEnd = 100;
      this.userAdjustedZoom = false;
      this.world = null;
      this.livePrice = null;
    }
    this.state.symbol = symbol;
    this.state.market = market;
  }

  setTimeframe(timeframe: Timeframe): void {
    if (this.state.timeframe !== timeframe) {
      this.zoomStart = 0;
      this.zoomEnd = 100;
      this.userAdjustedZoom = false;
      this.world = null;
    }
    this.state.timeframe = timeframe;
  }

  setData(data: ChartData): void {
    this.data = data;
    // Resolve each bar's timestamp for crosshair linking. Intraday bars carry
    // `time`; daily bars fall back to their date parsed as UTC midnight.
    this.barTimes = data.bars.map((b) => b.time ?? Date.parse(`${b.date}T00:00:00Z`));
    if (!this.userAdjustedZoom) {
      const z = this.defaultZoom(data.bars);
      this.zoomStart = z.start;
      this.zoomEnd = z.end;
      this.world = null;
    }
    this.recomputeIndicators();
    this.render();
  }

  /** Replace the per-bar colour highlights (response block `financial_chart`). */
  setHighlights(highlights: ChartBarHighlight[]): void {
    this.state.highlights = highlights;
    this.render();
  }

  setLivePrice(price: number | null): void {
    if (price === this.livePrice) return;
    this.livePrice = price;
    this.render();
  }

  setCompare(series: ChartCompareSeries[]): void {
    this.compareSeries = series;
    this.render();
  }
  addIndicator(config: ChartIndicatorConfig): void {
    if (this.state.indicators.some((i) => i.id === config.id)) return;
    this.state.indicators = [...this.state.indicators, config];
    this.recomputeIndicators();
    this.render();
  }

  removeIndicator(id: string): void {
    this.state.indicators = this.state.indicators.filter((i) => i.id !== id);
    this.indicatorResults.delete(id);
    this.render();
  }

  addDrawing(drawing: ChartDrawing): void {
    this.state.drawings = [...this.state.drawings, drawing];
    this.render();
  }
  removeDrawing(id: string): void {
    this.state.drawings = this.state.drawings.filter((d) => d.id !== id);
    this.render();
  }

  setChartType(type: ChartType): void {
    this.state.chartType = type;
    this.render();
  }

  /** Toggle the volume pane (persisted via ChartState.settings). */
  setShowVolume(show: boolean): void {
    this.state.settings = { ...this.state.settings, showVolume: show };
    this.render();
  }

  resize(): void {
    this.chart?.resize();
    // A resize changes the plot width, so the same px-per-bar implies a new
    // percent window. Re-apply the world instead of letting ECharts stretch it.
    if (this.world) this.setViewport(this.world);
    this.emitViewport();
    this.panesCb?.(this.getPaneLayout());
  }

  /** Plot width available to bars (container minus the right price gutter). */
  private plotWidthPx(): number {
    const width = this.chart?.getWidth() ?? 0;
    const gutter = this.compact ? 52 : this.rightGutter + 14;
    return Math.max(1, width - gutter - 8);
  }

  private worldFromZoom(): HorizontalWorld | null {
    if (this.barTimes.length === 0) return null;
    return percentToWorld(this.zoomStart, this.zoomEnd, this.barTimes.length, this.plotWidthPx());
  }

  private emitViewport(): void {
    if (!this.viewportCb) return;
    const viewport = this.getViewport();
    if (!viewport) return;
    const key = `${viewport.spacing.toFixed(3)}:${viewport.offset.toFixed(3)}`;
    if (key === this.lastViewportKey) return;
    this.lastViewportKey = key;
    this.viewportCb(viewport);
  }

  /** The bar-unit viewport, or null before data/layout exists. */
  getViewport(): ChartViewport | null {
    if (!this.world) return null;
    const spacing = normalizeSpacing(this.world.spacing);
    return {
      spacing,
      offset: this.world.offset,
      live: Math.abs(this.world.offset) < 0.5,
      visibleBars: Math.max(1, this.plotWidthPx() / spacing),
    };
  }

  /** Set the bar-unit viewport and reflect it into ECharts. */
  setViewport(viewport: { spacing: number; offset: number }): void {
    this.world = createWorld(viewport.spacing, viewport.offset);
    this.userAdjustedZoom = true;
    const percent = worldToPercent(this.world, this.barTimes.length, this.plotWidthPx());
    this.zoomStart = percent.start;
    this.zoomEnd = percent.end;
    if (this.chart) {
      this.applyingExternal = true;
      try {
        this.chart.dispatchAction({ type: 'dataZoom', start: percent.start, end: percent.end });
      } finally {
        this.applyingExternal = false;
      }
    }
    this.emitViewport();
  }

  /** Exponential zoom around the plot centre (positive = in). */
  zoomViewport(delta: number): void {
    const world = this.world ?? this.worldFromZoom();
    if (!world) return;
    const rightUnit = Math.max(0, this.barTimes.length - 1) + world.offset;
    const next = zoomAroundScreen(world, rightUnit, this.plotWidthPx() / 2, 0, delta);
    this.setViewport(next);
  }

  /** Pin the newest bar to the right edge, keeping the zoom level. */
  goToLive(): void {
    const world = this.world ?? this.worldFromZoom() ?? createWorld();
    this.setViewport({ spacing: world.spacing, offset: 0 });
  }

  onViewport(cb: (viewport: ChartViewport) => void): void {
    this.viewportCb = cb;
    this.emitViewport();
  }

  /** Zoom the visible window in/out by a multiplicative factor around center. */
  zoomBy(factor: number): void {
    const span = this.zoomEnd - this.zoomStart;
    const center = (this.zoomStart + this.zoomEnd) / 2;
    const nextSpan = Math.max(1, Math.min(100, span * factor));
    let start = center - nextSpan / 2;
    let end = center + nextSpan / 2;
    if (start < 0) { end -= start; start = 0; }
    if (end > 100) { start -= end - 100; end = 100; }
    start = Math.max(0, start);
    this.zoomStart = start;
    this.zoomEnd = end;
    this.chart?.dispatchAction({ type: 'dataZoom', start, end });
    this.world = this.worldFromZoom();
    this.emitViewport();
  }

  /** Pan the visible window left/right by a fraction of the current span. */
  panBy(fraction: number): void {
    const span = this.zoomEnd - this.zoomStart;
    let start = this.zoomStart + span * fraction;
    let end = this.zoomEnd + span * fraction;
    if (start < 0) { end -= start; start = 0; }
    if (end > 100) { start -= end - 100; end = 100; }
    this.zoomStart = Math.max(0, start);
    this.zoomEnd = end;
    this.chart?.dispatchAction({ type: 'dataZoom', start: this.zoomStart, end: this.zoomEnd });
    this.world = this.worldFromZoom();
    this.emitViewport();
  }

  /** Reset the visible window to the full range. */
  resetZoom(): void {
    this.zoomStart = 0;
    this.zoomEnd = 100;
    this.userAdjustedZoom = true;
    this.chart?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    this.world = this.worldFromZoom();
    this.emitViewport();
  }

  getState(): ChartState {
    return { ...this.state };
  }

  restoreState(state: ChartState): void {
    this.state = { ...state };
    this.recomputeIndicators();
    this.render();
  }

  // ── Dense mode + linked charts ─────────────────────────────────────────────

  setCompact(compact: boolean): void {
    if (this.compact === compact) return;
    this.compact = compact;
    this.render();
  }

  onCrosshair(cb: (time: number | null) => void): void {
    this.crosshairCb = cb;
  }

  onRange(cb: (range: { start: number; end: number }) => void): void {
    this.rangeCb = cb;
  }

  /** Move the crosshair to the bar nearest a timestamp (linked crosshair). */
  setCrosshair(time: number | null): void {
    if (!this.chart) return;
    this.applyingExternal = true;
    try {
      if (time == null) {
        this.chart.dispatchAction({ type: 'hideTip' });
      } else {
        const idx = this.nearestBarIndex(time);
        if (idx >= 0) this.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: idx });
      }
    } finally {
      this.applyingExternal = false;
    }
  }

  /** Snap the visible window to a peer's range (linked range). */
  setRange(range: { start: number; end: number }): void {
    if (!this.chart) return;
    this.zoomStart = range.start;
    this.zoomEnd = range.end;
    this.userAdjustedZoom = true;
    this.applyingExternal = true;
    try {
      this.chart.dispatchAction({ type: 'dataZoom', start: range.start, end: range.end });
    } finally {
      this.applyingExternal = false;
    }
    this.world = this.worldFromZoom();
    this.emitViewport();
  }

  private nearestBarIndex(time: number): number {
    if (this.barTimes.length === 0) return -1;
    let best = -1;
    let bestDelta = Infinity;
    for (let i = 0; i < this.barTimes.length; i++) {
      const delta = Math.abs(this.barTimes[i] - time);
      if (delta < bestDelta) { bestDelta = delta; best = i; }
    }
    return best;
  }

  private recomputeIndicators(): void {
    this.indicatorResults.clear();
    if (!this.data) return;
    for (const cfg of this.state.indicators) {
      const result = calculateIndicator(cfg.id, this.data.bars, cfg.settings);
      if (result) this.indicatorResults.set(cfg.id, result);
    }
  }

  private render(): void {
    if (!this.chart) return;
    const data = this.data;
    if (!data || data.bars.length === 0) {
      this.chart.clear();
      return;
    }
    // The bar-unit world is the source of truth: derive the percent window from
    // it so a resize/re-render keeps px-per-bar instead of snapping the zoom.
    if (!this.world) {
      this.world = this.worldFromZoom();
    } else {
      const percent = worldToPercent(this.world, data.bars.length, this.plotWidthPx());
      this.zoomStart = percent.start;
      this.zoomEnd = percent.end;
    }
    try {
      this.chart.setOption(this.buildOption(data), true);
    } catch (err) {
      console.error('[EclipseChart] setOption failed:', err);
    }
    this.emitViewport();
    this.panesCb?.(this.getPaneLayout());
  }

  /** The pane layout, as fractions, for the splitter UI. */
  getPaneLayout(): ChartPaneLayout[] {
    return this.buildPanes().map((pane) => ({
      id: pane.id,
      type: pane.type,
      indicatorId: pane.indicatorId,
      toolId: pane.toolId,
      surface: pane.surface,
      height: pane.height,
    }));
  }

  /** Resize one pane (fraction of the plot). Clamped; buildPanes normalizes. */
  setPaneHeight(id: string, height: number): void {
    if (!Number.isFinite(height)) return;
    this.paneHeights[id] = Math.min(0.6, Math.max(0.05, height));
    this.render();
  }

  onPanesChanged(cb: (panes: ChartPaneLayout[]) => void): void {
    this.panesCb = cb;
    cb(this.getPaneLayout());
  }

  // Build the pane layout: main + volume + any separate-pane indicators.
  // Heights are fractions of the AVAILABLE area (container minus top/bottom
  // margins), and are normalised so the stacked grids never overflow.
  private buildPanes(): Pane[] {
    const separate = this.state.indicators.filter((cfg) => {
      const r = this.indicatorResults.get(cfg.id);
      return r && r.pane === 'separate';
    });

    const panes: Pane[] = [{ id: 'main', type: 'main', height: 0 }];
    // Volume pane is user-toggleable (settings.showVolume, default true).
    if (this.state.settings?.showVolume !== false) {
      panes.push({ id: 'volume', type: 'volume', height: this.paneHeights.volume ?? 0.14 });
    }
    for (const cfg of separate) {
      const id = `ind-${cfg.id}`;
      const result = this.indicatorResults.get(cfg.id);
      panes.push({
        id,
        type: 'indicator',
        indicatorId: cfg.id,
        height: this.paneHeights[id] ?? result?.paneHeight ?? 0.22,
      });
    }

    // Auxiliary panes are clamped and scaled by the shared geometry helper, so
    // the splitter UI and the renderer cannot disagree about the bounds.
    return normalizePaneHeights(
      panes.map((pane) => ({
        id: pane.id,
        type: pane.type,
        indicatorId: pane.indicatorId,
        toolId: pane.toolId,
        surface: pane.surface,
        height: pane.height,
      }))
    );
  }

  private buildOption(data: ChartData): EChartsOption {
    const bars = data.bars;
    // Category labels: intraday bars share a calendar date, so append the
    // bar's time to keep the axis (and hover readout) unambiguous.
    const intraday = (['1m', '3m', '5m', '15m', '30m', '1H', '2H', '4H'] as Timeframe[]).includes(this.state.timeframe);
    const barLabel = (b: ChartData['bars'][number]): string => {
      if (!intraday || b.time == null) return b.date;
      const t = new Date(b.time);
      return `${b.date} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
    };
    const dates = bars.map(barLabel);
    const { candles, lines } = getChartPalette();
    const up = candles.up; const down = candles.down; const primary = lines.primary; const colors = lines.series;
    const type = this.state.chartType;
    const panes = this.buildPanes();
    // Resolve scheme-aware chrome once per build (canvas cannot read CSS vars).
    const chrome = chartChrome();
    const GRID = chrome.grid;
    const AXIS = chrome.axis;

    // Candlestick data: [open, close, low, high] per ECharts convention.
    const candleData = bars.map((b) => [
      b.open ?? b.close,
      b.close,
      b.low ?? b.close,
      b.high ?? b.close,
    ]);
    const closes = bars.map((b) => b.close);
    const volumes = bars.map((b) => b.volume ?? 0);

    // Fold the live quote into the currently-forming (last) candle so the last
    // price line, tag, and candle body all sit at the same level — the terminal
    // does this. Without it the quote (fresher than the delayed candle) floats
    // above the last bar.
    if (this.livePrice != null && Number.isFinite(this.livePrice) && bars.length > 0) {
      const i = bars.length - 1;
      const c = candleData[i];
      candleData[i] = [
        c[0],
        this.livePrice,
        Math.min(c[2], this.livePrice),
        Math.max(c[3], this.livePrice),
      ];
      closes[i] = this.livePrice;
    }
    // ── Grids: one per pane, stacked vertically ────────────────────────────
    const grids: EChartsOption['grid'] = [];
    const xAxes: EChartsOption['xAxis'] = [];
    const yAxes: EChartsOption['yAxis'] = [];
    const series: echarts.SeriesOption[] = [];
    const dataZoomX: number[] = [];
    const titles: NonNullable<EChartsOption['title']>[] = [];

    // Vertical region available to the stacked grids: leave a small top margin
    // and reserve the bottom for the dataZoom slider so nothing overlaps.
    const topMargin = 0.03;
    const bottomMargin = this.compact ? 0.02 : 0.06;
    const available = 1 - topMargin - bottomMargin;
    const gap = this.compact ? 0.01 : 0.02;
    // Right gutter carries the price axis labels AND the live-price tag, so it
    // is a touch wider than a bare axis would need. Applied to every pane so
    // their x-axes stay aligned. Tightened in dense mode.
    const rightGutter = this.compact ? 52 : this.rightGutter + 14;
    const axisFont = this.compact ? 8 : 9;

    let cursor = topMargin;
    panes.forEach((pane, idx) => {
      const h = pane.height * available;
      const gridIdx = idx;
      grids.push({
        left: 8, right: rightGutter, top: `${cursor * 100}%`, height: `${Math.max(0.05, h - gap * available) * 100}%`, containLabel: true,
      });
      xAxes.push({
        type: 'category', data: dates, gridIndex: gridIdx, boundaryGap: true,
        axisLine: { lineStyle: { color: GRID } },
        axisLabel: idx === panes.length - 1
          ? { color: AXIS, fontSize: axisFont, fontFamily: 'monospace' }
          : { show: false },
        axisTick: { show: false },
      });
      dataZoomX.push(gridIdx);

      // Pane label (small, top-left of each sub-pane) so indicators are
      // identifiable at a glance. Hidden in dense mode to protect the candles.
      const paneLabel = pane.type === 'volume'
        ? 'Volume'
        : pane.type === 'indicator' && pane.indicatorId
          ? this.indicatorResults.get(pane.indicatorId)?.series[0]?.label
          : null;
      if (paneLabel) {
        titles.push({
          text: paneLabel,
          left: 12,
          top: `${(cursor + 0.005) * 100}%`,
          textStyle: { color: chrome.axisDim, fontSize: axisFont, fontFamily: 'monospace', fontWeight: 'normal' },
        });
      }

      if (pane.type === 'main') {
        // Price axis sits on the RIGHT (terminal convention) — the y-axis is
        // positioned right and the grid's right gutter reserves room for it plus
        // the live-price tag.
        yAxes.push({
          type: 'value', scale: true, gridIndex: gridIdx, position: 'right',
          splitLine: { lineStyle: { color: GRID } },
          axisLabel: { color: AXIS, fontSize: axisFont, fontFamily: 'monospace', formatter: (v: number) => this.fmt(v), showMaxLabel: !this.compact },
        });
        // Per-bar highlights: ECharts candlestick item style per bar, leaving
        // every non-highlighted bar as the plain [open, close, low, high] tuple.
        const candleItems = applyCandleHighlights(
          candleData,
          this.state.highlights,
          bars,
          dates,
          type,
        );
        const priceSeries = this.priceSeries(type, candleItems, closes, primary, up, down);
        // Attach mark overlays from overlay-pane indicators (e.g. structure).
        if (priceSeries[0]) {
          const marks = this.collectIndicatorMarks();
          if (Object.keys(marks).length > 0) {
            priceSeries[0] = { ...priceSeries[0], ...marks };
          }
          const liveMark = this.livePriceMarkLine(closes, up, down);
          if (liveMark) {
            const existing = (priceSeries[0] as { markLine?: { data?: unknown[] } }).markLine;
            priceSeries[0] = {
              ...priceSeries[0],
              markLine: (existing
                ? { ...existing, data: [...(existing.data ?? []), liveMark] }
                : { silent: true, symbol: 'none', data: [liveMark] }) as echarts.SeriesOption['markLine'],
            };
          }
        }
        series.push(...priceSeries);
        // Compare overlays — extra symbols rebased to the primary's first close
        // so they share the main price axis (terminal-style relative chart).
        const primaryBase = bars[0]?.close ?? 0;
        if (primaryBase > 0) {
          for (const [index, cmp] of this.compareSeries.entries()) {
            const color = colors[index % colors.length];
            const base = cmp.values.find((v): v is number => v != null);
            if (base == null || base === 0) continue;
            const mapped = cmp.values.map((v) => (v == null ? null : +(primaryBase * (v / base)).toFixed(4)));
            series.push({
              name: cmp.symbol, type: 'line', xAxisIndex: gridIdx, yAxisIndex: gridIdx,
              data: mapped, showSymbol: false, connectNulls: true, z: 5,
              lineStyle: { color, width: 1.4 },
              itemStyle: { color },
            });
          }
        }
        // Overlay indicators (EMA/SMA/Bollinger/VWAP…) draw on the main pane.
        for (const cfg of this.state.indicators) {
          const result = this.indicatorResults.get(cfg.id);
          if (!result || result.pane !== 'overlay') continue;
          series.push(...this.indicatorSeries(result, gridIdx, gridIdx, up, down));
        }
      } else if (pane.type === 'volume') {
        yAxes.push({
          type: 'value', gridIndex: gridIdx, splitNumber: 2, position: 'right',
          splitLine: { show: false },
          axisLabel: { color: chrome.axisDim, fontSize: 8, fontFamily: 'monospace', formatter: (v: number) => this.fmtVol(v) },
        });
        series.push({
          name: 'Volume', type: 'bar', xAxisIndex: gridIdx, yAxisIndex: gridIdx, data: volumes,
          itemStyle: { color: (p: { dataIndex: number }) => (closes[p.dataIndex] >= (bars[p.dataIndex].open ?? closes[p.dataIndex]) ? up + '55' : down + '55') },
        });
      } else if (pane.type === 'indicator' && pane.indicatorId) {
        const result = this.indicatorResults.get(pane.indicatorId);
        if (result) {
          yAxes.push({
            type: 'value', gridIndex: gridIdx, scale: true, position: 'right',
            min: result.yMin, max: result.yMax,
            splitLine: { lineStyle: { color: GRID } },
            axisLabel: { color: AXIS, fontSize: axisFont - 1, fontFamily: 'monospace', formatter: (v: number) => this.fmt(v) },
          });
          series.push(...this.indicatorSeries(result, gridIdx, gridIdx, up, down));
          // Attach any mark overlays the indicator declares (e.g. RSI 30/70 guides).
          const firstIdx = series.length - result.series.length;
          if (firstIdx >= 0 && series[firstIdx] && result.marks) {
            const first = series[firstIdx] as Record<string, unknown>;
            if (result.marks.markLine?.length) {
              first.markLine = { silent: true, symbol: 'none', data: result.marks.markLine };
            }
            if (result.marks.markArea?.length) {
              first.markArea = { silent: true, data: result.marks.markArea };
            }
          }
        } else {
          yAxes.push({ type: 'value', gridIndex: gridIdx, splitLine: { show: false }, axisLabel: { show: false } });
        }
      }
      cursor += h;
    });

    return {
      backgroundColor: 'transparent',
      animation: false,
      textStyle: { fontFamily: 'var(--font-sans, sans-serif)' },
      axisPointer: {
        link: [{ xAxisIndex: 'all' }],
        label: { backgroundColor: chrome.pointerBg, color: chrome.pointerText, fontSize: 10, fontFamily: 'monospace' },
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        backgroundColor: chrome.tooltipBg, appendTo: 'body',
        borderColor: chrome.tooltipBorder,
        borderWidth: 1,
        padding: [10, 12],
        textStyle: { color: chrome.tooltipText, fontSize: 11, fontFamily: 'monospace' },
        extraCssText:
          `backdrop-filter: blur(18px) saturate(1.35); border-radius: 14px; box-shadow: ${chrome.tooltipShadow};`,
        formatter: (params: unknown) => this.tooltipFormatter(params, bars, data.currency),
      },
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      title: titles.length > 0 ? titles : undefined,
      dataZoom: [
        { type: 'inside', xAxisIndex: dataZoomX, start: this.zoomStart, end: this.zoomEnd, zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false },
        this.compact
          ? { type: 'slider', xAxisIndex: dataZoomX, start: this.zoomStart, end: this.zoomEnd, height: 6, bottom: 0, borderColor: 'transparent', backgroundColor: chrome.zoomBg, fillerColor: primary + '0f', handleSize: 0, showDetail: false }
          : { type: 'slider', xAxisIndex: dataZoomX, start: this.zoomStart, end: this.zoomEnd, height: 14, bottom: 2, borderColor: 'transparent', backgroundColor: chrome.zoomBg, fillerColor: primary + '14', handleStyle: { color: chrome.axis } },
      ],
      series,
    } as EChartsOption;
  }

  private priceSeries(type: ChartType, candleData: CandleDatum[], closes: number[], primary: string, up: string, down: string): echarts.SeriesOption[] {
    switch (type) {
      case 'candlestick':
        return [{
          name: 'Price', type: 'candlestick', data: candleData,
          itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down, borderWidth: 1 },
        }];
      case 'ohlc':
        return [{
          name: 'Price', type: 'candlestick', data: candleData,
          itemStyle: { color: 'transparent', color0: 'transparent', borderColor: up, borderColor0: down, borderWidth: 1 },
        }];
      case 'line':
        return [{
          name: 'Close', type: 'line', data: closes, showSymbol: false,
          lineStyle: { color: primary, width: 2 }, itemStyle: { color: primary },
        }];
      case 'area':
        return [{
          name: 'Close', type: 'line', data: closes, showSymbol: false,
          lineStyle: { color: primary, width: 2 }, itemStyle: { color: primary },
          areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: primary + '55' }, { offset: 1, color: primary + '00' },
          ]) },
        }];
      default:
        return [{
          name: 'Price', type: 'candlestick', data: candleData,
          itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down, borderWidth: 1 },
        }];
    }
  }

  /**
   * terminal-style live last-price line: a dashed horizontal line at the
   * latest price with a filled price tag on the right axis.
   */
  private livePriceMarkLine(closes: number[], up: string, down: string): Record<string, unknown> | null {
    const price = this.livePrice ?? closes[closes.length - 1];
    if (price == null || !Number.isFinite(price)) return null;
    // `closes` already has the live price folded into its last slot, so compare
    // against the previous bar to decide the up/down tint.
    const ref = closes.length >= 2 ? closes[closes.length - 2] : closes[closes.length - 1];
    const color = price >= ref ? up : down;
    // terminal-style axis tag: scheme-matched pill with green/red text +
    // border so the price stays readable against the bright fill.
    const chrome = chartChrome();
    return {
      yAxis: price,
      lineStyle: { color, type: 'dashed', width: 1, opacity: 0.9 },
      label: {
        show: true,
        position: 'end',
        formatter: this.fmt(price),
        color,
        backgroundColor: chrome.tagBg,
        borderColor: color,
        borderWidth: 1,
        fontSize: 10,
        fontFamily: 'monospace',
        fontWeight: 'bold',
        padding: [3, 6],
        borderRadius: 3,
      },
    };
  }

  /** Merge mark overlays from overlay-pane indicators (e.g. structure layers). */
  private collectIndicatorMarks(): Record<string, unknown> {
    const markLine: unknown[] = [];
    const markPoint: unknown[] = [];
    const markArea: unknown[] = [];
    for (const cfg of this.state.indicators) {
      const result = this.indicatorResults.get(cfg.id);
      if (!result || result.pane !== 'overlay' || !result.marks) continue;
      if (result.marks.markLine) markLine.push(...result.marks.markLine);
      if (result.marks.markPoint) markPoint.push(...result.marks.markPoint);
      if (result.marks.markArea) markArea.push(...result.marks.markArea);
    }
    const out: Record<string, unknown> = {};
    if (markLine.length) out.markLine = { silent: true, symbol: 'none', data: markLine };
    if (markPoint.length) out.markPoint = { silent: true, data: markPoint };
    if (markArea.length) out.markArea = { silent: true, data: markArea };
    return out;
  }

  private indicatorSeries(result: IndicatorResult, xIdx: number, yIdx: number, up: string, down: string): echarts.SeriesOption[] {
    const colors = getChartPalette().lines.series;
    return result.series.map((s, index) => {
      const color = s.color ?? colors[index % colors.length];
      const base = { xAxisIndex: xIdx, yAxisIndex: yIdx, data: s.data, name: s.label };
      if (s.kind === 'bar') {
        return {
          ...base, type: 'bar',
          itemStyle: { color: (p: { dataIndex: number }) => {
            const v = s.data[p.dataIndex];
            return v != null && v >= 0 ? up + '66' : down + '66';
          } },
        } as echarts.SeriesOption;
      }
      if (s.kind === 'band' && s.bandId) {
        // Band: render as a stacked area between this series and its partner.
        return {
          ...base, type: 'line', showSymbol: false,
          lineStyle: { color, width: 1 },
          areaStyle: { color, opacity: 0.08 },
        } as echarts.SeriesOption;
      }
      return {
        ...base, type: 'line', showSymbol: false,
        lineStyle: { color, width: 1.5 },
        itemStyle: { color },
      } as echarts.SeriesOption;
    });
  }

  private tooltipFormatter(params: unknown, bars: ChartData['bars'], currency: string): string {
    const arr = (params as Array<{ dataIndex?: number; axisValue?: string; seriesName: string; data: unknown }>);
    const first = arr[0];
    if (!first) return '';
    // Prefer the hovered dataIndex so intraday bars (which share a date) resolve
    // to the exact candle, not the first bar of that day.
    const idx = typeof first.dataIndex === 'number' ? first.dataIndex : bars.findIndex((b) => b.date === first.axisValue);
    const bar = bars[idx];
    if (!bar) return '';
    const fmt = (n: number | null) => (n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 4 }));
    let stamp = bar.date;
    if (bar.time != null) {
      const t = new Date(bar.time);
      const hh = String(t.getUTCHours()).padStart(2, '0');
      const mm = String(t.getUTCMinutes()).padStart(2, '0');
      stamp = `${bar.date} ${hh}:${mm} UTC`;
    }
    const lines = [
      `<b>${stamp}</b>`,
      `O ${currency} ${fmt(bar.open)}`,
      `H ${currency} ${fmt(bar.high)}`,
      `L ${currency} ${fmt(bar.low)}`,
      `C ${currency} ${fmt(bar.close)}`,
    ];
    if (bar.volume != null) lines.push(`Vol ${bar.volume.toLocaleString('en-US')}`);
    return lines.join('<br/>');
  }

  private fmt(v: number): string {
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  private fmtVol(v: number): string {
    if (v >= 1e9) return (v / 1e9).toFixed(1) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return String(v);
  }
}
