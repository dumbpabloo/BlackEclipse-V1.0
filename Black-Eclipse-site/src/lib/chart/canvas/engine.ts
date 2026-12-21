// ── Canvas chart: engine ─────────────────────────────────────────────────────
// Owns the canvas, the data, the bar-unit viewport and the pointer interactions.
// Rendering is one rAF-scheduled pass over the visible bars (no retained scene,
// no per-bar DOM). The maths live in scales/time-axis/geometry; the drawing in
// renderer.ts.

import type {
  ChartData,
  ChartDrawing,
  ChartIndicatorConfig,
  ChartPaneLayout,
  ChartType,
  ChartViewport,
  DrawingStyle,
  DrawingToolMode,
  IndicatorResult,
  PriceBar,
} from '@/lib/chart/types';
import { calculateIndicator } from '@/lib/chart/indicators/registry';
import { IndicatorIncrementalRunner } from '@/lib/chart/indicators/incremental';
import { normalizePaneHeights } from '@/lib/chart/panes';
import { clampViewportOffset, computeLayout, indexAtX } from './geometry';
import { canvasTheme, type CanvasTheme } from './theme';
import { drawChart, type CrosshairState, type FootprintRenderOptions, type RenderResult } from './renderer';
import { drawingInRect, hitTestDrawing, snapPriceToBar, translateDrawing, type DrawingFrame } from './drawings';
import type { FootprintFeed } from './footprint';
import type { ToolRenderOutput } from '@/lib/chart/tools/types';
import type { ChartSurfaces } from './surfaces';
import { makeDrawing } from '@/lib/chart/drawings/manager';
import {
  flingStep,
  isFling,
  panVelocityPxPerSec,
  wheelZoomFactor,
  type PanSample,
} from './gestures';

const MIN_SPACING = 2;
const MAX_SPACING = 80;
const ZOOM_SENSITIVITY = 30;

export interface CanvasEngineOptions {
  compact?: boolean;
  showVolume?: boolean;
  onViewport?: (viewport: ChartViewport) => void;
  onCrosshair?: (bar: PriceBar | null, index: number | null) => void;
  onPanes?: (panes: ChartPaneLayout[]) => void;
  onDrawingsChange?: (drawings: ChartDrawing[]) => void;
}

export class ChartCanvasEngine {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private width = 1;
  private height = 1;
  private dpr = 1;

  private bars: PriceBar[] = [];
  private chartType: ChartType = 'candlestick';
  private indicators: ChartIndicatorConfig[] = [];
  private results = new Map<string, IndicatorResult>();
  private indicatorRunners = new Map<string, IndicatorIncrementalRunner>();
  private livePrice: number | null = null;
  private showVolume: boolean;
  private compact: boolean;
  private showProfile = true;
  private footprint: FootprintFeed | null = null;
  private footprintOptions: FootprintRenderOptions = {};
  private showFootprint = false;
  private toolOutputs: ToolRenderOutput[] = [];
  private surfacePanes: Array<{ id: string; surface: string; height?: number; collapsed?: boolean; row?: string; width?: number }> = [];
  private surfaces: ChartSurfaces = {};

  private spacing = 5;
  private offset = 0;
  private userAdjusted = false;
  private paneHeights: Record<string, number> = {};
  private crosshair: CrosshairState | null = null;
  private hovering = false;

  private drawings: ChartDrawing[] = [];
  private draft: ChartDrawing | null = null;
  private selectedId: string | null = null;
  private selectedIds: string[] = [];
  private magnet = false;
  private marqueeMode = false;
  private marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private defaultStyle: Partial<DrawingStyle> = {};
  private zoomAnim: { fromS: number; toS: number; fromO: number; toO: number; start: number; dur: number } | null = null;
  private zoomRaf: number | null = null;
  private tool: DrawingToolMode = 'cursor';
  private moving: { drawing: ChartDrawing; lastPrice: number; lastTime: number } | null = null;
  private lastFrame: RenderResult | null = null;
  private onDrawingsChange?: (drawings: ChartDrawing[]) => void;

  private frame: number | null = null;
  private destroyed = false;
  private dragging = false;
  private dragStartX = 0;
  private dragStartOffset = 0;
  private panSamples: PanSample[] = [];
  private flingRaf: number | null = null;
  private flingVelocity = 0;
  private lastViewportKey = '';
  private onViewport?: (viewport: ChartViewport) => void;
  private onCrosshair?: (bar: PriceBar | null, index: number | null) => void;
  private panesCb?: (panes: ChartPaneLayout[]) => void;

  constructor(options: CanvasEngineOptions = {}) {
    this.compact = options.compact ?? false;
    this.showVolume = options.showVolume ?? true;
    this.onViewport = options.onViewport;
    this.onCrosshair = options.onCrosshair;
    this.panesCb = options.onPanes;
    this.onDrawingsChange = options.onDrawingsChange;
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  attach(canvas: HTMLCanvasElement): void {
    this.destroyed = false;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerUp);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('dblclick', this.handleDoubleClick);
    this.schedule();
  }

