// Canvas painter for Chart Tool display lists. Pure: receives the existing
// frame's x/y transforms and draws the closed display-list vocabulary with
// density rules (text/rows hidden when too small, sub-pixel bars clamped).

import type { PriceBar } from '@/lib/chart/types';
import type { ToolRenderOutput } from '@/lib/chart/tools/types';
import type { CanvasTheme } from './theme';

export interface ToolPaneGeometry {
  rect: { x: number; y: number; width: number; height: number };
  domain: { min: number; max: number };
}

function barTimeMs(bar: PriceBar, index: number): number {
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (!bar.date) return index;
  const parsed = Date.parse(bar.date.includes('T') ? bar.date : `${bar.date}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : index;
}

function timeToBarIndex(bars: PriceBar[], timeMs: number): number {
  if (!bars.length || !Number.isFinite(timeMs)) return -1;
  let lo = 0;
  let hi = bars.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (barTimeMs(bars[mid], mid) <= timeMs) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  if (idx < 0) return 0;
  return idx;
}

function colorOf(value: string | undefined, fallback: string): string {
  return value && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : fallback;
}

function numberAt(values: Array<number | null>, index: number): number | null {
  const v = values[index];
  return v == null || !Number.isFinite(v) ? null : v;
}

export function drawToolOutput(
  ctx: CanvasRenderingContext2D,
  input: {
    bars: PriceBar[];
    spacing: number;
    theme: CanvasTheme;
    width: number;
    compact?: boolean;
  },
  pane: ToolPaneGeometry,
  output: ToolRenderOutput,
  first: number,
  last: number,
  xFor: (index: number) => number,
  yFor: (value: number) => number
): void {
  const { rect } = pane;
  const { bars, spacing, theme } = input;
  const commands = output.display ?? [];
  if (commands.length === 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.width, rect.height);
  ctx.clip();

  const clampY = (y: number) => Math.max(rect.y + 1, Math.min(rect.y + rect.height - 1, y));
  let seriesColorIndex = 0;

  for (const cmd of commands) {
    if (cmd.t === 'unavailable') {
      ctx.font = `11px ${theme.font.replace(/^\d+px /, '')}`;
      ctx.fillStyle = theme.textDim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const text = cmd.message.length > 120 ? `${cmd.message.slice(0, 117)}...` : cmd.message;
      ctx.fillText(text, rect.x + rect.width / 2, rect.y + rect.height / 2, Math.max(40, rect.width - 20));
      continue;
    }
    if (cmd.t === 'line') {
      const values = Array.isArray(cmd.values) ? cmd.values : [];
      if (!values.length) continue;
      const color = colorOf(cmd.color, theme.series[seriesColorIndex++ % theme.series.length] ?? theme.line);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, Math.min(4, cmd.width ?? 1.5));
      ctx.setLineDash(cmd.dashed ? [4, 4] : []);
      ctx.beginPath();
      let started = false;
      const start = Math.max(0, first);
      const end = Math.min(values.length - 1, last);
      for (let i = start; i <= end; i += 1) {
        const v = numberAt(values, i);
        if (v == null) { started = false; continue; }
        const x = xFor(i);
        const y = clampY(yFor(v));
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (cmd.t === 'histogram' || cmd.t === 'bars') {
      const values = Array.isArray(cmd.values) ? cmd.values : [];
      if (!values.length) continue;
      const baseY = clampY(yFor(0));
      const width = Math.max(1, Math.min(Math.max(2, spacing * 0.62), 18));
      const start = Math.max(0, first);
      const end = Math.min(values.length - 1, last);
      for (let i = start; i <= end; i += 1) {
        const raw = numberAt(values, i);
        if (raw == null) continue;
        const value = cmd.t === 'bars' && cmd.negative ? -Math.abs(raw) : raw;
        const isZero = value === 0;
        const color = cmd.t === 'histogram'
          ? (value >= 0 ? colorOf(cmd.upColor, theme.up) : colorOf(cmd.downColor, theme.down))
          : colorOf(cmd.color, value >= 0 ? theme.up : theme.down);
        if (isZero) continue;
        const x = xFor(i);
        const y = clampY(yFor(value));
        const top = Math.min(baseY, y);
        const height = Math.max(1, Math.abs(baseY - y));
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(x - width / 2), Math.round(top), Math.max(1, Math.round(width)), Math.round(height));
      }
      ctx.globalAlpha = 1;
    } else if (cmd.t === 'markers') {
      const points = cmd.points ?? [];
      if (!points.length) continue;
      let maxSize = 1;
      for (const p of points) maxSize = Math.max(maxSize, p.size ?? 1);
      for (const point of points) {
        const index = timeToBarIndex(bars, point.time);
        if (index < 0) continue;
        if (index < first || index > last) continue;
        const x = xFor(index);
        const y = clampY(yFor(point.price));
        const scale = Math.min(1, Math.max(0.08, Math.sqrt((point.size ?? 1) / maxSize)));
        const radius = 2 + scale * 7;
        const color = point.side === 'up' ? theme.up : point.side === 'down' ? theme.down : theme.neutral;
        ctx.globalAlpha = 0.58;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    } else if (cmd.t === 'rule') {
      const color = colorOf(cmd.color, theme.textDim);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash(cmd.dashed === false ? [] : [4, 4]);
      ctx.beginPath();
      if (typeof cmd.price === 'number' && Number.isFinite(cmd.price)) {
        const y = clampY(yFor(cmd.price));
        ctx.moveTo(rect.x, y);
        ctx.lineTo(rect.x + rect.width, y);
      } else if (typeof cmd.time === 'number' && Number.isFinite(cmd.time)) {
        const index = timeToBarIndex(bars, cmd.time);
        const x = xFor(index);
        ctx.moveTo(x, rect.y);
        ctx.lineTo(x, rect.y + rect.height);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      if (cmd.label) {
        ctx.font = `9px ${theme.font.replace(/^\d+px /, '')}`;
        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        const y = typeof cmd.price === 'number' ? clampY(yFor(cmd.price)) : rect.y + 12;
        ctx.fillText(cmd.label, rect.x + 4, y - 2);
      }
    } else if (cmd.t === 'zone') {
      const i1 = timeToBarIndex(bars, cmd.time1);
      const i2 = timeToBarIndex(bars, cmd.time2);
      const x1 = Math.min(xFor(i1), xFor(i2));
      const x2 = Math.max(xFor(i1), xFor(i2));
      const y1 = yFor(cmd.price1);
      const y2 = yFor(cmd.price2);
      ctx.fillStyle = cmd.fill ?? 'rgba(96,165,250,0.12)';
      ctx.fillRect(x1, Math.min(y1, y2), Math.max(1, x2 - x1), Math.max(1, Math.abs(y2 - y1)));
      if (cmd.stroke) {
        ctx.strokeStyle = cmd.stroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(x1, Math.min(y1, y2), Math.max(1, x2 - x1), Math.max(1, Math.abs(y2 - y1)));
      }
    } else if (cmd.t === 'text') {
      const x = typeof cmd.x === 'number' ? rect.x + cmd.x
        : typeof cmd.time === 'number' ? xFor(timeToBarIndex(bars, cmd.time)) : rect.x + 6;
      const y = typeof cmd.y === 'number' ? rect.y + cmd.y
        : typeof cmd.price === 'number' ? clampY(yFor(cmd.price)) : rect.y + 14;
      ctx.font = `${cmd.size ? `${cmd.size}px` : `10px`} ${theme.font.replace(/^\d+px /, '')}`;
      ctx.fillStyle = colorOf(cmd.color, theme.text);
      ctx.textAlign = cmd.align === 'center' ? 'center' : cmd.align === 'right' ? 'right' : 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(cmd.text, x, y);
    } else if (cmd.t === 'table') {
      if (rect.height < 48 || rect.width < 120) continue;
      const rowHeight = 13;
      const maxRows = Math.max(1, Math.floor((rect.height - 26) / rowHeight));
      const rows = cmd.rows.slice(0, maxRows);
      const width = Math.min(rect.width - 12, 260);
      const left = rect.x + rect.width - width - 6;
      const top = rect.y + 6;
      const height = 18 + (rows.length + 1) * rowHeight + 4;
      ctx.fillStyle = theme.dark ? 'rgba(9,9,11,0.72)' : 'rgba(255,255,255,0.85)';
      ctx.fillRect(left, top, width, height);
      ctx.strokeStyle = theme.gridMajor;
      ctx.strokeRect(left + 0.5, top + 0.5, width - 1, height - 1);
      ctx.font = `9px ${theme.font.replace(/^\d+px /, '')}`;
      ctx.fillStyle = theme.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let y = top + 12;
      if (cmd.title) { ctx.fillText(cmd.title, left + 5, y); y += rowHeight; }
      ctx.fillStyle = theme.textDim;
      ctx.fillText(cmd.columns.join('  '), left + 5, y);
      y += rowHeight;
      ctx.fillStyle = theme.text;
      for (const row of rows) {
        ctx.fillText(row.map((cell) => String(cell)).join('  '), left + 5, y);
        y += rowHeight;
      }
    } else if (cmd.t === 'legend' || cmd.t === 'readout') {
      const items = cmd.t === 'legend' ? cmd.items : [];
      if (!items.length) continue;
      ctx.font = `9px ${theme.font.replace(/^\d+px /, '')}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let x = rect.x + 6;
      const y = rect.y + 11;
      for (const item of items) {
        ctx.fillStyle = colorOf(item.color, theme.textDim);
        const text = item.value ? `${item.label} ${item.value}` : item.label;
        ctx.fillText(text, x, y);
        x += ctx.measureText(text).width + 12;
      }
    }
  }
  // Pane title and tool readout on top (never overlaps the canvas chrome).
  if (pane.rect.height > 30) {
    ctx.font = `10px ${theme.font.replace(/^\d+px /, '')}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = theme.textDim;
    const readout = output.readout.length ? `  ${output.readout.map((r) => `${r.label} ${r.value}`).join('  ')}` : '';
    const title = `${output.title}${readout}`;
    ctx.fillText(title.length > 110 ? `${title.slice(0, 107)}...` : title, rect.x + 6, rect.y + 4);
  }
  ctx.restore();
}
