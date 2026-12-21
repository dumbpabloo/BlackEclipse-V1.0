// ── Canvas chart: renderer ───────────────────────────────────────────────────
// Draws a complete price chart into a 2D context: panes, grid, axes, candles /
// OHLC / line / area, volume, indicator series, the live-price line + tag, a
// hover crosshair with axis tags, and the top-left OHLC legend. Only visible
// bars are touched. No DOM reads happen here except the theme passed in.

import type {
  ChartDrawing,
  ChartPaneLayout,
  ChartType,
  IndicatorResult,
  PriceBar,
} from '@/lib/chart/types';
import {
  computeLayout,
  candleWidths,
  visibleIndices,
  xForIndex,
  type ChartLayout,
  type PaneRect,
} from './geometry';
import {
  formatCompact,
  formatPrice,
  paddedDomain,
  priceTicks,
  valueToPosition,
  type PriceDomain,
} from './scales';
import { timeTicks } from './time-axis';
import { timeToX, type DrawingFrame } from './drawings';
import { shapePolygon } from '@/lib/chart/drawings/shape-geometry';
import { buildRenkoBars } from './renko';
import { columnForBucket, type FootprintFeed } from './footprint';
import { formatFootprintValue } from './footprint-layout';
import type { CanvasTheme } from './theme';
import type { ToolRenderOutput } from '@/lib/chart/tools/types';
import { listLayers, listPaneLayers, type LayerContext, type SurfaceHelpers } from './registry';
import type { ChartSurfaces } from './surfaces';
import './builtins';

export interface CrosshairState {
  /** Canvas-space x/y. */
  x: number;
  y: number;
  /** Snapped bar index, or null when the pointer is outside the plot. */
  index: number | null;
}

export interface RenderInput {
  width: number;
  height: number;
  bars: PriceBar[];
  chartType: ChartType;
  symbol: string;
  timeframe: string;
  indicators: Array<{ id: string }>;
  results: Map<string, IndicatorResult>;
  panes: ChartPaneLayout[];
  spacing: number;
  offset: number;
  crosshair: CrosshairState | null;
  livePrice: number | null;
  theme: CanvasTheme;
  compact: boolean;
  /** Saved drawing objects for this symbol. */
  drawings?: ChartDrawing[];
  /** The object being dragged out, drawn dashed until committed. */
  draft?: ChartDrawing | null;
  selectedId?: string | null;
  /** Multi-selection ids (marquee / select-all); falls back to selectedId. */
  selectedIds?: string[];
  /** Live marquee rectangle in canvas pixels. */
  marquee?: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Visible-range profile from candle volume (labelled "candles"). */
  showProfile?: boolean;
  profileValueAreaPercent?: number;
  /** Stored trade footprint; rendered over the candles when enabled. */
  footprint?: FootprintFeed | null;
  showFootprint?: boolean;
  /** Chart Tool outputs rendered over the main price pane. */
  toolOverlays?: ToolRenderOutput[];
  /** Chart Tool outputs rendered in their own auxiliary panes, keyed by instanceId. */
  toolPanes?: Map<string, ToolRenderOutput>;
  /** Built-in orderflow surface data (profile, TPO, depth heatmap, bubbles, liquidations). */
  surfaces?: ChartSurfaces;
  /** Device pixel ratio, used for the footprint legibility gate. */
  dpr?: number;
  /** Visible bar range (optional: surfaces may derive it from the viewport). */
  range?: { first: number; last: number };
  /** Footprint rendering options (display mode, shading, imbalance rule). */
  footprintOptions?: FootprintRenderOptions;
}

export interface FootprintRenderOptions {
  mode?: 'split' | 'stacked' | 'delta';
  /** 2..8 shading steps (default 4). */
  shadingSteps?: number;
  /** Percentage advantage for an imbalance mark (default 10). */
  imbalanceRatio?: number;
  /** Absolute volume floor for an imbalance mark (default 0). */
  imbalanceMinVolume?: number;
}

export interface RenderResult {
  layout: ChartLayout;
  /** Bar index under the crosshair (for the React legend). */
  hoveredIndex: number | null;
  /** Pane domains, reused by the engine for drawing hit tests. */
  panes: Array<{ id: string; type: PaneRect['type']; indicatorId?: string; toolId?: string; surface?: string; rect: PaneRect; domain: PriceDomain }>;
}

interface PaneDraw {
  rect: PaneRect;
  domain: PriceDomain;
}

const AXIS_FONT = 10;

