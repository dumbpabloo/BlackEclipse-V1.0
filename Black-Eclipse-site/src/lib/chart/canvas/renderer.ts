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
import { buildCandleVolumeProfile } from './volume-profile';
import { columnForBucket, type FootprintFeed } from './footprint';
import {
  footprintColumnWidth,
  footprintTextPlan,
  formatFootprintValue,
  layoutFootprintCell,
  type FootprintDisplayMode,
} from './footprint-layout';
import type { CanvasTheme } from './theme';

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
  /** Visible-range profile from candle volume (labelled "candles"). */
  showProfile?: boolean;
  profileValueAreaPercent?: number;
  /** Stored trade footprint; rendered over the candles when enabled. */
  footprint?: FootprintFeed | null;
  showFootprint?: boolean;
  /** Device pixel ratio, used for the footprint legibility gate. */
  dpr?: number;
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
  panes: Array<{ id: string; type: PaneRect['type']; indicatorId?: string; rect: PaneRect; domain: PriceDomain }>;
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
  const { width, height, bars, theme } = input;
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
    if (input.showFootprint && input.footprint) {
      drawFootprint(ctx, input, main, bars, range.first, range.last, xFor, yFor);
    }
    if (input.showProfile !== false) drawVolumeProfile(ctx, input, main, bars, range.first, range.last, yFor);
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
    const color = up ? theme.up : theme.down;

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
    // Footprint mode keeps the body as a faint context behind the clusters.
    ctx.globalAlpha = input.showFootprint && input.footprint ? 0.18 : 1;
    ctx.fillRect(
      Math.round(x - widths.body / 2),
      Math.round(bodyTop),
      Math.max(1, widths.body),
      Math.round(bodyHeight)
    );
    ctx.globalAlpha = 1;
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

