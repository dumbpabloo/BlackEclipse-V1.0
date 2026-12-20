// Built-in orderflow surface painters used by the registered layer stack:
// footprint, profile (exact trades or candle-derived), TPO, depth heatmap,
// volume bubbles and liquidations. Pure functions receiving the LayerContext.

import type { PriceBar } from '@/lib/chart/types';
import { analyzeFootprintLevels, columnForBucket, DEFAULT_FOOTPRINT_OPTIONS, type FootprintFeed } from './footprint';
import {
  footprintColumnWidth,
  footprintTextPlan,
  formatFootprintValue,
  type FootprintDisplayMode,
} from './footprint-layout';
import { buildCandleVolumeProfile } from './volume-profile';
import type { LayerContext } from './registry';
import type { DepthGrid } from '@/lib/orderflow/depth-map';
import { profileNodes } from '@/lib/chart/orderflow/profile';
import { drawToolOutput } from './tool-renderer';

export interface ProfileSurfaceData {
  levels: Array<{ price: number; buy: number; sell: number; total: number }>;
  poc: number | null;
  valueArea?: { val: number; vah: number; volume?: number; targetPercent?: number } | null;
  derived?: boolean;
  source?: string;
  trades?: number;
  /** Unfilled POC prices from earlier profiles (naked POC overlay). */
  nakedPocs?: number[];
}

export interface TpoSurfaceData {
  levels: Array<{ price: number; count: number; buy?: number; sell?: number; letters?: string }>;
  poc: number | null;
  valueLow: number | null;
  valueHigh: number | null;
  bucketMs?: number;
  periods?: number;
  total?: number;
  derived?: boolean;
  initialBalance?: { low: number; high: number } | null;
  singlePrints?: number[];
}

export interface BubbleTrade {
  ts: number;
  price: number;
  qty: number;
  side: 'buy' | 'sell';
}

export interface LiquidationMark {
  ts: number;
  price: number;
  qty: number;
  side: 'long' | 'short';
}

export interface ChartSurfaces {
  depthMap?: DepthGrid | null;
  profile?: ProfileSurfaceData | null;
  tpo?: TpoSurfaceData | null;
  bubbles?: BubbleTrade[] | null;
  liquidations?: LiquidationMark[] | null;
  reason?: string | null;
  depthReason?: string | null;
  tpoReason?: string | null;
}