function barTime(bar: PriceBar, index: number): number {
  if (bar.time != null) return bar.time;
  const parsed = Date.parse(`${bar.date}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : index;
}

function setFont(ctx: CanvasRenderingContext2D, theme: CanvasTheme, size = AXIS_FONT, weight = 400): void {
  ctx.font = `${weight} ${size}px ${theme.font.replace(/^\d+px /, '')}`;
}

function crisp(value: number): number {
  return Math.round(value) + 0.5;
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  align: CanvasTextAlign = 'left',
  baseline: CanvasTextBaseline = 'middle'
): void {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.fillText(text, x, y);
}

function visibleHighLow(bars: PriceBar[], first: number, last: number): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = first; i <= last; i++) {
    const bar = bars[i];
    if (!bar) continue;
    const high = bar.high ?? bar.close;
    const low = bar.low ?? bar.close;
    if (Number.isFinite(high)) max = Math.max(max, high);
    if (Number.isFinite(low)) min = Math.min(min, low);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  return { min, max };
}

function visibleSeriesRange(
  series: IndicatorResult['series'],
  first: number,
  last: number
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const entry of series) {
    for (let i = first; i <= last; i++) {
      const value = entry.data[i];
      if (value == null || !Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

function formatPriceSmart(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const decimals = abs >= 10 ? 2 : abs >= 1 ? 4 : 6;
  return value.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** Compute the domains and draw the grid + axes for every pane. */
export function drawChart(ctx: CanvasRenderingContext2D, input: RenderInput): RenderResult {
  const { width, height, theme } = input;
  // Renko packs wick-less bricks instead of calendar bars; everything below
  // (layout, scales, legend, crosshair) works on the brick series.
  const bars = input.chartType === 'renko' ? buildRenkoBars(input.bars) : input.bars;
  const layout = computeLayout(width, height, input.panes, input.compact);
  const range = visibleIndices(bars.length, layout.plot, input.spacing, input.offset);
  const draws: PaneDraw[] = [];

  for (const pane of layout.panes) {
    let domain: PriceDomain;
    if (pane.type === 'main') {
      const highLow = visibleHighLow(bars, range.first, range.last);
      // Overlay indicator values must fit too (EMA above the highs, etc.).
      const overlays = input.results.size
        ? [...input.results.values()].filter((result) => result.pane === 'overlay')
        : [];
      for (const result of overlays) {
        const seriesRange = visibleSeriesRange(result.series, range.first, range.last);
        if (seriesRange) {
          highLow.min = Math.min(highLow.min, seriesRange.min);
          highLow.max = Math.max(highLow.max, seriesRange.max);
        }
      }
      if (input.livePrice != null && Number.isFinite(input.livePrice)) {
        highLow.min = Math.min(highLow.min, input.livePrice);
        highLow.max = Math.max(highLow.max, input.livePrice);
      }
      const padded = paddedDomain(highLow.min, highLow.max, 0.07);
      domain = { ...padded, mode: 'linear' };
    } else if (pane.type === 'volume') {
      let max = 0;
      for (let i = range.first; i <= range.last; i++) max = Math.max(max, bars[i]?.volume ?? 0);
      domain = { min: 0, max: max > 0 ? max * 1.12 : 1, mode: 'linear' };
    } else if (pane.type === 'tool' || pane.type === 'surface') {
      let found: { min: number; max: number } | null = null;
      for (const layer of listPaneLayers()) {
        if (layer.matchesPane?.(pane, input)) {
          found = layer.domain?.(input, pane) ?? null;
          break;
        }
      }
      domain = found && Number.isFinite(found.min) && Number.isFinite(found.max) && found.max > found.min
        ? { ...found, mode: 'linear' }
        : { min: 0, max: 1, mode: 'linear' };
    } else {
      const result = pane.indicatorId ? input.results.get(pane.indicatorId) : undefined;
      const seriesRange = result ? visibleSeriesRange(result.series, range.first, range.last) : null;
      let low = result?.yMin ?? seriesRange?.min ?? 0;
      let high = result?.yMax ?? seriesRange?.max ?? 1;
      // A histogram (MACD) needs its zero baseline inside the domain, otherwise
      // bars would be clipped against the pane edge.
      if (result?.series.some((series) => series.kind === 'bar')) {
        low = Math.min(low, 0);
        high = Math.max(high, 0);
      }
      const padded = paddedDomain(low, high, 0.08);
      domain = { ...padded, mode: 'linear' };
    }
    draws.push({ rect: pane, domain });
  }

  const yFor = (pane: PaneDraw, value: number): number =>
    pane.rect.y + valueToPosition(pane.domain, value) * pane.rect.height;
  const xFor = (index: number): number =>
    xForIndex(index, bars.length, layout.plot, input.spacing, input.offset);

  // ── background grid + price axes ───────────────────────────────────────────
  ctx.clearRect(0, 0, width, height);
  setFont(ctx, theme);
  for (const pane of draws) {
    const ticks = priceTicks(pane.domain, Math.max(2, Math.round(pane.rect.height / 44)));
    ctx.lineWidth = 1;
    for (const tick of ticks) {
      const y = crisp(pane.rect.y + tick.position * pane.rect.height);
      ctx.strokeStyle = theme.grid;
      ctx.beginPath();
      ctx.moveTo(pane.rect.x, y);
      ctx.lineTo(pane.rect.x + pane.rect.width, y);
      ctx.stroke();
      drawText(ctx, tick.label, pane.rect.x + pane.rect.width + 6, y, theme.axisDim, 'left');
    }
  }

  // Vertical time grid lines (shared across panes).
  const plot = layout.plot;
  const lastBar = bars[bars.length - 1];
  const firstBar = bars[0];
  const endTime = lastBar ? barTime(lastBar, bars.length - 1) + (lastBar.time ? 1 : 0) : Date.now();
  const startTime = firstBar ? barTime(firstBar, 0) : endTime - 3600_000;
  const ticks = timeTicks(startTime, Math.max(endTime, startTime + 1), {
    widthPx: plot.width,
    rightPadPx: layout.insets.right,
  });
  let lastLabelRight = -Infinity;
  for (const tick of ticks) {
    // Find the index whose time bracket contains the tick (binary search).
    const index = timeToIndex(bars, tick.time);
    if (index == null) continue;
    const x = crisp(xFor(index));
    if (x < plot.x || x > plot.x + plot.width) continue;
    ctx.strokeStyle = tick.major ? theme.gridMajor : theme.grid;
    ctx.beginPath();
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.height);
    ctx.stroke();
    // Thin crowded labels rather than letting them overprint (the right edge
    // compresses month labels when the last bar is mid-month).
    const labelWidth = ctx.measureText(tick.label).width;
    const left = x - labelWidth / 2;
    if (left < plot.x + 2 || left + labelWidth > plot.x + plot.width + layout.insets.right - 2) continue;
    if (left < lastLabelRight + 8) continue;
    drawText(ctx, tick.label, x, plot.y + plot.height + 11, theme.axisDim, 'center');
    lastLabelRight = left + labelWidth;
  }

  // ── volume ─────────────────────────────────────────────────────────────────
  const volumePane = draws.find((pane) => pane.rect.type === 'volume');
  if (volumePane) {
    const widths = candleWidths(input.spacing, 1);
    for (let i = range.first; i <= range.last; i++) {
      const bar = bars[i];
      if (!bar || bar.volume == null || bar.volume <= 0) continue;
      const value = Math.min(volumePane.domain.max, bar.volume);
      const y = yFor(volumePane, value);
      const x = xFor(i);
      const up = (bar.close ?? 0) >= (bar.open ?? bar.close ?? 0);
      ctx.fillStyle = up ? theme.up : theme.down;
      ctx.globalAlpha = theme.volumeAlpha;
      ctx.fillRect(x - widths.body / 2, y, Math.max(1, widths.body), volumePane.rect.y + volumePane.rect.height - y);
      ctx.globalAlpha = 1;
    }
    drawText(ctx, 'Volume', volumePane.rect.x + 6, volumePane.rect.y + 10, theme.textDim);
  }

  const helpers: SurfaceHelpers = {
    drawText, setFont, crisp, formatCompact, formatPriceSmart, roundRect, barTime,
  };

  // ── registered pane layers (tool panes, built-in orderflow surfaces) ─────
  const paneLayers = listPaneLayers();
  for (const pane of draws) {
    if (pane.rect.type !== 'tool' && pane.rect.type !== 'surface') continue;
    for (const layer of paneLayers) {
      if (!layer.matchesPane?.(pane.rect, input)) continue;
      const context: LayerContext = {
        ctx,
        input,
        pane,
        range: { first: range.first, last: range.last },
        xFor,
        yFor: (value) => yFor(pane, value),
        helpers,
      };
      layer.render(context);
    }
  }

  // ── indicator panes ────────────────────────────────────────────────────────
  for (const pane of draws) {
    if (pane.rect.type !== 'indicator' || !pane.rect.indicatorId) continue;
    const result = input.results.get(pane.rect.indicatorId);
    if (!result) continue;
    drawSeries(ctx, result, pane, range.first, range.last, xFor, yFor, input.theme);
    drawText(
      ctx,
      result.series[0]?.label ?? pane.rect.indicatorId,
      pane.rect.x + 6,
      pane.rect.y + 10,
      theme.textDim
    );
  }

  // ── price pane ─────────────────────────────────────────────────────────────
  const main = draws.find((pane) => pane.rect.type === 'main');
  if (main) {
    drawPrice(ctx, input, main, range.first, range.last, xFor, yFor);
    // Overlay indicators on the price pane.
    for (const result of input.results.values()) {
      if (result.pane !== 'overlay') continue;
      drawSeries(ctx, result, main, range.first, range.last, xFor, yFor, input.theme, true);
    }
    for (const layer of listLayers('main-over')) {
      if (layer.enabled && !layer.enabled(input)) continue;
      const context: LayerContext = {
        ctx,
        input,
        pane: main,
        range: { first: range.first, last: range.last },
        xFor,
        yFor: (value) => yFor(main, value),
        helpers,
      };
      layer.render(context);
    }
    drawLivePrice(ctx, input, main, yFor);
    drawDrawings(ctx, input, main, bars, xFor, yFor);
    drawLegend(ctx, input, main, range.first, range.last);
  }

  // ── crosshair ──────────────────────────────────────────────────────────────
  if (input.crosshair && main) {
    drawCrosshair(ctx, input, layout, draws, xFor, yFor);
  }

  return {
    layout,
    hoveredIndex:
      input.crosshair?.index != null && input.crosshair.index >= 0 && input.crosshair.index < bars.length
        ? input.crosshair.index
        : null,
    panes: draws.map((pane) => ({
      id: pane.rect.id,
      type: pane.rect.type,
      indicatorId: pane.rect.indicatorId,
      toolId: pane.rect.toolId,
      surface: pane.rect.surface,
      rect: pane.rect,
      domain: pane.domain,
    })),
  };
}

function timeToIndex(bars: PriceBar[], time: number): number | null {
  if (bars.length === 0) return null;
  let low = 0;
  let high = bars.length - 1;
  let best = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const value = barTime(bars[mid], mid);
    if (value <= time) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function drawPrice(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  pane: PaneDraw,
  first: number,
  last: number,
  xFor: (index: number) => number,
  yFor: (pane: PaneDraw, value: number) => number
): void {
  const { bars, theme } = input;
  const widths = candleWidths(input.spacing, 1);

  if (input.chartType === 'line' || input.chartType === 'area') {
    ctx.beginPath();
    let started = false;
    for (let i = first; i <= last; i++) {
      const bar = bars[i];
      if (!bar) continue;
      const x = xFor(i);
      const y = yFor(pane, bar.close);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (input.chartType === 'area' && started) {
      const gradient = ctx.createLinearGradient(0, pane.rect.y, 0, pane.rect.y + pane.rect.height);
      gradient.addColorStop(0, `${theme.line}55`);
      gradient.addColorStop(1, `${theme.line}00`);
      ctx.lineTo(xFor(last), pane.rect.y + pane.rect.height);
      ctx.lineTo(xFor(first), pane.rect.y + pane.rect.height);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }
    return;
  }

  for (let i = first; i <= last; i++) {
    const bar = bars[i];
    if (!bar) continue;
    const open = bar.open ?? bar.close;
    const close = bar.close;
    const high = bar.high ?? Math.max(open, close);
    const low = bar.low ?? Math.min(open, close);
    const x = Math.round(xFor(i));
    const yHigh = yFor(pane, high);
    const yLow = yFor(pane, low);
    const yOpen = yFor(pane, open);
    const yClose = yFor(pane, close);
    const up = close >= open;
    const priceColor = up ? theme.up : theme.down;
    const flowColumn = input.chartType === 'orderflow' && input.footprint
      ? columnForBucket(input.footprint, barTimestamp(bar))
      : null;
    const color = flowColumn ? (flowColumn.delta >= 0 ? theme.up : theme.down) : priceColor;

    if (input.chartType === 'ohlc') {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      const mid = crisp(x);
      ctx.beginPath();
      ctx.moveTo(mid, yHigh);
      ctx.lineTo(mid, yLow);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - widths.body / 2, crisp(yOpen));
      ctx.lineTo(x, crisp(yOpen));
      ctx.moveTo(x, crisp(yClose));
      ctx.lineTo(x + widths.body / 2, crisp(yClose));
      ctx.stroke();
      continue;
    }

    // Wick first, then the body on top (flow surface order).
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, widths.wick);
    const mid = crisp(x);
    ctx.beginPath();
    ctx.moveTo(mid, Math.min(yHigh, yLow));
    ctx.lineTo(mid, Math.max(yHigh, yLow));
    ctx.stroke();

    const bodyTop = Math.min(yOpen, yClose);
    const bodyHeight = Math.max(1, Math.abs(yClose - yOpen));
    ctx.fillStyle = color;
    // Footprint mode keeps the body as a faint context behind the clusters,
    // but only on bars that actually have a matching footprint column.
    const hasFootprintCol = Boolean(
      (input.showFootprint || input.chartType === 'orderflow') && input.footprint
        && columnForBucket(input.footprint, barTimestamp(bar))
    );
    ctx.globalAlpha = hasFootprintCol ? (input.chartType === 'orderflow' ? 0.32 : 0.18) : 1;
    ctx.fillRect(
      Math.round(x - widths.body / 2),
      Math.round(bodyTop),
      Math.max(1, widths.body),
      Math.round(bodyHeight)
    );
    ctx.globalAlpha = 1;
    if (input.chartType === 'orderflow') {
      // Outline follows price direction while the body fill follows delta.
      if (flowColumn) {
        ctx.strokeStyle = priceColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(
          Math.round(x - widths.body / 2) + 0.5,
          Math.round(bodyTop) + 0.5,
          Math.max(1, Math.round(widths.body)) - 1,
          Math.max(1, Math.round(bodyHeight)) - 1
        );
      }
      if (flowColumn && !input.showFootprint && widths.body >= 28) {
        const deltaText = `${flowColumn.delta >= 0 ? '+' : ''}${formatCompact(flowColumn.delta)}`;
        setFont(ctx, theme, 8, 600);
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(deltaText, x, Math.min(pane.rect.y + pane.rect.height - 8, Math.max(pane.rect.y + 10, (yHigh + yLow) / 2)));
      }
      if (flowColumn) {
        // Buy/sell split strip at the bottom of the candle body.
        const total = flowColumn.buy + flowColumn.sell;
        if (total > 0) {
          const barW = Math.max(2, widths.body + 2);
          const left = Math.round(x - barW / 2);
          const stripY = Math.round(Math.max(yOpen, yClose)) + 2;
          const buyW = Math.max(1, Math.min(barW - 1, Math.round((flowColumn.buy / total) * barW)));
          ctx.fillStyle = theme.up;
          ctx.fillRect(left, stripY, Math.min(barW, buyW), 2);
          ctx.fillStyle = theme.down;
          ctx.fillRect(left + buyW, stripY, Math.max(1, barW - buyW), 2);
        }
      }
    }
  }
}

function drawSeries(
  ctx: CanvasRenderingContext2D,
  result: IndicatorResult,
  pane: PaneDraw,
  first: number,
  last: number,
  xFor: (index: number) => number,
  yFor: (pane: PaneDraw, value: number) => number,
  theme: CanvasTheme,
  overlay = false
): void {
  result.series.forEach((series, seriesIndex) => {
    if (series.kind === 'bar') {
      for (let i = first; i <= last; i++) {
        const value = series.data[i];
        if (value == null || !Number.isFinite(value)) continue;
        const zero = yFor(pane, 0);
        const y = yFor(pane, value);
        const x = xFor(i);
        ctx.fillStyle = value >= 0 ? theme.up : theme.down;
        ctx.globalAlpha = 0.75;
        ctx.fillRect(x - 2, Math.min(y, zero), 4, Math.max(1, Math.abs(zero - y)));
        ctx.globalAlpha = 1;
      }
      return;
    }
    const color = series.color ?? theme.series[seriesIndex % theme.series.length];
    ctx.strokeStyle = color;
    ctx.lineWidth = overlay ? 1.5 : 1.4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let started = false;
    for (let i = first; i <= last; i++) {
      const value = series.data[i];
      if (value == null || !Number.isFinite(value)) {
        started = false;
        continue;
      }
      const x = xFor(i);
      const y = yFor(pane, value);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  });
}

function barTimestamp(bar: PriceBar): number {
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (!bar.date) return Number.NaN;
  return bar.date.includes('T') || bar.date.includes(' ')
    ? Date.parse(bar.date)
    : Date.parse(`${bar.date}T00:00:00Z`);
}

function formatFootprintDelta(delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  return `${sign}${formatFootprintValue(Math.abs(delta))}`;
}

function drawDrawings(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  pane: PaneDraw,
  bars: PriceBar[],
  xFor: (index: number) => number,
  yFor: (pane: PaneDraw, value: number) => number
): void {
  const drawings = input.drawings ?? [];
  if (drawings.length === 0 && !input.draft) return;
  const times = bars.map((bar, index) => barTime(bar, index));
  const frame: DrawingFrame = {
    times,
    xForIndex: xFor,
    yForPrice: (price) => yFor(pane, price),
    priceForY: (y) => pane.domain.max + (pane.domain.min - pane.domain.max) * ((y - pane.rect.y) / pane.rect.height),
  };
  const selected = new Set(input.selectedIds ?? (input.selectedId ? [input.selectedId] : []));
  for (const drawing of drawings) {
    drawOneDrawing(ctx, drawing, frame, pane, input, selected.has(drawing.id), false);
  }
  if (input.draft) {
    drawOneDrawing(ctx, input.draft, frame, pane, input, false, true);
  }
  if (input.marquee) {
    const x = Math.min(input.marquee.x0, input.marquee.x1);
    const y = Math.min(input.marquee.y0, input.marquee.y1);
    const w = Math.abs(input.marquee.x1 - input.marquee.x0);
    const h = Math.abs(input.marquee.y1 - input.marquee.y0);
    ctx.save();
    ctx.fillStyle = input.theme.series[0] ?? input.theme.line;
    ctx.globalAlpha = 0.1;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = input.theme.series[0] ?? input.theme.line;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(crisp(x), crisp(y), w, h);
    ctx.restore();
  }
}

function drawOneDrawing(
  ctx: CanvasRenderingContext2D,
  drawing: ChartDrawing,
  frame: DrawingFrame,
  pane: PaneDraw,
  input: RenderInput,
  selected: boolean,
  draft: boolean
): void {
  if (!drawing.visible) return;
  const theme = input.theme;
  const color = selected ? '#fbbf24' : drawing.style?.color || theme.series[1] || theme.line;
  const lineWidth = selected ? 2 : Math.max(1, Math.min(3, drawing.style?.width ?? 1.4));
  const left = pane.rect.x;
  const right = pane.rect.x + pane.rect.width;
  const top = pane.rect.y;
  const bottom = pane.rect.y + pane.rect.height;
  const xOf = (time: number) => timeToX(frame.times, time, frame);
  const yOf = (price: number) => frame.yForPrice(price);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash(draft ? [5, 4] : drawing.style?.lineStyle === 'dashed' ? [8, 5] : []);
  ctx.globalAlpha = draft ? 0.75 : 1;

  const label = (text: string, x: number, y: number) => {
    setFont(ctx, theme, 9, 600);
    const width = ctx.measureText(text).width + 8;
    ctx.fillStyle = theme.tooltipBg;
    roundRect(ctx, x, y - 7, width, 14, 3);
    ctx.fill();
    drawText(ctx, text, x + 4, y, theme.tooltipText, 'left');
    ctx.fillStyle = color;
  };

  switch (drawing.type) {
    case 'horizontal': {
      const y = crisp(yOf(drawing.price));
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      label(formatPriceSmart(drawing.price), right - Math.min(80, ctx.measureText(formatPriceSmart(drawing.price)).width + 12), y);
      break;
    }
    case 'vertical': {
      const x = crisp(xOf(drawing.time));
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
      ctx.stroke();
      break;
    }
    case 'text': {
      const x = xOf(drawing.point.time);
      const y = yOf(drawing.point.price);
      setFont(ctx, theme, 10, 600);
      drawText(ctx, drawing.text || 'Note', x, y, color, 'left');
      break;
    }
    case 'trendline':
    case 'arrow':
    case 'ray': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      let ex = x2;
      let ey = y2;
      if (drawing.type === 'ray' && x2 !== x1) {
        const slope = (y2 - y1) / (x2 - x1);
        ex = right;
        ey = y1 + (ex - x1) * slope;
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      if (drawing.type === 'arrow') {
        const angle = Math.atan2(ey - y1, ex - x1);
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - 8 * Math.cos(angle - 0.4), ey - 8 * Math.sin(angle - 0.4));
        ctx.lineTo(ex - 8 * Math.cos(angle + 0.4), ey - 8 * Math.sin(angle + 0.4));
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'rectangle': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);
      ctx.globalAlpha = 0.14;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.globalAlpha = 1;
      ctx.strokeRect(rx, ry, rw, rh);
      break;
    }
    case 'fibonacci': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      const levels = drawing.levels ?? [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
      for (const level of levels) {
        const y = crisp(y1 + (y2 - y1) * level);
        ctx.globalAlpha = level === 0 || level === 1 ? 0.9 : 0.65;
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();
        ctx.globalAlpha = 1;
        label(`${(level * 100).toFixed(1)}%  ${formatPriceSmart(drawing.start.price + (drawing.end.price - drawing.start.price) * level)}`, Math.min(x1, x2) + 2, y);
      }
      break;
    }
    case 'measure': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const delta = drawing.end.price - drawing.start.price;
      const pct = drawing.start.price ? (delta / drawing.start.price) * 100 : 0;
      label(`${delta >= 0 ? '+' : ''}${formatPriceSmart(delta)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, (x1 + x2) / 2 + 6, (y1 + y2) / 2);
      break;
    }
    case 'long-position':
    case 'short-position': {
      const entry = yOf(drawing.entry.price);
      const stop = yOf(drawing.stop.price);
      const target = yOf(drawing.takeProfit.price);
      const x1 = xOf(drawing.entry.time);
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = theme.down;
      ctx.fillRect(x1, Math.min(entry, stop), right - x1, Math.abs(stop - entry));
      ctx.fillStyle = theme.up;
      ctx.fillRect(x1, Math.min(entry, target), right - x1, Math.abs(target - entry));
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x1, crisp(entry));
      ctx.lineTo(right, crisp(entry));
      ctx.stroke();
      break;
    }
    case 'horizontal-ray': {
      const y = crisp(yOf(drawing.start.price));
      const x = xOf(drawing.start.time);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      label(formatPriceSmart(drawing.start.price), right - Math.min(80, ctx.measureText(formatPriceSmart(drawing.start.price)).width + 12), y);
      break;
    }
    case 'parallel-channel': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      const slope = x2 !== x1 ? (y2 - y1) / (x2 - x1) : 0;
      const offset = -Math.min(80, Math.max(18, Math.abs(y2 - y1) * 0.6));
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(right, y1 + (right - x1) * slope);
      ctx.moveTo(x1, y1 + offset);
      ctx.lineTo(right, y1 + offset + (right - x1) * slope);
      ctx.stroke();
      ctx.save();
      ctx.globalAlpha = 0.1;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(right, y1 + (right - x1) * slope);
      ctx.lineTo(right, y1 + offset + (right - x1) * slope);
      ctx.lineTo(x1, y1 + offset);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      break;
    }
    case 'fib-extension': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      const levels = drawing.levels ?? [0, 0.618, 1, 1.272, 1.618, 2, 2.618];
      const base = y1 + (y2 - y1);
      for (const level of levels) {
        const y = crisp(level <= 1 ? y1 + (y2 - y1) * level : base + (y2 - y1) * (level - 1));
        ctx.globalAlpha = 0.7;
        ctx.beginPath();
        ctx.moveTo(Math.min(x1, x2), y);
        ctx.lineTo(right, y);
        ctx.stroke();
        ctx.globalAlpha = 1;
        const price = drawing.start.price + (drawing.end.price - drawing.start.price) * level;
        label(`${(level * 100).toFixed(1)}%  ${formatPriceSmart(price)}`, Math.min(x1, x2) + 2, y);
      }
      break;
    }
    case 'brush':
    case 'highlighter': {
      const pts = drawing.points.length > 1 ? drawing.points : [drawing.start, drawing.end];
      ctx.lineWidth = drawing.type === 'highlighter' ? Math.max(10, lineWidth * 5) : Math.max(1.5, lineWidth * 1.5);
      ctx.globalAlpha = drawing.type === 'highlighter' ? 0.35 : (draft ? 0.7 : 1);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = xOf(pts[i].time);
        const y = yOf(pts[i].price);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      break;
    }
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
    case 'heart': {
      const x1 = xOf(drawing.start.time);
      const y1 = yOf(drawing.start.price);
      const x2 = xOf(drawing.end.time);
      const y2 = yOf(drawing.end.price);
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.abs(x2 - x1) / 2;
      const ry = Math.abs(y2 - y1) / 2;
      ctx.beginPath();
      if (drawing.type === 'circle') {
        ctx.arc(cx, cy, Math.max(1, Math.min(rx, ry)), 0, Math.PI * 2);
      } else if (drawing.type === 'oval') {
        ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      } else if (drawing.type === 'square') {
        const side = Math.min(rx, ry) * 2;
        ctx.rect(cx - side / 2, cy - side / 2, side, side);
      } else {
        const polygon = shapePolygon(drawing.type, cx, cy, rx, ry);
        ctx.moveTo(polygon[0][0], polygon[0][1]);
        for (let i = 1; i < polygon.length; i++) ctx.lineTo(polygon[i][0], polygon[i][1]);
        ctx.closePath();
      }
      ctx.save();
      ctx.globalAlpha = drawing.fillOpacity ?? 0.08;
      ctx.fill();
      ctx.restore();
      ctx.stroke();
      break;
    }
    default:
      break;
  }
  ctx.restore();
}