function drawFootprint(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  pane: PaneDraw,
  bars: PriceBar[],
  first: number,
  last: number,
  xFor: (index: number) => number,
  yFor: (pane: PaneDraw, value: number) => number
): void {
  const feed = input.footprint;
  if (!feed || feed.columns.length === 0) return;

  // Match each visible bar to its bucket by time (daily bars share the bucket
  // start; intraday bars align to the minute).
  const pairs: Array<{ index: number; column: NonNullable<ReturnType<typeof columnForBucket>> }> = [];
  for (let i = first; i <= last; i++) {
    const bar = bars[i];
    if (!bar) continue;
    const time = bar.time ?? Date.parse(`${bar.date}T00:00:00Z`);
    if (!Number.isFinite(time)) continue;
    const column = columnForBucket(feed, time);
    if (column) pairs.push({ index: i, column });
  }
  if (pairs.length === 0) return;

  let maxCell = 1;
  let maxDelta = 1;
  for (const { column } of pairs) {
    for (const level of column.levels) {
      maxCell = Math.max(maxCell, level.buy, level.sell);
      maxDelta = Math.max(maxDelta, Math.abs(level.buy - level.sell));
    }
  }

  const columnWidth = footprintColumnWidth(input.spacing);
  const half = columnWidth / 2;
  const text = footprintTextPlan(columnWidth, input.dpr ?? 1);
  const options = input.footprintOptions ?? {};
  const mode: FootprintDisplayMode = options.mode ?? 'split';
  const steps = options.shadingSteps ?? 4;

  for (const { index, column } of pairs) {
    const x = xFor(index);
    const left = x - half;
    const right = x + half;

    // Coalesce sub-pixel price rows: a $0.01 tick on a $2.50 range is ~1 px,
    // which cannot be read. Neighbouring levels within one row are merged, like
    // flowsurface's pixel-row footprint mode.
    const rows: Array<{ y: number; buy: number; sell: number }> = [];
    for (const level of column.levels) {
      const y = yFor(pane, level.price);
      const last = rows[rows.length - 1];
      if (last && Math.abs(last.y - y) < 5.5) {
        last.buy += level.buy;
        last.sell += level.sell;
      } else {
        rows.push({ y, buy: level.buy, sell: level.sell });
      }
    }
    const rowGap = rows.length > 1 ? Math.abs(rows[1].y - rows[0].y) : 10;
    const rowHeight = Math.max(1, Math.min(9, rowGap - 0.5));
    const showText = text.showText && rowGap >= 6;

    for (const row of rows) {
      const cellHeight = Math.max(1, Math.round(rowHeight));
      const y0 = Math.round(row.y - rowHeight / 2);

      if (mode === 'stacked') {
        // One column: sells grow from the row's bottom half, buys from the top.
        const sell = layoutFootprintCell({
          value: row.sell, maxValue: maxCell, halfWidthPx: columnWidth, otherValue: row.buy,
          text, side: 'bid', shadingSteps: steps,
        });
        const buy = layoutFootprintCell({
          value: row.buy, maxValue: maxCell, halfWidthPx: columnWidth, otherValue: row.sell,
          text, side: 'ask', shadingSteps: steps,
        });
        const eachHeight = Math.max(1, Math.floor(cellHeight / 2));
        if (row.sell > 0) {
          ctx.globalAlpha = 0.22 + 0.62 * sell.intensity;
          ctx.fillStyle = input.theme.down;
          ctx.fillRect(Math.round(left), y0 + eachHeight, Math.max(1, Math.round(sell.widthPx)), eachHeight);
        }
        if (row.buy > 0) {
          ctx.globalAlpha = 0.22 + 0.62 * buy.intensity;
          ctx.fillStyle = input.theme.up;
          ctx.fillRect(Math.round(left), y0, Math.max(1, Math.round(buy.widthPx)), eachHeight);
        }
        ctx.globalAlpha = 1;
        if (showText) {
          setFont(ctx, input.theme, text.fontPx, 600);
          drawText(ctx, formatCompact(row.buy + row.sell), right - 1, row.y, input.theme.textDim, 'right');
        }
      } else if (mode === 'delta') {
        const delta = row.buy - row.sell;
        const deltaWidth = Math.max(delta !== 0 ? 1 : 0, (Math.abs(delta) / maxDelta) * (columnWidth - 1));
        ctx.globalAlpha = 0.7;
        ctx.fillStyle = delta >= 0 ? input.theme.up : input.theme.down;
        const w = Math.round(deltaWidth);
        ctx.fillRect(Math.round(delta >= 0 ? x : x - w), y0, Math.max(1, w), cellHeight);
        ctx.globalAlpha = 1;
        if (showText) {
          setFont(ctx, input.theme, text.fontPx, 600);
          drawText(ctx, formatFootprintDelta(delta), x + 1, row.y, input.theme.textDim, 'left');
        }
      } else {
        // split-bar: bid and ask in their own halves.
        const sell = layoutFootprintCell({
          value: row.sell, maxValue: maxCell, halfWidthPx: half, otherValue: row.buy,
          text, side: 'bid', shadingSteps: steps,
        });
        const buy = layoutFootprintCell({
          value: row.buy, maxValue: maxCell, halfWidthPx: half, otherValue: row.sell,
          text, side: 'ask', shadingSteps: steps,
        });
        if (row.sell > 0) {
          ctx.globalAlpha = 0.22 + 0.62 * sell.intensity;
          ctx.fillStyle = input.theme.down;
          ctx.fillRect(
            Math.round(left + half - 1 - sell.widthPx),
            y0,
            Math.max(1, Math.round(sell.widthPx)),
            cellHeight
          );
        }
        if (row.buy > 0) {
          ctx.globalAlpha = 0.22 + 0.62 * buy.intensity;
          ctx.fillStyle = input.theme.up;
          ctx.fillRect(
            Math.round(right - half + 1),
            y0,
            Math.max(1, Math.round(buy.widthPx)),
            cellHeight
          );
        }
        ctx.globalAlpha = 1;

        // Imbalance marks sit on the outside edge of the dominant side.
        if (sell.imbalanced && columnWidth >= 8) {
          ctx.fillStyle = input.theme.down;
          ctx.fillRect(Math.round(left), y0, 1, cellHeight);
        }
        if (buy.imbalanced && columnWidth >= 8) {
          ctx.fillStyle = input.theme.up;
          ctx.fillRect(Math.round(right) - 1, y0, 1, cellHeight);
        }

        if (showText && text.twoSided) {
          if (row.sell > 0) {
            setFont(ctx, input.theme, text.fontPx, 600);
            drawText(ctx, formatFootprintValue(row.sell), x - 1, row.y, input.theme.textDim, 'right');
          }
          if (row.buy > 0) {
            setFont(ctx, input.theme, text.fontPx, 600);
            drawText(ctx, formatFootprintValue(row.buy), x + 1, row.y, input.theme.textDim, 'left');
          }
        } else if (showText) {
          // One label per row: the row total, right-aligned inside the bar.
          setFont(ctx, input.theme, text.fontPx, 600);
          drawText(ctx, formatFootprintValue(row.buy + row.sell), right - 1, row.y, input.theme.textDim, 'right');
        }
      }
    }

    if (column.poc != null) {
      const y = crisp(yFor(pane, column.poc));
      ctx.strokeStyle = input.theme.series[1];
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}

function formatFootprintDelta(delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  const abs = Math.abs(delta);
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs)}`;
}

function drawVolumeProfile(
  ctx: CanvasRenderingContext2D,
  input: RenderInput,
  pane: PaneDraw,
  bars: PriceBar[],
  first: number,
  last: number,
  yFor: (pane: PaneDraw, value: number) => number
): void {
  const profile = buildCandleVolumeProfile(bars, first, last, {
    bins: Math.max(20, Math.min(120, Math.round(pane.rect.height / 5))),
    valueAreaPercent: input.profileValueAreaPercent ?? 70,
  });
  if (!profile || profile.levels.length < 2) return;

  const maxTotal = Math.max(...profile.levels.map((level) => level.total));
  if (maxTotal <= 0) return;
  const width = Math.min(140, Math.max(60, pane.rect.width * 0.18));
  const right = pane.rect.x + pane.rect.width - 6;
  const x0 = right - width;
  const rowHeight = Math.max(1, pane.rect.height / profile.levels.length);

  ctx.save();

  // Value-area band first, so individual rows sit on top of it.
  if (profile.vah != null && profile.val != null) {
    const yHigh = yFor(pane, profile.vah);
    const yLow = yFor(pane, profile.val);
    ctx.fillStyle = input.theme.series[1];
    ctx.globalAlpha = 0.07;
    ctx.fillRect(x0, Math.min(yHigh, yLow), width, Math.abs(yLow - yHigh));
    ctx.globalAlpha = 1;
  }

  for (const level of profile.levels) {
    const total = level.total / maxTotal;
    const barWidth = Math.max(1, total * width);
    const y = yFor(pane, level.price);
    const isPoc = level.price === profile.poc;
    const inValueArea = profile.vah != null && profile.val != null
      && level.price <= profile.vah && level.price >= profile.val;
    // Buy/sell split is a candle-direction approximation: draws as a stacked
    // bid/ask pair, at lower opacity than trade-print footprints.
    const sellShare = level.total > 0 ? level.sell / level.total : 0.5;
    const sellWidth = barWidth * sellShare;
    const buyWidth = barWidth - sellWidth;
    const alpha = isPoc ? 0.55 : inValueArea ? 0.34 : 0.2;
    const top = y - rowHeight / 2;
    const height = Math.max(1, rowHeight - 0.5);
    const start = x0 + width - barWidth;
    ctx.globalAlpha = alpha;
    if (buyWidth > 0) {
      ctx.fillStyle = input.theme.up;
      ctx.fillRect(start, top, buyWidth, height);
    }
    if (sellWidth > 0) {
      ctx.fillStyle = input.theme.down;
      ctx.fillRect(start + buyWidth, top, sellWidth, height);
    }
    if (isPoc) {
      ctx.fillStyle = input.theme.series[1];
      ctx.globalAlpha = 0.5;
      ctx.fillRect(start, top, 2, height);
    }
  }
  ctx.globalAlpha = 1;

  // POC / VAH / VAL lines, with compact labels at the profile's edge.
  const line = (price: number, color: string, label: string, dashed: boolean) => {
    const y = crisp(yFor(pane, price));
    ctx.save();
    ctx.setLineDash(dashed ? [4, 4] : []);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pane.rect.x, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.restore();
    setFont(ctx, input.theme, 9, 600);
    drawText(ctx, label, x0 + 2, y - 6, color, 'left');
  };
  if (profile.poc != null) line(profile.poc, input.theme.series[1], `POC ${formatPriceSmart(profile.poc)}`, false);
  if (profile.vah != null) line(profile.vah, input.theme.textDim, `VAH ${formatPriceSmart(profile.vah)}`, true);
  if (profile.val != null) line(profile.val, input.theme.textDim, `VAL ${formatPriceSmart(profile.val)}`, true);

  setFont(ctx, input.theme, 9, 600);
  drawText(ctx, 'VP · candles', x0, pane.rect.y + 22, input.theme.textDim, 'left');
  ctx.restore();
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
  for (const drawing of drawings) {
    drawOneDrawing(ctx, drawing, frame, pane, input, drawing.id === input.selectedId, false);
  }
  if (input.draft) {
    drawOneDrawing(ctx, input.draft, frame, pane, input, false, true);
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