  destroy(): void {
    this.destroyed = true;
    const canvas = this.canvas;
    if (canvas) {
      canvas.removeEventListener('wheel', this.handleWheel);
      canvas.removeEventListener('pointerdown', this.handlePointerDown);
      canvas.removeEventListener('pointermove', this.handlePointerMove);
      canvas.removeEventListener('pointerup', this.handlePointerUp);
      canvas.removeEventListener('pointercancel', this.handlePointerUp);
      canvas.removeEventListener('pointerleave', this.handlePointerLeave);
      canvas.removeEventListener('dblclick', this.handleDoubleClick);
    }
    if (this.frame != null) cancelAnimationFrame(this.frame);
    this.frame = null;
    if (this.zoomRaf != null) cancelAnimationFrame(this.zoomRaf);
    this.zoomRaf = null;
    this.zoomAnim = null;
    this.stopFling();
    this.canvas = null;
    this.ctx = null;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dpr = Math.max(1, dpr);
    if (!this.canvas) return;
    const pixelWidth = Math.round(this.width * this.dpr);
    const pixelHeight = Math.round(this.height * this.dpr);
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    this.schedule();
  }

  // ── data/state ─────────────────────────────────────────────────────────────

  setData(data: ChartData): void {
    this.bars = data.bars;
    this.recomputeIndicators();
    if (!this.userAdjusted) {
      this.spacing = this.defaultSpacing();
      this.offset = 0;
    }
    this.crosshair = null;
    this.emitPanes();
    this.schedule();
    this.emitViewport();
  }

  setChartType(chartType: ChartType): void {
    if (this.chartType === chartType) return;
    this.chartType = chartType;
    this.schedule();
  }

  setIndicators(indicators: ChartIndicatorConfig[]): void {
    this.indicators = indicators;
    this.recomputeIndicators();
    this.emitPanes();
    this.schedule();
  }

  setLivePrice(price: number | null): void {
    if (price === this.livePrice) return;
    this.livePrice = price;
    this.schedule();
  }

  setCompact(compact: boolean): void {
    if (this.compact === compact) return;
    this.compact = compact;
    this.schedule();
  }

  /** Force a repaint (theme/palette change). */
  refresh(): void {
    this.schedule();
  }

  setShowVolume(show: boolean): void {
    if (this.showVolume === show) return;
    this.showVolume = show;
    this.emitPanes();
    this.schedule();
  }

  setShowProfile(show: boolean): void {
    if (this.showProfile === show) return;
    this.showProfile = show;
    this.schedule();
  }

  isProfileVisible(): boolean {
    return this.showProfile;
  }

  /** Stored-print footprint for the current window (null = none available). */
  setFootprint(feed: FootprintFeed | null): void {
    this.footprint = feed;
    this.schedule();
  }

  /** Chart Tool outputs: overlays paint on the price pane, panes stack below. */
  setTools(outputs: ToolRenderOutput[]): void {
    this.toolOutputs = Array.isArray(outputs) ? outputs : [];
    this.emitPanes();
    this.schedule();
  }

  /** Built-in orderflow surface panes driven by the layout pane tree. */
  setSurfacePanes(panes: Array<{ id: string; surface: string; height?: number; collapsed?: boolean; row?: string; width?: number }>): void {
    this.surfacePanes = Array.isArray(panes) ? panes : [];
    this.emitPanes();
    this.schedule();
  }

  /** Data for built-in orderflow surfaces (profile, TPO, depth map, bubbles, liquidations). */
  setSurfaces(surfaces: ChartSurfaces): void {
    this.surfaces = surfaces ?? {};
    this.schedule();
  }

  /** Display mode / shading / imbalance rule for the footprint. */
  setFootprintOptions(options: FootprintRenderOptions): void {
    this.footprintOptions = { ...this.footprintOptions, ...options };
    this.schedule();
  }

  setShowFootprint(show: boolean): void {
    if (this.showFootprint === show) return;
    this.showFootprint = show;
    // Footprint cells need room to be readable: fit a narrower default window
    // (flowsurface draws ~60 columns) unless the user has zoomed themselves.
    if (!this.userAdjusted) {
      this.spacing = this.defaultSpacing();
      this.offset = 0;
    }
    this.schedule();
  }

  hasFootprint(): boolean {
    return Boolean(this.footprint && this.footprint.columns.length > 0);
  }

  setPaneHeight(id: string, height: number): void {
    this.paneHeights[id] = Math.min(0.6, Math.max(0.08, height));
    this.emitPanes();
    this.schedule();
  }

  onPanesChanged(cb: (panes: ChartPaneLayout[]) => void): void {
    this.panesCb = cb;
    cb(this.buildPanes());
  }

  private emitPanes(): void {
    this.panesCb?.(this.buildPanes());
  }

  // ── drawings ───────────────────────────────────────────────────────────────

  /** Magnet mode snaps drawing prices to the nearest bar OHLC. */
  setMagnet(on: boolean): void {
    this.magnet = on;
  }

  /** Marquee mode: dragging on the chart draws a selection box. */
  setMarquee(on: boolean): void {
    this.marqueeMode = on;
    this.marquee = null;
    this.schedule();
  }

  getSelectedIds(): string[] {
    return this.selectedIds.slice();
  }

