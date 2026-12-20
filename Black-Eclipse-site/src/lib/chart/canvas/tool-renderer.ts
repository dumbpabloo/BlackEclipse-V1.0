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
    } else if (cmd.t === 'regime') {
      const states = cmd.states ?? [];
      if (!states.length) continue;
      const start = Math.max(0, first);
      const end = Math.min(states.length - 1, last);
      const alpha = Math.max(0.02, Math.min(0.45, cmd.opacity ?? 0.1));
      const halfStep = Math.max(1, spacing / 2);
      ctx.save();
      ctx.globalAlpha = alpha;
      let runStart = start;
      let runState = states[start];
      const flushSpan = (sIdx: number, eIdx: number, state: string | number | null) => {
        if (state == null) return;
        const hex = cmd.palette?.[String(state)];
        if (!hex) return;
        const x1 = xFor(sIdx) - halfStep;
        const x2 = xFor(eIdx) + halfStep;
        ctx.fillStyle = colorOf(hex, theme.neutral);
        ctx.fillRect(x1, rect.y, Math.max(1, x2 - x1), rect.height);
      };
      for (let i = start + 1; i <= end; i += 1) {
        if (states[i] !== runState) {
          flushSpan(runStart, i - 1, runState);
          runStart = i;
          runState = states[i];
        }
      }
      flushSpan(runStart, end, runState);
      ctx.restore();
    } else if (cmd.t === 'band') {
      const upper = cmd.upper ?? [];
      const lower = cmd.lower ?? [];
      const end = Math.min(Math.max(upper.length, lower.length) - 1, last);
      const start = Math.max(0, first);
      if (end < start) continue;
      let segStart = -1;
      const fillSegment = (s: number, e: number) => {
        if (e < s) return;
        ctx.save();
        ctx.beginPath();
        for (let i = s; i <= e; i += 1) {
          const u = numberAt(upper, i)!;
          const x = xFor(i);
          const y = clampY(yFor(u));
          if (i === s) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        for (let i = e; i >= s; i -= 1) {
          const l = numberAt(lower, i)!;
          ctx.lineTo(xFor(i), clampY(yFor(l)));
        }
        ctx.closePath();
        ctx.fillStyle = cmd.fill ?? 'rgba(96,165,250,0.14)';
        ctx.fill();
        if (cmd.upperColor) {
          ctx.beginPath();
          for (let i = s; i <= e; i += 1) {
            const x = xFor(i);
            const y = clampY(yFor(numberAt(upper, i)!));
            if (i === s) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = colorOf(cmd.upperColor, theme.line);
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        if (cmd.lowerColor) {
          ctx.beginPath();
          for (let i = s; i <= e; i += 1) {
            const x = xFor(i);
            const y = clampY(yFor(numberAt(lower, i)!));
            if (i === s) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = colorOf(cmd.lowerColor, theme.line);
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.restore();
      };
      for (let i = start; i <= end; i += 1) {
        const ok = numberAt(upper, i) != null && numberAt(lower, i) != null;
        if (ok && segStart < 0) segStart = i;
        else if (!ok && segStart >= 0) { fillSegment(segStart, i - 1); segStart = -1; }
      }
      if (segStart >= 0) fillSegment(segStart, end);
    } else if (cmd.t === 'markers') {
      const points = cmd.points ?? [];
      if (!points.length) continue;
      let maxSize = 1;
      for (const p of points) maxSize = Math.max(maxSize, p.size ?? 1);
      const fontFamily = theme.font.replace(/^\d+px /, '');
      for (const point of points) {
        const index = timeToBarIndex(bars, point.time);
        if (index < 0 || index < first || index > last) continue;
        const x = xFor(index);
        const bar = bars[index];
        let baseY = yFor(point.price);
        if (point.position === 'aboveBar' && bar?.high != null) baseY = Math.min(baseY, yFor(bar.high)) - 10;
        else if (point.position === 'belowBar' && bar?.low != null) baseY = Math.max(baseY, yFor(bar.low)) + 10;
        const y = clampY(baseY);
        const scale = Math.min(1, Math.max(0.08, Math.sqrt((point.size ?? 1) / maxSize)));
        const radius = point.shape && point.shape !== 'circle' ? 5 : 2 + scale * 7;
        const color = colorOf(
          point.color,
          point.side === 'up' ? theme.up : point.side === 'down' ? theme.down : theme.neutral,
        );
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = point.shape && point.shape !== 'circle' ? 0.92 : 0.62;
        ctx.beginPath();
        if (point.shape === 'arrowUp' || point.shape === 'triangleUp') {
          ctx.moveTo(x, y - radius);
          ctx.lineTo(x - radius * 0.85, y + radius * 0.75);
          ctx.lineTo(x + radius * 0.85, y + radius * 0.75);
          ctx.closePath();
          ctx.fill();
        } else if (point.shape === 'arrowDown' || point.shape === 'triangleDown') {
          ctx.moveTo(x, y + radius);
          ctx.lineTo(x - radius * 0.85, y - radius * 0.75);
          ctx.lineTo(x + radius * 0.85, y - radius * 0.75);
          ctx.closePath();
          ctx.fill();
        } else if (point.shape === 'diamond') {
          ctx.moveTo(x, y - radius);
          ctx.lineTo(x + radius, y);
          ctx.lineTo(x, y + radius);
          ctx.lineTo(x - radius, y);
          ctx.closePath();
          ctx.fill();
        } else if (point.shape === 'flag') {
          ctx.moveTo(x, y + radius);
          ctx.lineTo(x, y - radius);
          ctx.stroke();
          ctx.fillRect(x, y - radius, radius * 1.4, radius * 0.9);
        } else {
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.85;
          ctx.stroke();
        }
        if (point.label && spacing >= 4) {
          ctx.globalAlpha = 0.95;
          ctx.font = `600 9px ${fontFamily}`;
          const tw = ctx.measureText(point.label).width;
          const px = Math.max(rect.x + 2, Math.min(rect.x + rect.width - tw - 6, x - tw / 2 - 3));
          const py = point.position === 'belowBar' ? y + radius + 3 : y - radius - 13;
          ctx.fillStyle = theme.dark ? 'rgba(9,9,11,0.82)' : 'rgba(255,255,255,0.9)';
          ctx.fillRect(px, py, tw + 6, 11);
          ctx.strokeStyle = color;
          ctx.lineWidth = 0.75;
          ctx.strokeRect(px + 0.5, py + 0.5, tw + 5, 10);
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(point.label, px + 3, py + 5.5);
        }
      }
      ctx.globalAlpha = 1;
    } else if (cmd.t === 'heatmap' && Array.isArray(cmd.data) && cmd.data.length > 0) {
      const rows = cmd.data.length;
      const cols = cmd.data[0]?.length ?? 0;
      if (cols > 0) {
        let minV = Infinity;
        let maxV = -Infinity;
        for (const r of cmd.data) for (const v of r) { if (Number.isFinite(v)) { if (v < minV) minV = v; if (v > maxV) maxV = v; } }
        const span = Math.max(1e-9, maxV - minV);
        const cw = rect.width / cols;
        const ch = rect.height / rows;
        for (let r = 0; r < rows; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const v = cmd.data[r]?.[c];
            if (!Number.isFinite(v)) continue;
            const norm = Math.max(0, Math.min(1, (v - minV) / span));
            ctx.fillStyle = `rgba(96,165,250,${(0.08 + norm * 0.75).toFixed(3)})`;
            ctx.fillRect(rect.x + c * cw, rect.y + r * ch, Math.ceil(cw), Math.ceil(ch));
          }
        }
      }
    } else if (cmd.t === 'gauge') {
      const minV = cmd.min ?? 0;
      const maxV = cmd.max ?? 100;
      const ratio = Math.max(0, Math.min(1, (cmd.value - minV) / Math.max(1e-9, maxV - minV)));
      const r = Math.min(28, Math.max(14, Math.min(rect.width, rect.height) * 0.34));
      const cx = rect.x + rect.width - r - 18;
      const cy = rect.y + r + 18;
      ctx.save();
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.strokeStyle = theme.gridMajor;
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = ratio > 0.75 ? theme.down : ratio > 0.45 ? '#eab308' : theme.up;
      ctx.beginPath();
      ctx.arc(cx, cy, r, Math.PI, Math.PI + ratio * Math.PI);
      ctx.stroke();
      ctx.fillStyle = theme.text;
      ctx.font = `600 10px ${theme.font.replace(/^\d+px /, '')}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${cmd.value.toFixed(1)}${cmd.format ?? ''}`, cx, cy + 2);
      if (cmd.label) {
        ctx.fillStyle = theme.textDim;
        ctx.font = `9px ${theme.font.replace(/^\d+px /, '')}`;
        ctx.textBaseline = 'top';
        ctx.fillText(cmd.label, cx, cy + 4);
      }
      ctx.restore();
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