function drawLivePrice(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  pane: PaneDraw,
  yFor: (pane: PaneDraw, value: number) => number
): void {
  const price = input.livePrice ?? input.bars[input.bars.length - 1]?.close;
  if (price == null || !Number.isFinite(price)) return;
  const lastBar = input.bars[input.bars.length - 1];
  // Tint by the current candle's direction (the same rule as the candle body),
  // so a flat quote on a green bar does not show a red tag.
  const up = lastBar ? lastBar.close >= (lastBar.open ?? lastBar.close) : true;
  const color = up ? input.theme.up : input.theme.down;
  const y = crisp(yFor(pane, price));
  const right = pane.rect.x + pane.rect.width;

  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pane.rect.x, y);
  ctx.lineTo(right, y);
  ctx.stroke();
  ctx.restore();

  // Price tag on the axis, in the app's pill language.
  const label = formatPriceSmart(price);
  setFont(ctx, input.theme, 10, 600);
  const tagWidth = ctx.measureText(label).width + 10;
  const tagX = right + 3;
  const tagY = y - 8;
  ctx.fillStyle = color;
  roundRect(ctx, tagX, tagY, Math.max(1, Math.min(tagWidth, input.width - tagX - 2)), 16, 4);
  ctx.fill();
  drawText(ctx, label, tagX + 5, y, input.theme.dark ? '#0a0a0a' : '#ffffff', 'left');
}