function barTimeMs(bar: PriceBar, index: number): number {
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (!bar.date) return index;
  const parsed = Date.parse(bar.date.includes('T') ? bar.date : `${bar.date}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : index;
}

function timeAtXFraction(bars: PriceBar[], timeMs: number): number {
  if (!bars.length) return 0;
  let lo = 0;
  let hi = bars.length - 1;
  if (timeMs <= barTimeMs(bars[0], 0)) return 0;
  if (timeMs >= barTimeMs(bars[hi], hi)) return hi;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const tm = barTimeMs(bars[mid], mid);
    if (tm <= timeMs) lo = mid + 1; else hi = mid - 1;
  }
  const i0 = Math.max(0, hi);
  const i1 = Math.min(bars.length - 1, i0 + 1);
  const t0 = barTimeMs(bars[i0], i0);
  const t1 = barTimeMs(bars[i1], i1);
  if (i1 === i0 || t1 === t0) return i0;
  return i0 + (timeMs - t0) / (t1 - t0);
}

function timeToX(bars: PriceBar[], timeMs: number, xFor: (i: number) => number): number {
  return xFor(timeAtXFraction(bars, timeMs));
}

export function renderFootprintSurface(c: LayerContext): void {
  const { ctx, input, pane, range, xFor, yFor, helpers } = c;
  const feed = input.footprint as FootprintFeed | null | undefined;
  if (!feed || feed.columns.length === 0) return;
  const { bars, theme, spacing } = input;
  const { drawText, setFont, crisp, formatCompact, barTime } = helpers;
  const fpOptions = { ...DEFAULT_FOOTPRINT_OPTIONS, ...(feed.options ?? {}) };
  const display = (input.footprintOptions ?? {}) as {
    mode?: FootprintDisplayMode;
    shadingSteps?: number;
    imbalanceRatio?: number;
    imbalanceMinVolume?: number;
  };
  const mode: FootprintDisplayMode = display.mode ?? 'split';

  const pairs: Array<{ index: number; column: NonNullable<ReturnType<typeof columnForBucket>> }> = [];
  for (let i = range.first; i <= range.last; i += 1) {
    const bar = bars[i];
    if (!bar) continue;
    const time = barTime(bar, i);
    if (!Number.isFinite(time)) continue;
    const column = columnForBucket(feed, time);
    if (column) pairs.push({ index: i, column });
  }
  if (pairs.length === 0) return;

  const columnWidth = footprintColumnWidth(spacing);
  const half = columnWidth / 2;
  const textPlan = footprintTextPlan(columnWidth, input.dpr ?? 1);
  const wantText = textPlan.showText;
  const coalescePx = wantText ? 10.5 : 5.5;
  type CoalescedRow = {
    y: number; buy: number; sell: number; isPoc: boolean;
    buyImbalance: boolean; sellImbalance: boolean; diagonalBuy: boolean; diagonalSell: boolean;
  };
  const built: Array<{ index: number; column: (typeof pairs)[number]['column']; rows: CoalescedRow[]; columnMax: number }> = [];
  let maxCell = 1;
  for (const { index, column } of pairs) {
    const rows: CoalescedRow[] = [];
    const analysed = analyzeFootprintLevels(column, fpOptions);
    let columnMax = 1;
    for (let li = 0; li < column.levels.length; li += 1) {
      const level = column.levels[li];
      const a = analysed[li];
      const y = yFor(level.price);
      const isPoc = fpOptions.showPoc && Boolean(a?.isPoc);
      const lastRow = rows[rows.length - 1];
      if (lastRow && Math.abs(lastRow.y - y) < coalescePx) {
        lastRow.buy += level.buy;
        lastRow.sell += level.sell;
        if (isPoc) lastRow.isPoc = true;
        if (a?.buyImbalance) lastRow.buyImbalance = true;
        if (a?.sellImbalance) lastRow.sellImbalance = true;
        if (a?.diagonalBuy) lastRow.diagonalBuy = true;
        if (a?.diagonalSell) lastRow.diagonalSell = true;
      } else {
        rows.push({
          y, buy: level.buy, sell: level.sell, isPoc,
          buyImbalance: Boolean(a?.buyImbalance),
          sellImbalance: Boolean(a?.sellImbalance),
          diagonalBuy: fpOptions.diagonalImbalance && Boolean(a?.diagonalBuy),
          diagonalSell: fpOptions.diagonalImbalance && Boolean(a?.diagonalSell),
        });
      }
    }
    for (const row of rows) {
      columnMax = Math.max(columnMax, row.buy, row.sell);
      maxCell = Math.max(maxCell, row.buy, row.sell);
    }
    built.push({ index, column, rows, columnMax });
  }

  for (const { index, column, rows, columnMax } of built) {
    const x = xFor(index);
    const left = x - half;
    const right = x + half;
    const rowHeight = Math.max(2, Math.min(wantText ? 9.5 : 6, coalescePx - 1));
    const scaleMax = fpOptions.scale === 'column' ? columnMax : maxCell;
    for (const row of rows) {
      const sellWidth = row.sell > 0 ? Math.max(1, Math.min(1, row.sell / scaleMax) * (half - 1)) : 0;
      const buyWidth = row.buy > 0 ? Math.max(1, Math.min(1, row.buy / scaleMax) * (half - 1)) : 0;
      const sellImbalance = row.sellImbalance;
      const buyImbalance = row.buyImbalance;
      const top = Math.round(row.y - rowHeight / 2);
      const hPx = Math.max(1, Math.round(rowHeight));
      if (mode === 'stacked') {
        // One column: sells grow from the row's bottom half, buys from the top.
        const halfH = Math.max(1, Math.floor(hPx / 2));
        const stackedSell = row.sell > 0 ? Math.max(1, Math.min(1, row.sell / scaleMax) * (columnWidth - 1)) : 0;
        const stackedBuy = row.buy > 0 ? Math.max(1, Math.min(1, row.buy / scaleMax) * (columnWidth - 1)) : 0;
        if (row.sell > 0) {
          ctx.globalAlpha = sellImbalance ? 0.88 : 0.55;
          ctx.fillStyle = theme.down;
          ctx.fillRect(Math.round(left), top + halfH, Math.max(1, Math.round(stackedSell)), halfH);
        }
        if (row.buy > 0) {
          ctx.globalAlpha = buyImbalance ? 0.88 : 0.55;
          ctx.fillStyle = theme.up;
          ctx.fillRect(Math.round(left), top, Math.max(1, Math.round(stackedBuy)), halfH);
        }
      } else if (mode === 'delta') {
        const delta = row.buy - row.sell;
        const w = delta !== 0 ? Math.max(1, Math.round((Math.abs(delta) / scaleMax) * (columnWidth - 1))) : 0;
        if (w > 0) {
          ctx.globalAlpha = 0.72;
          ctx.fillStyle = delta >= 0 ? theme.up : theme.down;
          ctx.fillRect(Math.round(delta >= 0 ? left : right - w), top, w, hPx);
        }
      } else {
        // split-bar: bid and ask in their own halves.
        if (row.sell > 0) {
          ctx.globalAlpha = sellImbalance ? 0.88 : 0.55;
          ctx.fillStyle = theme.down;
          ctx.fillRect(
            Math.round(left + half - 1 - sellWidth), top,
            Math.max(1, Math.round(sellWidth)), hPx
          );
        }
        if (row.buy > 0) {
          ctx.globalAlpha = buyImbalance ? 0.88 : 0.55;
          ctx.fillStyle = theme.up;
          ctx.fillRect(
            Math.round(right - half + 1), top,
            Math.max(1, Math.round(buyWidth)), hPx
          );
        }
      }
      if (row.isPoc) {
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = theme.series[1] ?? theme.line;
        ctx.lineWidth = 1;
        ctx.strokeRect(crisp(left), crisp(row.y - rowHeight / 2), Math.max(2, Math.round(columnWidth)), Math.max(2, Math.round(rowHeight)));
      }
      if (fpOptions.diagonalImbalance && (row.diagonalBuy || row.diagonalSell)) {
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = row.diagonalBuy ? theme.up : theme.down;
        ctx.lineWidth = 1;
        const tickX = row.diagonalBuy ? right + 1.5 : left - 1.5;
        const dir = row.diagonalBuy ? 1 : -1;
        ctx.beginPath();
        ctx.moveTo(tickX, row.y - rowHeight / 2);
        ctx.lineTo(tickX + 3 * dir, row.y);
        ctx.lineTo(tickX, row.y + rowHeight / 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (wantText) {
        const fontSize = Math.max(6.5, Math.min(8, textPlan.fontPx || 7.5));
        if (mode === 'delta') {
          const delta = row.buy - row.sell;
          const sign = delta > 0 ? '+' : '';
          setFont(ctx, theme, fontSize, 600);
          drawText(ctx, sign + formatFootprintValue(delta), x + 2, row.y, theme.textDim, 'left');
        } else if (mode === 'stacked') {
          setFont(ctx, theme, fontSize, 600);
          drawText(ctx, formatFootprintValue(row.buy + row.sell), right, row.y, theme.textDim, 'right');
        } else if (textPlan.twoSided) {
          setFont(ctx, theme, fontSize, sellImbalance ? 700 : 500);
          drawText(ctx, formatFootprintValue(row.sell), x - 2, row.y, sellImbalance ? theme.text : theme.textDim, 'right');
          setFont(ctx, theme, fontSize, buyImbalance ? 700 : 500);
          drawText(ctx, formatFootprintValue(row.buy), x + 2, row.y, buyImbalance ? theme.text : theme.textDim, 'left');
        } else {
          setFont(ctx, theme, fontSize, 600);
          const dominantBuy = row.buy >= row.sell;
          drawText(ctx, formatFootprintValue(row.buy + row.sell), right - 1, row.y, dominantBuy ? theme.up : theme.down, 'right');
        }
      }
    }
    if (wantText && fpOptions.showDelta && rows.length > 0) {
      const bottomY = Math.min(pane.rect.y + pane.rect.height - 8, Math.max(...rows.map((r) => r.y)) + rowHeight + 5);
      const deltaSign = column.delta > 0 ? '+' : '';
      const deltaColor = column.delta > 0 ? theme.up : column.delta < 0 ? theme.down : theme.textDim;
      setFont(ctx, theme, 7.5, 600);
      drawText(ctx, `D ${deltaSign}${formatCompact(column.delta)}`, x, bottomY, deltaColor, 'center');
    }
  }
}

export function renderProfileSurface(c: LayerContext): void {
  const { ctx, input, pane, range, yFor, helpers } = c;
  const { bars, theme, surfaces } = input;
  const { drawText, setFont, crisp, formatPriceSmart } = helpers;
  const exact = surfaces?.profile as ProfileSurfaceData | null | undefined;
  if (exact && exact.levels.length > 1) {
    const maxTotal = Math.max(...exact.levels.map((level) => level.total));
    if (maxTotal <= 0) return;
    const width = Math.min(140, Math.max(60, pane.rect.width * 0.18));
    const right = pane.rect.x + pane.rect.width - 6;
    const x0 = right - width;
    const prices = exact.levels.map((l) => l.price);
    const span = Math.max(1e-9, Math.max(...prices) - Math.min(...prices));
    const rowHeight = Math.max(1, Math.min(8, span / Math.max(1, prices.length) / Math.max(1e-9, (pane.domain.max - pane.domain.min) / pane.rect.height)));
    const hvnSet = new Set(profileNodes(exact.levels).hvn.map((level) => level.price));
    const lvnSet = new Set(profileNodes(exact.levels).lvn.map((level) => level.price));
    ctx.save();
    for (const level of exact.levels) {
      const total = level.total / maxTotal;
      const barWidth = Math.max(1, total * width);
      const y = yFor(level.price);
      const isPoc = exact.poc != null && Math.abs(level.price - exact.poc) < 1e-9;
      const isHvn = hvnSet.has(level.price);
      const isLvn = lvnSet.has(level.price);
      ctx.fillStyle = isPoc ? (theme.series[1] ?? theme.line) : isHvn ? (theme.series[0] ?? theme.line) : theme.line;
      ctx.globalAlpha = isPoc ? 0.34 : isHvn ? 0.4 : isLvn ? 0.07 : 0.14;
      ctx.fillRect(x0 + width - barWidth, y - rowHeight / 2, barWidth, Math.max(1, rowHeight - 0.5));
      if (rowHeight >= 2.5) {
        if (isHvn && !isPoc) {
          ctx.globalAlpha = 0.85;
          ctx.fillStyle = theme.series[0] ?? theme.line;
          ctx.fillRect(x0 + width + 1, y - 1, 2, 2);
        } else if (isLvn) {
          ctx.globalAlpha = 0.6;
          ctx.fillStyle = theme.textDim;
          ctx.fillRect(x0 + width + 1, y - 0.5, 2, 1);
        }
      }
    }
    ctx.globalAlpha = 1;
    const line = (price: number, color: string, label: string, dashed: boolean) => {
      const y = crisp(yFor(price));
      ctx.save();
      ctx.setLineDash(dashed ? [4, 4] : []);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pane.rect.x, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.restore();
      setFont(ctx, theme, 9, 600);
      drawText(ctx, label, x0 + 2, y - 6, color, 'left');
    };
    if (exact.poc != null) line(exact.poc, theme.series[1] ?? theme.line, `POC ${formatPriceSmart(exact.poc)}`, false);
    if (exact.valueArea?.vah != null) line(exact.valueArea.vah, theme.textDim, 'VAH', true);
    if (exact.valueArea?.val != null) line(exact.valueArea.val, theme.textDim, 'VAL', true);
    for (const naked of exact.nakedPocs ?? []) {
      line(naked, theme.series[2] ?? theme.textDim, `nPOC ${formatPriceSmart(naked)}`, true);
    }
    setFont(ctx, theme, 9, 600);
    drawText(ctx, `VP · ${exact.derived ? 'derived' : 'trades'}`, x0, pane.rect.y + 22, theme.textDim, 'left');
    ctx.restore();
    return;
  }
  // Fallback: candle-volume approximation (labelled "candles").
  const profile = buildCandleVolumeProfile(bars as PriceBar[], range.first, range.last, {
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
  for (const level of profile.levels) {
    const total = level.total / maxTotal;
    const barWidth = Math.max(1, total * width);
    const y = yFor(level.price);
    const isPoc = level.price === profile.poc;
    ctx.fillStyle = isPoc ? (theme.series[1] ?? theme.line) : theme.line;
    ctx.globalAlpha = isPoc ? 0.34 : 0.14;
    ctx.fillRect(x0 + width - barWidth, y - rowHeight / 2, barWidth, Math.max(1, rowHeight - 0.5));
  }
  ctx.globalAlpha = 1;
  const line = (price: number, color: string, label: string, dashed: boolean) => {
    const y = crisp(yFor(price));
    ctx.save();
    ctx.setLineDash(dashed ? [4, 4] : []);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pane.rect.x, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.restore();
    setFont(ctx, theme, 9, 600);
    drawText(ctx, label, x0 + 2, y - 6, color, 'left');
  };
  if (profile.poc != null) line(profile.poc, theme.series[1] ?? theme.line, `POC ${formatPriceSmart(profile.poc)}`, false);
  if (profile.vah != null) line(profile.vah, theme.textDim, 'VAH', true);
  if (profile.val != null) line(profile.val, theme.textDim, 'VAL', true);
  setFont(ctx, theme, 9, 600);
  drawText(ctx, 'VP · candles', x0, pane.rect.y + 22, theme.textDim, 'left');
  ctx.restore();
}

export function renderMonitorSurface(c: LayerContext): void {
  const { ctx, input, pane, helpers } = c;
  const { theme, surfaces } = input;
  const { drawText, setFont, crisp, formatCompact, formatPriceSmart } = helpers;
  const profile = surfaces?.profile as ProfileSurfaceData | null | undefined;
  const tpo = surfaces?.tpo as TpoSurfaceData | null | undefined;
  const grid = surfaces?.depthMap as DepthGrid | null | undefined;
  const bubbles = (surfaces?.bubbles ?? []) as BubbleTrade[];
  const liquidations = (surfaces?.liquidations ?? []) as LiquidationMark[];
  const rows: Array<[string, string]> = [];
  if (profile?.poc != null) rows.push(['Profile POC', formatPriceSmart(profile.poc)]);
  if (profile?.valueArea) rows.push(['Value area', `${formatPriceSmart(profile.valueArea.val)} - ${formatPriceSmart(profile.valueArea.vah)}`]);
  if (profile) {
    let buy = 0, sell = 0;
    for (const level of profile.levels) { buy += level.buy; sell += level.sell; }
    rows.push(['Profile flow', `${formatCompact(buy)} buy / ${formatCompact(sell)} sell`]);
  }
  if (tpo?.poc != null) rows.push(['TPO POC', `${formatPriceSmart(tpo.poc)}${tpo.periods ? ` (${tpo.periods} periods)` : ''}`]);
  if (grid) rows.push(['Depth grid', `${grid.rows}x${grid.columns} @ ${grid.res === 1000 ? '1s' : grid.res === 10_000 ? '10s' : '60s'}`]);
  if (bubbles.length) rows.push(['Big prints', String(bubbles.length)]);
  if (liquidations.length) rows.push(['Liquidations', String(liquidations.length)]);
  if (rows.length === 0) {
    setFont(ctx, theme, 10);
    drawText(ctx, 'Monitor - no orderflow data loaded (profile / TPO / depth / prints)', pane.rect.x + 6, pane.rect.y + 16, theme.textDim, 'left');
    return;
  }
  ctx.save();
  const left = pane.rect.x + 8;
  const top = pane.rect.y + 16;
  const rowH = Math.max(11, Math.min(18, (pane.rect.height - 22) / Math.max(rows.length + 1, 1)));
  const labelW = Math.min(110, pane.rect.width * 0.28);
  rows.forEach(([label, value], i) => {
    const y = top + i * rowH;
    setFont(ctx, theme, 9, 500);
    drawText(ctx, label, left, y, theme.textDim, 'left');
    setFont(ctx, theme, 9, 600);
    drawText(ctx, value, left + labelW, y, theme.text, 'left');
  });
  // Buy/sell imbalance gauge from the profile levels.
  if (profile && profile.levels.length > 0) {
    let buy = 0, sell = 0;
    for (const level of profile.levels) { buy += level.buy; sell += level.sell; }
    const total = buy + sell;
    const y = top + rows.length * rowH;
    const w = Math.min(220, pane.rect.width - 16);
    ctx.fillStyle = theme.up;
    ctx.globalAlpha = 0.65;
    ctx.fillRect(left, y - 3, Math.max(0, (buy / (total || 1)) * w), 6);
    ctx.fillStyle = theme.down;
    ctx.fillRect(left + (buy / (total || 1)) * w, y - 3, Math.max(0, (sell / (total || 1)) * w), 6);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = theme.line;
    ctx.strokeRect(crisp(left), crisp(y - 3), w, 6);
  }
  setFont(ctx, theme, 9, 600);
  drawText(ctx, 'MONITOR', pane.rect.x + 6, pane.rect.y + 6, theme.textDim, 'left');
  ctx.restore();
}

export function renderOrderbook3DSurface(c: LayerContext): void {
  const { ctx, input, pane, helpers } = c;
  const { theme, surfaces } = input;
  const { drawText, setFont } = helpers;
  const grid = surfaces?.depthMap as DepthGrid | null | undefined;
  if (!grid || !grid.rows || !grid.columns || !grid.shares?.length) {
    const reason = surfaces?.depthReason || '3D order book needs stored depth history for this symbol';
    setFont(ctx, theme, 10);
    drawText(ctx, reason, pane.rect.x + 6, pane.rect.y + 16, theme.textDim, 'left');
    return;
  }
  const maxRows = Math.min(grid.rows, 28);
  const maxCols = Math.min(grid.columns, 60);
  const rowStep = Math.max(1, Math.floor(grid.rows / maxRows));
  const colStep = Math.max(1, Math.floor(grid.columns / maxCols));
  const rows = Math.ceil(grid.rows / rowStep);
  const cols = Math.ceil(grid.columns / colStep);
  let maxValue = 1;
  for (let r = 0; r < grid.rows; r += rowStep) {
    for (let col = 0; col < grid.columns; col += colStep) {
      const v = grid.shares[r]?.[col];
      if (v != null && v > maxValue) maxValue = v;
    }
  }
  const baseX = pane.rect.x + 10;
  const baseY = pane.rect.y + pane.rect.height - 16;
  const cellW = Math.max(1, (pane.rect.width * 0.62) / cols);
  const depthX = (pane.rect.width * 0.2) / Math.max(1, rows);
  const depthY = Math.max(1, (pane.rect.height * 0.16) / Math.max(1, rows));
  const colH = Math.max(8, pane.rect.height * 0.52);
  ctx.save();
  ctx.beginPath();
  ctx.rect(pane.rect.x, pane.rect.y, pane.rect.width, pane.rect.height);
  ctx.clip();
  // Painter's order: far rows first, then nearer rows over them.
  for (let r = rows - 1; r >= 0; r -= 1) {
    const gridRow = Math.min(grid.rows - 1, r * rowStep);
    for (let col = 0; col < cols; col += 1) {
      const gridCol = Math.min(grid.columns - 1, col * colStep);
      const value = grid.shares[gridRow]?.[gridCol];
      if (value == null || value <= 0) continue;
      const height = Math.max(1, Math.sqrt(Math.min(1, value / maxValue)) * colH);
      const x = baseX + col * cellW + r * depthX;
      const y = baseY - r * depthY;
      const [red, green, blue] = depthHeatmapColour(value, grid.reference, theme.dark);
      ctx.fillStyle = `rgb(${red},${green},${blue})`;
      ctx.fillRect(x, y - height, Math.max(1, cellW * 0.85), height);
      // Lighter top face gives the column a 3-D read.
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = theme.text;
      ctx.fillRect(x, y - height - 1.5, Math.max(1, cellW * 0.85), 2);
      ctx.globalAlpha = 1;
    }
  }
  // Tape-speed strip under the front edge, derived from print notional.
  const bubbles = (surfaces?.bubbles ?? []) as BubbleTrade[];
  if (bubbles.length > 0 && grid.columns > 1) {
    const span = grid.columns * grid.res;
    const perCol: number[] = new Array(cols).fill(0);
    for (const trade of bubbles) {
      const col = Math.floor(((trade.ts - grid.from) / Math.max(1, span)) * grid.columns);
      if (col < 0 || col >= grid.columns) continue;
      perCol[Math.min(cols - 1, Math.floor(col / colStep))] += Math.abs(trade.price * trade.qty);
    }
    const maxNotional = Math.max(1, ...perCol);
    for (let col = 0; col < cols; col += 1) {
      const speed = perCol[col] / maxNotional;
      if (speed <= 0) continue;
      const x = baseX + col * cellW;
      ctx.fillStyle = theme.series[2] ?? theme.line;
      ctx.globalAlpha = 0.55;
      ctx.fillRect(x, baseY + 2, Math.max(1, cellW * 0.85), Math.max(1, speed * 10));
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
  setFont(ctx, theme, 10, 600);
  const resLabel = grid.res === 1000 ? '1s' : grid.res === 10_000 ? '10s' : '60s';
  drawText(ctx, `Order book 3D - ${resLabel} - ${grid.rows}x${grid.columns}`, pane.rect.x + 6, pane.rect.y + 14, theme.textDim, 'left');
}

export function renderTpoSurface(c: LayerContext): void {
  const { ctx, input, pane, yFor, helpers } = c;
  const { theme, surfaces } = input;
  const { drawText, setFont, crisp, formatPriceSmart } = helpers;
  const tpo = surfaces?.tpo as TpoSurfaceData | null | undefined;
  if (!tpo || tpo.levels.length === 0) {
    const reason = surfaces?.tpoReason || surfaces?.reason || 'TPO needs stored trade prints for this symbol';
    setFont(ctx, theme, 10);
    drawText(ctx, reason, pane.rect.x + 6, pane.rect.y + 14, theme.textDim);
    return;
  }
  const levels = tpo.levels;
  const maxCount = Math.max(1, ...levels.map((level) => level.count));
  const right = pane.rect.x + pane.rect.width - 6;
  const width = Math.min(220, Math.max(90, pane.rect.width * 0.28));
  const x0 = right - width;
  const rowHeight = Math.max(1, Math.min(10, pane.rect.height / Math.max(1, levels.length)));
  // Initial balance band (first period's range).
  if (tpo.initialBalance) {
    const ibTop = yFor(Math.max(tpo.initialBalance.low, tpo.initialBalance.high));
    const ibBottom = yFor(Math.min(tpo.initialBalance.low, tpo.initialBalance.high));
    const yTop = Math.min(ibTop, ibBottom);
    const yBottom = Math.max(ibTop, ibBottom);
    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = theme.series[0] ?? theme.line;
    ctx.fillRect(x0, yTop, width, Math.max(1, yBottom - yTop));
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 0.7;
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = theme.textDim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, crisp(yTop));
    ctx.lineTo(right, crisp(yTop));
    ctx.moveTo(x0, crisp(yBottom));
    ctx.lineTo(right, crisp(yBottom));
    ctx.stroke();
    ctx.restore();
  }
  const singleSet = new Set(tpo.singlePrints ?? []);
  for (const level of levels) {
    const y = yFor(level.price);
    const barWidth = Math.max(1, (level.count / maxCount) * width);
    const isPoc = tpo.poc != null && Math.abs(level.price - tpo.poc) < 1e-9;
    const isSingle = singleSet.has(level.price);
    ctx.fillStyle = isSingle ? (theme.series[1] ?? theme.line) : isPoc ? (theme.series[1] ?? theme.line) : theme.line;
    ctx.globalAlpha = isPoc ? 0.55 : isSingle ? 0.32 : 0.22;
    ctx.fillRect(x0 + width - barWidth, y - rowHeight / 2, barWidth, Math.max(1, rowHeight - 0.5));
    if (rowHeight >= 8) {
      ctx.globalAlpha = 1;
      setFont(ctx, theme, 8, 500);
      drawText(ctx, String(level.count), x0 + width - barWidth - 3, y, theme.textDim, 'right');
      if (level.letters) {
        setFont(ctx, theme, 7, 600);
        drawText(ctx, level.letters, x0 + 2, y, isSingle ? theme.series[1] ?? theme.line : theme.textDim, 'left');
      }
    }
  }
  ctx.globalAlpha = 1;
  if (tpo.poc != null) {
    const y = crisp(yFor(tpo.poc));
    ctx.strokeStyle = theme.series[1] ?? theme.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pane.rect.x, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  setFont(ctx, theme, 10, 600);
  const sub = tpo.periods ? ` · ${tpo.periods} periods` : '';
  drawText(ctx, `TPO${sub} · POC ${tpo.poc != null ? formatPriceSmart(tpo.poc) : '-'}${tpo.valueHigh != null && tpo.valueLow != null ? ` · VA ${formatPriceSmart(Math.min(tpo.valueHigh, tpo.valueLow))}-${formatPriceSmart(Math.max(tpo.valueHigh, tpo.valueLow))}` : ''}`, pane.rect.x + 6, pane.rect.y + 14, theme.textDim);
}

function heatColour(shade: number, dark: boolean): [number, number, number] {
  const stops = dark
    ? [[0, 8, 20, 44], [0.3, 22, 78, 140], [0.5, 52, 128, 196], [0.68, 130, 186, 232], [0.82, 236, 244, 252], [0.92, 255, 226, 96], [1, 255, 158, 44]]
    : [[0, 234, 241, 250], [0.35, 142, 182, 229], [0.55, 72, 127, 201], [0.75, 26, 72, 152], [0.88, 12, 32, 88], [0.95, 255, 172, 44], [1, 238, 112, 22]];
  const t = Math.min(255, Math.max(0, shade)) / 255;
  let i = 0;
  while (i < stops.length - 2 && t > stops[i + 1][0]) i += 1;
  const [t0, r0, g0, b0] = stops[i];
  const [t1, r1, g1, b1] = stops[i + 1];
  const f = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
  return [Math.round(r0 + (r1 - r0) * f), Math.round(g0 + (g1 - g0) * f), Math.round(b0 + (b1 - b0) * f)];
}

export function depthHeatmapColour(shares: number, reference: number, dark: boolean): [number, number, number] {
  if (!(shares > 0)) return heatColour(0, dark);
  const shade = 1 + Math.round(Math.sqrt(Math.min(1, shares / Math.max(1, reference))) * 254);
  return heatColour(shade, dark);
}

export function renderDepthHeatmapSurface(c: LayerContext): void {
  const { ctx, input, pane, xFor, yFor, helpers } = c;
  const { theme, bars, surfaces } = input;
  const { drawText, setFont } = helpers;
  const grid = surfaces?.depthMap as DepthGrid | null | undefined;
  if (!grid || !grid.rows || grid.rows <= 0 || !grid.shares?.length) {
    const reason = surfaces?.depthReason || 'Depth heatmap needs stored depth history for this symbol';
    setFont(ctx, theme, 10);
    drawText(ctx, reason, pane.rect.x + 6, pane.rect.y + 14, theme.textDim);
    return;
  }
  const rowStep = grid.stepsPerRow * grid.priceScale;
  const colWidth = grid.columns > 1 ? Math.max(1, (xFor(Math.max(0, bars.length - 1)) - xFor(0)) / Math.max(1, bars.length - 1) * ((grid.res / 60_000))) : 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(pane.rect.x, pane.rect.y, pane.rect.width, pane.rect.height);
  ctx.clip();
  for (let r = 0; r < grid.rows; r += 1) {
    const price = grid.lo + (r + 0.5) * rowStep;
    const y = yFor(price);
    if (y < pane.rect.y - 2 || y > pane.rect.y + pane.rect.height + 2) continue;
    const rowHeight = Math.max(1, Math.abs(yFor(price) - yFor(price + rowStep)));
    for (let col = 0; col < grid.columns; col += 1) {
      const value = grid.shares[r]?.[col];
      if (value == null) {
        if (col % 2 === 0) {
          ctx.fillStyle = 'rgba(112,118,130,0.22)';
          const time = grid.from + col * grid.res;
          const x = timeToX(bars, time, xFor);
          ctx.fillRect(x, y - rowHeight / 2, Math.max(1, colWidth), Math.max(1, rowHeight));
        }
        continue;
      }
      if (value <= 0) continue;
      const [red, green, blue] = depthHeatmapColour(value, grid.reference, theme.dark);
      ctx.fillStyle = `rgb(${red},${green},${blue})`;
      const time = grid.from + col * grid.res;
      const x = timeToX(bars, time, xFor);
      ctx.fillRect(x, y - rowHeight / 2, Math.max(1, colWidth), Math.max(1, rowHeight));
    }
  }
  ctx.restore();
  setFont(ctx, theme, 10, 600);
  const resLabel = grid.res === 1000 ? '1s' : grid.res === 10_000 ? '10s' : '60s';
  drawText(ctx, `Depth · ${resLabel} · ${grid.rows}x${grid.columns}`, pane.rect.x + 6, pane.rect.y + 14, theme.textDim);
}

export function renderBubblesSurface(c: LayerContext): void {
  const { ctx, input, pane, range, xFor, yFor, helpers } = c;
  const { bars, theme, surfaces } = input;
  const trades = (surfaces?.bubbles ?? []) as BubbleTrade[];
  if (!trades.length) return;
  const { drawText, setFont } = helpers;
  const maxQty = trades.reduce((max, t) => Math.max(max, t.price * t.qty), 1);
  const sorted = trades.slice().sort((a, b) => a.ts - b.ts);
  let drawn = 0;
  ctx.save();
  for (const trade of sorted) {
    const frac = timeAtXFraction(bars, trade.ts);
    if (frac < range.first - 1 || frac > range.last + 1) continue;
    const x = xFor(frac);
    const y = yFor(trade.price);
    if (y < pane.rect.y || y > pane.rect.y + pane.rect.height) continue;
    const scale = Math.sqrt(Math.min(1, (trade.price * trade.qty) / maxQty));
    const radius = 2 + scale * 9;
    const color = trade.side === 'buy' ? theme.up : theme.down;
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
    drawn += 1;
    if (drawn >= 300) break;
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  setFont(ctx, theme, 9, 600);
  drawText(ctx, `Bubbles · ${drawn} prints`, pane.rect.x + 6, pane.rect.y + pane.rect.height - 10, theme.textDim);
}

export function renderLiquidationsSurface(c: LayerContext): void {
  const { ctx, input, pane, range, xFor, yFor, helpers } = c;
  const { bars, theme, surfaces } = input;
  const rows = (surfaces?.liquidations ?? []) as LiquidationMark[];
  if (!rows.length) return;
  const { drawText, setFont } = helpers;
  const maxQty = rows.reduce((max, row) => Math.max(max, row.qty), 1);
  ctx.save();
  for (const row of rows) {
    const frac = timeAtXFraction(bars, row.ts);
    if (frac < range.first - 1 || frac > range.last + 1) continue;
    const x = xFor(frac);
    const y = yFor(row.price);
    if (y < pane.rect.y || y > pane.rect.y + pane.rect.height) continue;
    const radius = 2 + Math.sqrt(Math.min(1, row.qty / maxQty)) * 6;
    const color = row.side === 'long' ? theme.down : theme.up;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    if (row.side === 'long') {
      ctx.moveTo(x, y + radius);
      ctx.lineTo(x - radius, y - radius);
      ctx.lineTo(x + radius, y - radius);
    } else {
      ctx.moveTo(x, y - radius);
      ctx.lineTo(x - radius, y + radius);
      ctx.lineTo(x + radius, y + radius);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  setFont(ctx, theme, 9, 600);
  drawText(ctx, `Liquidations · ${rows.length}`, pane.rect.x + 6, pane.rect.y + pane.rect.height - 10, theme.textDim);
}

export function renderToolPaneSurface(c: LayerContext): void {
  const { ctx, input, pane, range, xFor, yFor } = c;
  const output = pane.rect.toolId ? input.toolPanes?.get(pane.rect.toolId) : undefined;
  if (!output) {
    const { drawText, setFont } = c.helpers;
    setFont(ctx, input.theme, 10);
    drawText(ctx, 'Tool output unavailable', pane.rect.x + 6, pane.rect.y + 10, input.theme.textDim);
    return;
  }
  drawToolOutput(ctx, input, pane, output, range.first, range.last, xFor, (value) => yFor(value));
}