  /**
   * Update drawing style. With an active selection the patch applies to every
   * selected drawing; otherwise it becomes the default for new drawings.
   */
  setDrawingStyle(patch: Partial<DrawingStyle>): void {
    this.defaultStyle = { ...this.defaultStyle, ...patch };
    const ids = this.selectedIds.length ? this.selectedIds : (this.selectedId ? [this.selectedId] : []);
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    let changed = false;
    this.pushDrawingHistory();
    this.drawings = this.drawings.map((drawing) => {
      if (!idSet.has(drawing.id)) return drawing;
      changed = true;
      return {
        ...drawing,
        style: { ...drawing.style, ...patch },
        updatedAt: Date.now(),
      } as ChartDrawing;
    });
    if (changed) {
      this.emitDrawings();
      this.schedule();
    }
  }

  private drawingHistory: ChartDrawing[][] = [];
  private drawingFuture: ChartDrawing[][] = [];
  private drawingsSnapshot(): ChartDrawing[] {
    return this.drawings.map((drawing) => ({
      ...drawing,
      ...('start' in drawing ? { start: { ...drawing.start }, end: { ...(drawing as { end?: { time: number; price: number } }).end } } : {}),
    })) as ChartDrawing[];
  }
  private pushDrawingHistory(): void {
    this.drawingHistory.push(this.drawingsSnapshot());
    if (this.drawingHistory.length > 100) this.drawingHistory.shift();
    this.drawingFuture = [];
  }
  canUndoDrawings(): boolean { return this.drawingHistory.length > 0; }
  canRedoDrawings(): boolean { return this.drawingFuture.length > 0; }
  undoDrawings(): boolean {
    const prev = this.drawingHistory.pop();
    if (!prev) return false;
    this.drawingFuture.push(this.drawingsSnapshot());
    this.drawings = prev;
    this.selectedId = null;
    this.selectedIds = [];
    this.emitDrawings();
    this.schedule();
    return true;
  }
  redoDrawings(): boolean {
    const next = this.drawingFuture.pop();
    if (!next) return false;
    this.drawingHistory.push(this.drawingsSnapshot());
    this.drawings = next;
    this.selectedId = null;
    this.selectedIds = [];
    this.emitDrawings();
    this.schedule();
    return true;
  }
  duplicateSelected(): boolean {
    const ids = this.selectedIds.length ? this.selectedIds : (this.selectedId ? [this.selectedId] : []);
    if (ids.length === 0) return false;
    this.pushDrawingHistory();
    const idSet = new Set(ids);
    const copies = this.drawings
      .filter((drawing) => idSet.has(drawing.id))
      .map((drawing) => {
        const copy = JSON.parse(JSON.stringify(drawing)) as ChartDrawing;
        copy.id = `drawing-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        copy.createdAt = Date.now();
        copy.updatedAt = Date.now();
        if ('start' in copy && 'end' in copy) {
          const c = copy as unknown as { start: { time: number; price: number }; end: { time: number; price: number } };
          c.start = { time: c.start.time + 60_000, price: c.start.price };
          c.end = { time: c.end.time + 60_000, price: c.end.price };
        }
        return copy;
      });
    if (copies.length === 0) return false;
    this.drawings = [...this.drawings, ...copies];
    this.selectedIds = copies.map((d) => d.id);
    this.selectedId = this.selectedIds[0] ?? null;
    this.emitDrawings();
    this.schedule();
    return true;
  }
  toggleSelectedLock(): boolean {
    const ids = this.selectedIds.length ? this.selectedIds : (this.selectedId ? [this.selectedId] : []);
    if (ids.length === 0) return false;
    const idSet = new Set(ids);
    this.pushDrawingHistory();
    this.drawings = this.drawings.map((drawing) => (idSet.has(drawing.id)
      ? { ...drawing, locked: !drawing.locked, updatedAt: Date.now() } as ChartDrawing
      : drawing));
    this.emitDrawings();
    this.schedule();
    return true;
  }
  toggleSelectedVisibility(): boolean {
    const ids = this.selectedIds.length ? this.selectedIds : (this.selectedId ? [this.selectedId] : []);
    if (ids.length === 0) return false;
    const idSet = new Set(ids);
    this.pushDrawingHistory();
    this.drawings = this.drawings.map((drawing) => (idSet.has(drawing.id)
      ? { ...drawing, visible: !drawing.visible, updatedAt: Date.now() } as ChartDrawing
      : drawing));
    this.emitDrawings();
    this.schedule();
    return true;
  }

  selectAllDrawings(): void {
    this.selectedIds = this.drawings.filter((d) => d.visible && !d.locked).map((d) => d.id);
    this.selectedId = this.selectedIds[0] ?? null;
    this.schedule();
  }

  setTool(tool: DrawingToolMode): void {
    this.tool = tool;
    this.draft = null;
    if (tool !== 'cursor') { this.selectedId = null; this.selectedIds = []; }
    if (this.canvas) this.canvas.style.cursor = tool === 'cursor' ? 'crosshair' : 'copy';
    this.schedule();
  }

  getTool(): DrawingToolMode {
    return this.tool;
  }

  setDrawings(drawings: ChartDrawing[]): void {
    this.drawings = Array.isArray(drawings) ? drawings : [];
    this.selectedId = null;
    this.selectedIds = [];
    this.schedule();
  }

  getDrawings(): ChartDrawing[] {
    return this.drawings.slice();
  }

  deleteSelected(): boolean {
    const ids = this.selectedIds.length ? this.selectedIds : (this.selectedId ? [this.selectedId] : []);
    if (ids.length === 0) return false;
    const idSet = new Set(ids);
    const before = this.drawings.length;
    this.pushDrawingHistory();
    this.drawings = this.drawings.filter((drawing) => !idSet.has(drawing.id));
    this.selectedId = null;
    this.selectedIds = [];
    this.emitDrawings();
    this.schedule();
    return this.drawings.length !== before;
  }

  cancelDrawing(): void {
    this.draft = null;
    this.marquee = null;
    this.selectedId = null;
    this.selectedIds = [];
    this.setTool('cursor');
  }

  private emitDrawings(): void {
    this.onDrawingsChange?.(this.drawings.slice());
  }

  private barTime(index: number): number {
    const bar = this.bars[Math.max(0, Math.min(this.bars.length - 1, index))];
    if (!bar) return Date.now();
    if (bar.time != null) return bar.time;
    const parsed = Date.parse(`${bar.date}T00:00:00Z`);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }

  /** Point + price under a canvas position, or null outside the price pane. */
  private pointAt(x: number, y: number): { time: number; price: number } | null {
    const frame = this.lastFrame;
    const main = frame?.panes.find((pane) => pane.type === 'main');
    if (!frame || !main) return null;
    if (
      x < main.rect.x ||
      x > main.rect.x + main.rect.width ||
      y < main.rect.y ||
      y > main.rect.y + main.rect.height
    ) {
      return null;
    }
    const rawIndex = indexAtX(x, this.bars.length, frame.layout.plot, this.spacing, this.offset);
    const clamped = Math.max(0, Math.min(this.bars.length - 1, rawIndex));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(this.bars.length - 1, i0 + 1);
    const t0 = this.barTime(i0);
    const t1 = this.barTime(i1);
    // Keep the fractional position: a drawing anchor follows the pointer, not
    // the nearest candle centre (floored to the hour on daily bars).
    const time = t0 + (t1 - t0) * (clamped - i0);
    const t = (y - main.rect.y) / main.rect.height;
    let price = main.domain.max + (main.domain.min - main.domain.max) * t;
    if (this.magnet && this.bars.length > 0) {
      const bar = this.bars[Math.max(0, Math.min(this.bars.length - 1, Math.round(clamped)))];
      if (bar) price = snapPriceToBar(price, bar);
    }
    return { time, price };
  }

  private draftFor(tool: DrawingToolMode, point: { time: number; price: number }): ChartDrawing | null {
    const base = makeDrawing(tool as Parameters<typeof makeDrawing>[0]);
    base.style = { ...base.style, ...this.defaultStyle };
    switch (tool) {
      case 'horizontal':
        return { ...base, type: 'horizontal', price: point.price } as ChartDrawing;
      case 'vertical':
        return { ...base, type: 'vertical', time: point.time } as ChartDrawing;
      case 'text':
        return { ...base, type: 'text', point, text: '' } as ChartDrawing;
      case 'long-position':
      case 'short-position':
        return { ...base, type: tool, entry: point, stop: point, takeProfit: point } as ChartDrawing;
      case 'trendline':
      case 'ray':
      case 'arrow':
      case 'rectangle':
      case 'fibonacci':
      case 'measure':
      case 'parallel-channel':
      case 'fib-extension':
      case 'square':
      case 'circle':
      case 'oval':
      case 'triangle':
      case 'free-triangle':
      case 'parallelogram':
      case 'octagon':
      case 'diamond':
      case 'pentagon':
      case 'hexagon':
      case 'star':
      case 'cross':
      case 'arrow-block':
      case 'wedge':
      case 'heart':
        return { ...base, type: tool, start: point, end: point } as ChartDrawing;
      case 'horizontal-ray':
        return { ...base, type: 'horizontal-ray', start: point, end: point } as ChartDrawing;
      case 'brush':
      case 'highlighter':
        return { ...base, type: tool, start: point, end: point, points: [point] } as ChartDrawing;
      default:
        return null;
    }
  }

  private frameForHitTest(): DrawingFrame | null {
    const frame = this.lastFrame;
    const main = frame?.panes.find((pane) => pane.type === 'main');
    if (!frame || !main) return null;
    const times = this.bars.map((bar, index) => {
      if (bar.time != null) return bar.time;
      const parsed = Date.parse(`${bar.date}T00:00:00Z`);
      return Number.isFinite(parsed) ? parsed : index;
    });
    return {
      times,
      xForIndex: (index) =>
        frame.layout.plot.x +
        frame.layout.plot.width -
        this.spacing / 2 -
        1 -
        (this.bars.length - 1 - index + this.offset) * this.spacing,
      yForPrice: (price) =>
        main.rect.y +
        ((main.domain.max - price) / Math.max(1e-9, main.domain.max - main.domain.min)) * main.rect.height,
      priceForY: (y) =>
        main.domain.max - ((y - main.rect.y) / main.rect.height) * (main.domain.max - main.domain.min),
    };
  }

  private drawingHit(x: number, y: number): ChartDrawing | null {
    const frame = this.frameForHitTest();
    if (!frame) return null;
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      if (hitTestDrawing(this.drawings[i], frame, frame.times, x, y)) return this.drawings[i];
    }
    return null;
  }

  getPaneLayout(): ChartPaneLayout[] {
    return this.buildPanes();
  }

  /** Splitter y positions (canvas px) for the current size and panes. */
  getPaneBoundaries(): number[] {
    const layout = computeLayout(this.width, this.height, this.buildPanes(), this.compact);
    return layout.panes
      .slice(1)
      .map((pane) => pane.y - layout.insets.gap / 2);
  }

  private recomputeIndicators(): void {
    this.results.clear();
    const active = new Set(this.indicators.map((config) => config.id));
    for (const id of this.indicatorRunners.keys()) {
      if (!active.has(id)) this.indicatorRunners.delete(id);
    }
    for (const config of this.indicators) {
      let runner = this.indicatorRunners.get(config.id);
      if (!runner) {
        runner = new IndicatorIncrementalRunner();
        this.indicatorRunners.set(config.id, runner);
      }
      const update = runner.update(
        {
          definitionId: config.id,
          settings: config.settings,
          symbol: this.symbol ?? '',
          timeframe: this.timeframe ?? '',
          bars: this.bars,
        },
        (windowBars, settings) => calculateIndicator(config.id, windowBars as PriceBar[], settings)
      );
      if (update.result) this.results.set(config.id, update.result);
    }
  }

  private buildPanes(): ChartPaneLayout[] {
    const panes: ChartPaneLayout[] = [{ id: 'main', type: 'main', height: 0 }];
    if (this.showVolume) {
      panes.push({ id: 'volume', type: 'volume', height: this.paneHeights.volume ?? 0.14 });
    }
    for (const config of this.indicators) {
      const result = this.results.get(config.id);
      if (!result || result.pane !== 'separate') continue;
      const id = `ind-${config.id}`;
      panes.push({
        id,
        type: 'indicator',
        indicatorId: config.id,
        height: this.paneHeights[id] ?? result.paneHeight ?? 0.2,
      });
    }
    for (const tool of this.toolOutputs) {
      if (tool.placement !== 'pane') continue;
      const id = `tool-${tool.instanceId}`;
      panes.push({
        id,
        type: 'tool',
        toolId: tool.instanceId,
        height: this.paneHeights[id] ?? 0.22,
      });
    }
    for (const pane of this.surfacePanes) {
      if (!pane?.id || !pane.surface) continue;
      const id = pane.id;
      panes.push({
        id,
        type: 'surface',
        surface: pane.surface,
        collapsed: pane.collapsed === true,
        ...(pane.row ? { row: pane.row } : {}),
        ...(pane.width != null ? { width: pane.width } : {}),
        height: this.paneHeights[id] ?? pane.height ?? 0.22,
      });
    }
    return normalizePaneHeights(panes);
  }

  // ── viewport ───────────────────────────────────────────────────────────────

  getViewport(): ChartViewport {
    const plotWidth = Math.max(1, this.width - (this.compact ? 58 : 76));
    return {
      spacing: this.spacing,
      offset: this.offset,
      live: Math.abs(this.offset) < 0.5,
      visibleBars: Math.max(1, plotWidth / this.spacing),
    };
  }

  setViewport(viewport: { spacing: number; offset: number }): void {
    this.spacing = clampSpacing(viewport.spacing);
    this.offset = this.clampOffset(viewport.offset);
    this.userAdjusted = true;
    this.schedule();
    this.emitViewport();
  }

  /** Keep part of the series on screen: a drag can never slide the chart away. */
  private clampOffset(offset: number): number {
    const barCount = this.bars.length;
    if (barCount === 0) return 0;
    const plotWidth = Math.max(1, this.width - (this.compact ? 58 : 76));
    const visible = Math.max(1, plotWidth / Math.max(1, this.spacing));
    return clampViewportOffset(barCount, visible, offset);
  }

  /** Eased zoom: short, interruptible, and honours reduced-motion. */
  private applyZoom(targetSpacing: number, targetOffset: number): void {
    const spacing = clampSpacing(targetSpacing);
    const offset = this.clampOffset(targetOffset);
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || this.destroyed) {
      this.spacing = spacing;
      this.offset = offset;
      this.userAdjusted = true;
      this.schedule();
      this.emitViewport();
      return;
    }
    this.zoomAnim = {
      fromS: this.spacing,
      toS: spacing,
      fromO: this.offset,
      toO: offset,
      start: performance.now(),
      dur: 120,
    };
    if (this.zoomRaf == null) this.zoomRaf = requestAnimationFrame(this.tickZoom);
  }

  private tickZoom = (now: number): void => {
    this.zoomRaf = null;
    const anim = this.zoomAnim;
    if (!anim || this.destroyed) return;
    const t = Math.min(1, Math.max(0, (now - anim.start) / anim.dur));
    const eased = 1 - Math.pow(1 - t, 3);
    this.spacing = anim.fromS + (anim.toS - anim.fromS) * eased;
    this.offset = anim.fromO + (anim.toO - anim.fromO) * eased;
    this.userAdjusted = true;
    this.schedule();
    this.emitViewport();
    if (t < 1) this.zoomRaf = requestAnimationFrame(this.tickZoom);
    else if (this.zoomAnim === anim) this.zoomAnim = null;
  };

  zoomAt(delta: number, cursorX: number): void {
    const plot = this.plotRect();
    const barCount = this.bars.length;
    if (barCount === 0) return;
    // Base the step on the animation target so rapid wheel ticks accumulate.
    const base = this.zoomAnim?.toS ?? this.spacing;
    const baseOffset = this.zoomAnim?.toO ?? this.offset;
    const index = indexAtX(cursorX, barCount, plot, this.spacing, this.offset);
    const nextSpacing = clampSpacing(base * Math.exp(delta / ZOOM_SENSITIVITY));
    const right = plot.x + plot.width - nextSpacing / 2 - 1;
    // Keep `index` under the cursor after the spacing change.
    const nextOffset = (right - cursorX) / nextSpacing - (barCount - 1 - index);
    this.applyZoom(nextSpacing, Number.isFinite(nextOffset) ? nextOffset : baseOffset);
  }

  private defaultSpacing(): number {
    const plotWidth = Math.max(100, this.width - (this.compact ? 58 : 76));
    // Fit the whole series when it is shorter than the default window, so a
    // 15-bar intraday chart is not squeezed into the right edge.
    // Footprint clusters need ~24px columns to show numbers; 30 columns is the
    // widest window that still clears the legibility gate on a typical plot.
    const visible = Math.min(this.showFootprint ? 30 : 90, Math.max(1, this.bars.length));
    return clampSpacing(plotWidth / visible);
  }

  panByPixels(dx: number): void {
    this.stopFling();
    this.offset = this.clampOffset(this.offset - dx / this.spacing);
    this.userAdjusted = true;
    this.schedule();
    this.emitViewport();
  }

  /** Multiplicative zoom while keeping the bar under `cursorX` fixed. */
  zoomAtFactor(factor: number, cursorX: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.stopFling();
    const plot = this.plotRect();
    const barCount = this.bars.length;
    if (barCount === 0) return;
    const base = this.zoomAnim?.toS ?? this.spacing;
    const baseOffset = this.zoomAnim?.toO ?? this.offset;
    const index = indexAtX(cursorX, barCount, plot, this.spacing, this.offset);
    const nextSpacing = clampSpacing(base * factor);
    const right = plot.x + plot.width - nextSpacing / 2 - 1;
    const nextOffset = (right - cursorX) / nextSpacing - (barCount - 1 - index);
    this.applyZoom(nextSpacing, Number.isFinite(nextOffset) ? nextOffset : baseOffset);
  }

  /** Continue a drag as an inertial glide, stopping when it decays or clamps. */
  private startFling(velocityPxPerSec: number): void {
    this.stopFling();
    if (!isFling(velocityPxPerSec)) return;
    this.flingVelocity = velocityPxPerSec;
    let last = performance.now();
    const step = (now: number): void => {
      this.flingRaf = null;
      const elapsed = Math.max(0, now - last);
      last = now;
      const { dx, velocity } = flingStep(this.flingVelocity, elapsed);
      this.flingVelocity = velocity;
      if (!Number.isFinite(dx) || dx === 0) return;
      const before = this.offset;
      this.offset = this.clampOffset(this.offset - dx / this.spacing);
      this.userAdjusted = true;
      this.schedule();
      this.emitViewport();
      if (this.offset !== before && isFling(this.flingVelocity)) {
        this.flingRaf = requestAnimationFrame(step);
      }
    };
    this.flingRaf = requestAnimationFrame(step);
  }

  private stopFling(): void {
    if (this.flingRaf != null) cancelAnimationFrame(this.flingRaf);
    this.flingRaf = null;
    this.flingVelocity = 0;
  }

  /** Multiplicative zoom around the plot centre (0.7 = in, 1.4 = out). */
  zoomBy(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const base = this.zoomAnim?.toS ?? this.spacing;
    const wasLive = Math.abs((this.zoomAnim?.toO ?? this.offset)) < 0.5;
    this.applyZoom(base * factor, wasLive ? 0 : (this.zoomAnim?.toO ?? this.offset));
  }

  /** Exponential zoom around the plot centre (positive = in). At the live edge
   * the right edge stays pinned, so +/− never scrolls the newest bars away. */
  zoomViewport(delta: number): void {
    const base = this.zoomAnim?.toS ?? this.spacing;
    const wasLive = Math.abs((this.zoomAnim?.toO ?? this.offset)) < 0.5;
    this.applyZoom(base * Math.exp(delta / ZOOM_SENSITIVITY), wasLive ? 0 : (this.zoomAnim?.toO ?? this.offset));
  }

  goToLive(): void {
    this.offset = 0;
    this.zoomAnim = null;
    this.userAdjusted = true;
    this.schedule();
    this.emitViewport();
  }

  resetZoom(): void {
    this.zoomAnim = null;
    this.spacing = this.defaultSpacing();
    this.offset = 0;
    this.userAdjusted = false;
    this.schedule();
    this.emitViewport();
  }

  private emitViewport(): void {
    if (!this.onViewport) return;
    const viewport = this.getViewport();
    const key = `${viewport.spacing.toFixed(3)}:${viewport.offset.toFixed(3)}`;
    if (key === this.lastViewportKey) return;
    this.lastViewportKey = key;
    this.onViewport(viewport);
  }

  // ── interaction ────────────────────────────────────────────────────────────

  private plotRect() {
    return computeLayout(this.width, this.height, this.buildPanes(), this.compact).plot;
  }

  private handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const rect = this.canvas?.getBoundingClientRect();
    if (!rect) return;
    const x = event.clientX - rect.left;
    this.stopFling();
    // Normalise line/page/trackpad deltas; one notch is a ~10% zoom.
    const factor = wheelZoomFactor({
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
    });
    if (factor === 1) return;
    // At the live edge, keep the newest bar pinned; once scrolled back, zoom
    // around the cursor so the price under the pointer stays put.
    if (Math.abs(this.offset) < 0.5) {
      this.zoomBy(factor);
    } else {
      this.zoomAtFactor(factor, x);
    }
  };

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const rect = this.canvas?.getBoundingClientRect();
    if (!rect) return;
    this.stopFling();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    try {
      this.canvas?.setPointerCapture?.(event.pointerId);
    } catch {
      /* synthetic pointers / already-released ids */
    }

    if (this.tool !== 'cursor') {
      const point = this.pointAt(x, y);
      if (!point) return;
      const drawing = this.draftFor(this.tool, point);
      if (!drawing) return;
      if (this.tool === 'text') {
        const label = typeof window !== 'undefined'
          ? window.prompt('Note text', 'Note')
          : null;
        const text = (label ?? '').trim().slice(0, 160);
        if (!text) return;
        this.pushDrawingHistory();
        this.drawings = [...this.drawings, { ...(drawing as Extract<ChartDrawing, { type: 'text' }>), text }];
        this.emitDrawings();
        this.schedule();
        return;
      }
      if (this.tool === 'horizontal' || this.tool === 'vertical' || this.tool === 'horizontal-ray') {
        this.pushDrawingHistory();
        this.drawings = [...this.drawings, drawing];
        this.emitDrawings();
        this.schedule();
      } else {
        this.draft = drawing;
        this.schedule();
      }
      return;
    }

    if (this.marqueeMode && this.tool === 'cursor') {
      this.marquee = { x0: x, y0: y, x1: x, y1: y };
      this.selectedId = null;
      this.selectedIds = [];
      this.schedule();
      return;
    }

    const hit = this.drawingHit(x, y);
    if (hit) {
      this.pushDrawingHistory();
      this.selectedId = hit.id;
      this.selectedIds = [hit.id];
      const point = this.pointAt(x, y);
      this.moving = {
        drawing: hit,
        lastPrice: point?.price ?? 0,
        lastTime: point?.time ?? 0,
      };
      this.schedule();
      return;
    }

    this.selectedId = null;
    this.selectedIds = [];
    this.dragging = true;
    this.dragStartX = event.clientX;
    this.dragStartOffset = this.offset;
    this.panSamples = [{ t: performance.now(), x: event.clientX }];
    if (this.canvas) this.canvas.style.cursor = 'grabbing';
  };

  private handlePointerMove = (event: PointerEvent): void => {
    const rect = this.canvas?.getBoundingClientRect();
    if (!rect) return;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    if (this.marquee) {
      this.marquee = { ...this.marquee, x1: x, y1: y };
      this.schedule();
      return;
    }

    if (this.draft) {
      const point = this.pointAt(x, y);
      if (point && 'entry' in this.draft) {
        const position = this.draft as Extract<ChartDrawing, { type: 'long-position' | 'short-position' }>;
        const risk = Math.abs(point.price - position.entry.price);
        const target = position.type === 'long-position'
          ? position.entry.price + risk * 2
          : position.entry.price - risk * 2;
        this.draft = {
          ...position,
          stop: { time: point.time, price: point.price },
          takeProfit: { time: point.time, price: target },
        } as ChartDrawing;
        this.schedule();
      } else if (point && this.draft.type === 'brush') {
        const stroke = this.draft as Extract<ChartDrawing, { type: 'brush' | 'highlighter' }>;
        const points = stroke.points.length < 2000 ? [...stroke.points, point] : stroke.points;
        this.draft = { ...stroke, end: point, points } as ChartDrawing;
        this.schedule();
      } else if (point && this.draft.type === 'highlighter') {
        const stroke = this.draft as Extract<ChartDrawing, { type: 'brush' | 'highlighter' }>;
        const points = stroke.points.length < 2000 ? [...stroke.points, point] : stroke.points;
        this.draft = { ...stroke, end: point, points } as ChartDrawing;
        this.schedule();
      } else if (point && 'end' in this.draft) {
        this.draft = { ...this.draft, end: point } as ChartDrawing;
        this.schedule();
      }
      return;
    }

    if (this.moving) {
      const point = this.pointAt(x, y);
      if (!point) return;
      const dPrice = point.price - this.moving.lastPrice;
      const dTime = point.time - this.moving.lastTime;
      const updated = translateDrawing(this.moving.drawing, dTime, dPrice);
      this.drawings = this.drawings.map((drawing) => (drawing.id === updated.id ? updated : drawing));
      this.moving = { drawing: updated, lastPrice: point.price, lastTime: point.time };
      this.schedule();
      return;
    }

    if (this.dragging) {
      const dx = event.clientX - this.dragStartX;
      this.offset = this.clampOffset(this.dragStartOffset - dx / this.spacing);
      this.userAdjusted = true;
      // Keep a short sample window so a release can glide.
      this.panSamples.push({ t: performance.now(), x: event.clientX });
      if (this.panSamples.length > 8) this.panSamples.shift();
      this.updateCrosshair(x, y);
      this.schedule();
      this.emitViewport();
      return;
    }
    this.updateCrosshair(x, y);
    this.schedule();
  };

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.marquee) {
      const frame = this.frameForHitTest();
      const rect = this.marquee;
      this.marquee = null;
      if (frame) {
        const times = frame.times;
        const ids = this.drawings
          .filter((drawing) => !drawing.locked && drawingInRect(drawing, frame, times, rect))
          .map((drawing) => drawing.id);
        this.selectedIds = ids;
        this.selectedId = ids[0] ?? null;
      }
      this.schedule();
      return;
    }
    if (this.draft) {
      // A zero-length draft is a click, not a shape: drop it rather than saving
      // an invisible object.
      if ('entry' in this.draft) {
        const position = this.draft as Extract<ChartDrawing, { type: 'long-position' | 'short-position' }>;
        if (Math.abs(position.stop.price - position.entry.price) > 0) {
          this.pushDrawingHistory();
          this.drawings = [...this.drawings, position];
          this.emitDrawings();
        }
      } else if ('end' in this.draft) {
        const shape = this.draft as unknown as { start: { time: number; price: number }; end: { time: number; price: number } };
        if (
          Math.abs(shape.end.time - shape.start.time) > 0 ||
          Math.abs(shape.end.price - shape.start.price) > 0
        ) {
          this.pushDrawingHistory();
          this.drawings = [...this.drawings, this.draft];
          this.emitDrawings();
        }
      }
      this.draft = null;
    }
    if (this.moving) {
      this.moving = null;
      this.emitDrawings();
    }
    if (this.dragging) {
      // A fast release keeps gliding; a slow one stops exactly where it ended.
      const velocity = panVelocityPxPerSec(this.panSamples);
      this.panSamples = [];
      this.dragging = false;
      this.startFling(velocity);
    } else {
      this.dragging = false;
    }
    try {
      this.canvas?.releasePointerCapture?.(event.pointerId);
    } catch {
      /* not captured */
    }
    if (this.canvas) this.canvas.style.cursor = this.tool === 'cursor' ? 'crosshair' : 'copy';
    this.schedule();
  };

  private handlePointerLeave = (): void => {
    this.crosshair = null;
    this.hovering = false;
    this.onCrosshair?.(null, null);
    this.schedule();
  };

  private handleDoubleClick = (): void => {
    this.resetZoom();
  };

  private updateCrosshair(x: number, y: number): void {
    const layout = computeLayout(this.width, this.height, this.buildPanes(), this.compact);
    if (
      x < layout.plot.x ||
      x > layout.plot.x + layout.plot.width ||
      y < layout.plot.y ||
      y > layout.plot.y + layout.plot.height
    ) {
      if (this.hovering) {
        this.hovering = false;
        this.crosshair = null;
        this.onCrosshair?.(null, null);
      }
      return;
    }
    const rawIndex = indexAtX(x, this.bars.length, layout.plot, this.spacing, this.offset);
    if (this.bars.length === 0) {
      this.crosshair = { x, y, index: null };
      this.schedule();
      return;
    }
    const index = Math.max(0, Math.min(this.bars.length - 1, Math.round(rawIndex)));
    this.hovering = true;
    this.crosshair = { x, y, index };
    this.onCrosshair?.(this.bars[index] ?? null, this.bars[index] ? index : null);
  }

  // ── rendering ──────────────────────────────────────────────────────────────

  private schedule(): void {
    if (this.destroyed || this.frame != null || !this.canvas) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.draw();
    });
  }

  private draw(): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const theme: CanvasTheme = canvasTheme();
    this.lastFrame = drawChart(ctx, {
      width: this.width,
      height: this.height,
      bars: this.bars,
      chartType: this.chartType,
      symbol: this.symbol ?? '',
      timeframe: this.timeframe ?? '',
      indicators: this.indicators,
      results: this.results,
      panes: this.buildPanes(),
      spacing: this.spacing,
      offset: this.offset,
      crosshair: this.crosshair,
      livePrice: this.livePrice,
      theme,
      compact: this.compact,
      drawings: this.drawings,
      draft: this.draft,
      selectedId: this.selectedId,
      selectedIds: this.selectedIds,
      marquee: this.marquee,
      showProfile: this.showProfile,
      footprint: this.footprint,
      showFootprint: this.showFootprint && Boolean(this.footprint),
      toolOverlays: this.toolOutputs.filter((tool) => tool.placement === 'overlay'),
      toolPanes: new Map(
        this.toolOutputs
          .filter((tool) => tool.placement === 'pane')
          .map((tool) => [tool.instanceId, tool] as const)
      ),
      surfaces: this.surfaces,
      dpr: this.dpr,
      footprintOptions: this.footprintOptions,
    });
  }

  /** PNG snapshot of the current chart canvas (null when unavailable). */
  exportPng(): string | null {
    if (!this.canvas) return null;
    try { return this.canvas.toDataURL('image/png'); } catch { return null; }
  }

  /** Set by the host so the legend names the instrument. */
  symbol = '';
  timeframe = '';

  setIdentity(symbol: string, timeframe: string): void {
    if (this.symbol === symbol && this.timeframe === timeframe) return;
    this.symbol = symbol;
    this.timeframe = timeframe;
    if (this.bars.length) this.recomputeIndicators();
    this.emitPanes();
    this.schedule();
  }
}

function clampSpacing(value: number): number {
  if (!Number.isFinite(value)) return 5;
  return Math.min(MAX_SPACING, Math.max(MIN_SPACING, value));
}