function drawLegend(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  pane: PaneDraw,
  first: number,
  last: number
): void {
  const index = clampIndex(input.crosshair?.index ?? last, first, last);
  const bar = input.bars[index];
  if (!bar) return;
  // A soft top band keeps the readout legible over wicks without hiding them.
  const band = ctx.createLinearGradient(0, pane.rect.y, 0, pane.rect.y + 28);
  band.addColorStop(0, input.theme.dark ? 'rgba(9,9,11,0.55)' : 'rgba(255,255,255,0.72)');
  band.addColorStop(1, input.theme.dark ? 'rgba(9,9,11,0)' : 'rgba(255,255,255,0)');
  ctx.fillStyle = band;
  ctx.fillRect(pane.rect.x, pane.rect.y, pane.rect.width, 28);

  const open = bar.open ?? bar.close;
  const change = open ? ((bar.close - open) / open) * 100 : 0;
  const up = change >= 0;
  const color = up ? input.theme.up : input.theme.down;

  setFont(ctx, input.theme, 11, 700);
  let x = pane.rect.x + 6;
  const y = pane.rect.y + 12;
  drawText(ctx, input.symbol, x, y, input.theme.text, 'left');
  x += ctx.measureText(input.symbol).width + 8;
  setFont(ctx, input.theme, 10, 400);
  drawText(ctx, input.timeframe, x, y, input.theme.textDim, 'left');
  x += ctx.measureText(input.timeframe).width + 10;
  const fields: Array<[string, string]> = [
    ['O', formatPriceSmart(open)],
    ['H', formatPriceSmart(bar.high ?? bar.close)],
    ['L', formatPriceSmart(bar.low ?? bar.close)],
    ['C', formatPriceSmart(bar.close)],
  ];
  for (const [key, value] of fields) {
    drawText(ctx, key, x, y, input.theme.textDim, 'left');
    x += ctx.measureText(key).width + 3;
    drawText(ctx, value, x, y, key === 'C' ? color : input.theme.text, 'left');
    x += ctx.measureText(value).width + 8;
  }
  drawText(
    ctx,
    `${up ? '+' : ''}${change.toFixed(2)}%`,
    x,
    y,
    color,
    'left'
  );
  x += ctx.measureText(`${up ? '+' : ''}${change.toFixed(2)}%`).width + 8;
  if (bar.volume != null) {
    drawText(ctx, 'Vol', x, y, input.theme.textDim, 'left');
    x += ctx.measureText('Vol').width + 3;
    drawText(ctx, formatCompact(bar.volume), x, y, input.theme.textDim, 'left');
    x += ctx.measureText(formatCompact(bar.volume)).width + 8;
  }

  // Footprint bars carry a bid/ask readout so the orderflow numbers are visible
  // without hovering the cluster itself.
  if (input.showFootprint && input.footprint) {
    const column = columnForBucket(input.footprint, barTime(bar, index));
    if (column) {
      const delta = column.delta;
      const deltaColor = delta > 0 ? input.theme.up : delta < 0 ? input.theme.down : input.theme.textDim;
      drawText(ctx, 'Δ', x, y, input.theme.textDim, 'left');
      x += ctx.measureText('Δ').width + 3;
      drawText(ctx, formatFootprintDelta(delta), x, y, deltaColor, 'left');
      x += ctx.measureText(formatFootprintDelta(delta)).width + 8;
      setFont(ctx, input.theme, 9, 400);
      drawText(ctx, `B ${formatFootprintValue(column.buy)} · S ${formatFootprintValue(column.sell)}`, x, y, input.theme.textDim, 'left');
    }
  }
}

function drawCrosshair(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  layout: ChartLayout,
  draws: PaneDraw[],
  xFor: (index: number) => number,
  yFor: (pane: PaneDraw, value: number) => number
): void {
  const crosshair = input.crosshair;
  if (!crosshair) return;
  const pane = draws.find(
    (entry) => crosshair.y >= entry.rect.y && crosshair.y <= entry.rect.y + entry.rect.height
  ) ?? draws[0];
  if (!pane) return;
  const index = crosshair.index;
  const x = crisp(crosshair.x);
  const y = crisp(crosshair.y);

  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = input.theme.crosshair;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, layout.plot.y);
  ctx.lineTo(x, layout.plot.y + layout.plot.height);
  ctx.moveTo(layout.plot.x, y);
  ctx.lineTo(layout.plot.x + layout.plot.width, y);
  ctx.stroke();
  ctx.restore();

  // Price tag at the right axis.
  const t = (y - pane.rect.y) / pane.rect.height;
  const value = domainValueAt(pane.domain, t);
  const priceLabel = formatPriceSmart(value);
  setFont(ctx, input.theme, 10, 600);
  const priceWidth = ctx.measureText(priceLabel).width + 10;
  const tagX = layout.plot.x + layout.plot.width + 3;
  ctx.fillStyle = input.theme.tooltipBg;
  roundRect(ctx, tagX, y - 8, Math.min(priceWidth, input.width - tagX - 2), 16, 4);
  ctx.fill();
  drawText(ctx, priceLabel, tagX + 5, y, input.theme.tooltipText, 'left');

  // Time tag at the bottom axis.
  const bar = index != null ? input.bars[index] : null;
  if (bar) {
    const date = new Date(barTime(bar, index ?? 0));
    const label = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')} ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
    const timeWidth = ctx.measureText(label).width + 12;
    const timeX = Math.min(Math.max(x - timeWidth / 2, layout.plot.x), layout.plot.x + layout.plot.width - timeWidth);
    ctx.fillStyle = input.theme.tooltipBg;
    roundRect(ctx, timeX, layout.plot.y + layout.plot.height + 2, timeWidth, 16, 4);
    ctx.fill();
    drawText(ctx, label, timeX + 6, layout.plot.y + layout.plot.height + 10, input.theme.tooltipText, 'left');
  }
}

function domainValueAt(domain: PriceDomain, t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  if (domain.mode === 'log') {
    const min = Math.max(domain.min, Number.MIN_VALUE);
    return Math.exp(Math.log(domain.max) + (Math.log(min) - Math.log(domain.max)) * clamped);
  }
  return domain.max + (domain.min - domain.max) * clamped;
}

function clampIndex(index: number, first: number, last: number): number {
  return Math.max(0, Math.min(last, Math.max(first, index)));
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}
