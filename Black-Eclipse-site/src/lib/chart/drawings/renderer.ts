'use client';

// ── Drawing Renderer ──────────────────────────────────────────────────────────
// Draws market-anchored drawings onto a 2D canvas overlay. The renderer is
// provider-independent: it only needs a CoordinateTransformer to convert market
// points to pixels. It also performs geometry-aware hit-testing and draws
// selection handles.

import type { ChartDrawing, ChartPoint } from '@/lib/chart/types';
import type { CoordinateTransformer } from './coordinate';
import { shapePolygon } from './shape-geometry';

export interface RenderContext {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  transform: CoordinateTransformer;
  selectedId: string | null;
}

/** Draw a single drawing. */
export function drawDrawing(ctx: RenderContext, drawing: ChartDrawing): void {
  if (!drawing.visible) return;
  const { ctx: c, transform } = ctx;
  const color = drawing.style.color;
  const width = drawing.style.width;
  const lineStyle = drawing.style.lineStyle ?? 'solid';

  c.save();
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = width;
  c.setLineDash(lineStyle === 'dashed' ? [6, 4] : lineStyle === 'dotted' ? [2, 3] : []);
  c.globalAlpha = drawing.style.opacity ?? 1;

  switch (drawing.type) {
    case 'trendline':
    case 'ray':
    case 'arrow': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      if (drawing.type === 'arrow') drawArrowHead(c, a, b);
      break;
    }
    case 'horizontal': {
      const p = transform.marketToScreen({ time: 0, price: drawing.price });
      if (!p) break;
      c.beginPath();
      c.moveTo(0, p.y);
      c.lineTo(ctx.width, p.y);
      c.stroke();
      break;
    }
    case 'vertical': {
      const p = transform.marketToScreen({ time: drawing.time, price: 0 });
      if (!p) break;
      c.beginPath();
      c.moveTo(p.x, 0);
      c.lineTo(p.x, ctx.height);
      c.stroke();
      break;
    }
    case 'rectangle': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x);
      const h = Math.abs(b.y - a.y);
      if (drawing.fill) {
        c.globalAlpha = drawing.fillOpacity ?? 0.1;
        c.fillStyle = drawing.fill;
        c.fillRect(x, y, w, h);
        c.globalAlpha = drawing.style.opacity ?? 1;
      }
      c.strokeRect(x, y, w, h);
      break;
    }
    case 'fibonacci': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const high = Math.max(a.y, b.y);
      const low = Math.min(a.y, b.y);
      const range = high - low;
      for (const level of drawing.levels) {
        const y = high - range * level;
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(ctx.width, y);
        c.stroke();
        c.fillStyle = color;
        c.font = '10px monospace';
        c.fillText(`${(level * 100).toFixed(level === 0 || level === 1 ? 0 : 1)}%`, 4, y - 2);
      }
      break;
    }
    case 'text': {
      const p = transform.marketToScreen(drawing.point);
      if (!p) break;
      c.font = '12px monospace';
      c.fillText(drawing.text, p.x, p.y);
      break;
    }
    case 'measure': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      const dist = Math.abs(drawing.end.price - drawing.start.price);
      c.fillStyle = color;
      c.font = '10px monospace';
      c.fillText(dist.toFixed(2), (a.x + b.x) / 2, (a.y + b.y) / 2 - 4);
      break;
    }
    case 'long-position':
    case 'short-position': {
      const e = transform.marketToScreen(drawing.entry);
      const s = transform.marketToScreen(drawing.stop);
      const t = transform.marketToScreen(drawing.takeProfit);
      if (!e || !s || !t) break;
      // Entry line
      c.beginPath();
      c.moveTo(0, e.y);
      c.lineTo(ctx.width, e.y);
      c.stroke();
      // Stop line
      c.setLineDash([4, 4]);
      c.beginPath();
      c.moveTo(0, s.y);
      c.lineTo(ctx.width, s.y);
      c.stroke();
      // TP line
      c.beginPath();
      c.moveTo(0, t.y);
      c.lineTo(ctx.width, t.y);
      c.stroke();
      c.setLineDash([]);
      break;
    }
    case 'horizontal-ray': {
      const p = transform.marketToScreen(drawing.start);
      if (!p) break;
      c.beginPath();
      c.moveTo(p.x, p.y);
      c.lineTo(ctx.width, p.y);
      c.stroke();
      break;
    }
    case 'parallel-channel': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const slope = b.x !== a.x ? (b.y - a.y) / (b.x - a.x) : 0;
      const offset = Math.min(80, Math.max(18, Math.abs(b.y - a.y) * 0.6)) * -1;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(ctx.width, a.y + (ctx.width - a.x) * (b.x !== a.x ? slope : 0));
      c.moveTo(a.x, a.y + offset);
      c.lineTo(ctx.width, a.y + offset + (ctx.width - a.x) * (b.x !== a.x ? slope : 0));
      c.stroke();
      c.globalAlpha = (drawing.style.opacity ?? 1) * 0.1;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(ctx.width, a.y + (ctx.width - a.x) * (b.x !== a.x ? slope : 0));
      c.lineTo(ctx.width, a.y + offset + (ctx.width - a.x) * (b.x !== a.x ? slope : 0));
      c.lineTo(a.x, a.y + offset);
      c.closePath();
      c.fill();
      break;
    }
    case 'fib-extension': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const levels = drawing.levels ?? [0, 0.618, 1, 1.272, 1.618, 2, 2.618];
      for (const level of levels) {
        const y = a.y + (b.y - a.y) * level;
        c.beginPath();
        c.moveTo(a.x, y);
        c.lineTo(ctx.width, y);
        c.stroke();
        c.font = '10px monospace';
        c.fillStyle = color;
        c.fillText(`${(level * 100).toFixed(1)}%`, 4, y - 2);
      }
      break;
    }
    case 'brush':
    case 'highlighter': {
      const pts = drawing.points.length > 1 ? drawing.points : [drawing.start, drawing.end];
      c.lineWidth = drawing.type === 'highlighter' ? Math.max(8, width * 4) : width;
      c.globalAlpha = drawing.type === 'highlighter' ? 0.35 : (drawing.style.opacity ?? 1);
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const s = transform.marketToScreen(pts[i]);
        if (!s) continue;
        if (i === 0) c.moveTo(s.x, s.y);
        else c.lineTo(s.x, s.y);
      }
      c.stroke();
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
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const rx = Math.abs(b.x - a.x) / 2;
      const ry = Math.abs(b.y - a.y) / 2;
      c.beginPath();
      if (drawing.type === 'circle') c.arc(cx, cy, Math.min(rx, ry), 0, Math.PI * 2);
      else if (drawing.type === 'oval') c.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      else if (drawing.type === 'square') {
        const side = Math.min(rx, ry) * 2;
        c.rect(cx - side / 2, cy - side / 2, side, side);
      } else {
        const points = shapePolygon(drawing.type, cx, cy, rx, ry);
        c.moveTo(points[0][0], points[0][1]);
        for (let i = 1; i < points.length; i++) c.lineTo(points[i][0], points[i][1]);
        c.closePath();
      }
      c.stroke();
      break;
    }
    case 'extended-line': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const span = Math.hypot(ctx.width, ctx.height) * 2;
      c.beginPath();
      c.moveTo(a.x - (dx / len) * span, a.y - (dy / len) * span);
      c.lineTo(a.x + (dx / len) * span, a.y + (dy / len) * span);
      c.stroke();
      break;
    }
    case 'info-line': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      const delta = drawing.end.price - drawing.start.price;
      const pct = drawing.start.price !== 0 ? (delta / drawing.start.price) * 100 : 0;
      const bars = Math.round(Math.abs(drawing.end.time - drawing.start.time) / 1000);
      c.font = '10px monospace';
      c.fillStyle = color;
      c.fillText(`${delta >= 0 ? '+' : ''}${delta.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${bars}`, (a.x + b.x) / 2 + 6, (a.y + b.y) / 2 - 6);
      break;
    }
    case 'price-range': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.max(2, Math.abs(b.x - a.x));
      const h = Math.max(2, Math.abs(b.y - a.y));
      c.globalAlpha = (drawing.style.opacity ?? 1) * 0.12;
      c.fillRect(x, y, w, h);
      c.globalAlpha = drawing.style.opacity ?? 1;
      c.strokeRect(x, y, w, h);
      const delta = drawing.end.price - drawing.start.price;
      const pct = drawing.start.price !== 0 ? (delta / drawing.start.price) * 100 : 0;
      c.font = '10px monospace';
      c.fillStyle = color;
      c.fillText(`${delta >= 0 ? '+' : ''}${delta.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`, x + 4, y - 4);
      break;
    }
    case 'date-range': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.max(2, Math.abs(b.x - a.x));
      const h = Math.max(2, Math.abs(b.y - a.y));
      c.globalAlpha = (drawing.style.opacity ?? 1) * 0.12;
      c.fillRect(x, y, w, h);
      c.globalAlpha = drawing.style.opacity ?? 1;
      c.strokeRect(x, y, w, h);
      const hours = Math.abs(drawing.end.time - drawing.start.time) / 3_600_000;
      c.font = '10px monospace';
      c.fillStyle = color;
      c.fillText(`${hours >= 1 ? `${hours.toFixed(1)}h` : `${Math.round(hours * 60)}m`}`, x + 4, y - 4);
      break;
    }
    case 'callout': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      c.beginPath();
      c.arc(a.x, a.y, 2.5, 0, Math.PI * 2);
      c.fill();
      const text = drawing.text ?? 'Note';
      c.font = '10px monospace';
      const tw = c.measureText(text).width + 10;
      c.globalAlpha = (drawing.style.opacity ?? 1) * 0.9;
      c.fillStyle = '#0b0b0b';
      c.fillRect(b.x, b.y - 16, tw, 16);
      c.globalAlpha = drawing.style.opacity ?? 1;
      c.strokeStyle = color;
      c.strokeRect(b.x, b.y - 16, tw, 16);
      c.fillStyle = color;
      c.fillText(text, b.x + 5, b.y - 4);
      break;
    }
    case 'price-label': {
      const b = transform.marketToScreen(drawing.end);
      if (!b) break;
      c.beginPath();
      c.moveTo(0, b.y);
      c.lineTo(ctx.width, b.y);
      c.stroke();
      const text = drawing.end.price.toFixed(2);
      c.font = '10px monospace';
      const tw = c.measureText(text).width + 8;
      c.fillStyle = '#0b0b0b';
      c.fillRect(ctx.width - tw - 2, b.y - 9, tw, 14);
      c.strokeStyle = color;
      c.strokeRect(ctx.width - tw - 2, b.y - 9, tw, 14);
      c.fillStyle = color;
      c.fillText(text, ctx.width - tw + 2, b.y + 2);
      break;
    }
    case 'anchored-vwap': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.stroke();
      c.beginPath();
      c.arc(a.x, a.y, 3, 0, Math.PI * 2);
      c.stroke();
      c.font = '10px monospace';
      c.fillStyle = color;
      c.fillText('VWAP', b.x + 4, b.y - 4);
      break;
    }
    case 'pitchfork': {
      const a = transform.marketToScreen(drawing.start);
      const b = transform.marketToScreen(drawing.end);
      if (!a || !b) break;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const offset = Math.min(80, Math.max(18, Math.abs(dy) * 0.6));
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      for (const side of [-1, 1]) {
        const ox = -dy === 0 ? 0 : -(dy / (Math.hypot(dx, dy) || 1)) * offset * side;
        const oy = (dx / (Math.hypot(dx, dy) || 1)) * offset * side;
        c.moveTo(a.x + ox, a.y + oy);
        c.lineTo(b.x + ox, b.y + oy);
      }
      c.stroke();
      break;
    }
  }
  c.restore();
}

/** Shape outline points (re-exported from the shared geometry module). */
export { shapePolygon } from './shape-geometry';

/** Draw selection handles for a drawing. */
export function drawHandles(ctx: RenderContext, drawing: ChartDrawing): void {
  const { ctx: c, transform } = ctx;
  const points = anchorPoints(drawing);
  c.save();
  c.fillStyle = '#ffffff';
  c.strokeStyle = drawing.style.color;
  c.lineWidth = 2;
  for (const p of points) {
    const s = transform.marketToScreen(p);
    if (!s) continue;
    c.beginPath();
    c.arc(s.x, s.y, 5, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }
  c.restore();
}

/** The anchor points of a drawing (for handles + hit testing). */
export function anchorPoints(drawing: ChartDrawing): ChartPoint[] {
  switch (drawing.type) {
    case 'trendline':
    case 'ray':
    case 'arrow':
    case 'rectangle':
    case 'fibonacci':
    case 'measure':
      return [drawing.start, drawing.end];
    case 'horizontal':
      return [{ time: 0, price: drawing.price }];
    case 'vertical':
      return [{ time: drawing.time, price: 0 }];
    case 'text':
      return [drawing.point];
    case 'long-position':
    case 'short-position':
      return [drawing.entry, drawing.stop, drawing.takeProfit];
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
    case 'horizontal-ray':
    case 'extended-line':
    case 'info-line':
    case 'price-range':
    case 'date-range':
    case 'callout':
    case 'price-label':
    case 'anchored-vwap':
    case 'pitchfork':
      return [drawing.start, drawing.end];
    case 'brush':
    case 'highlighter':
      return drawing.points.length > 0 ? drawing.points : [drawing.start, drawing.end];
  }
  return [];
}

/** Hit-test a drawing at a screen point. Returns the drawing id or null. */
export function hitTest(
  drawings: ChartDrawing[],
  x: number,
  y: number,
  transform: CoordinateTransformer,
  tolerance = 8,
): string | null {
  // Handles first (larger hitbox).
  for (const d of drawings) {
    if (!d.visible) continue;
    for (const p of anchorPoints(d)) {
      const s = transform.marketToScreen(p);
      if (s && Math.hypot(s.x - x, s.y - y) <= tolerance + 4) return d.id;
    }
  }
  // Then the geometry.
  for (const d of drawings) {
    if (!d.visible) continue;
    if (hitDrawing(d, x, y, transform, tolerance)) return d.id;
  }
  return null;
}

function hitDrawing(d: ChartDrawing, x: number, y: number, t: CoordinateTransformer, tol: number): boolean {
  switch (d.type) {
    case 'trendline':
    case 'ray':
    case 'arrow':
    case 'measure':
    case 'extended-line':
    case 'info-line':
    case 'callout':
    case 'anchored-vwap':
    case 'pitchfork': {
      const a = t.marketToScreen(d.start);
      const b = t.marketToScreen(d.end);
      if (!a || !b) return false;
      return distToSegment(x, y, a, b) <= tol;
    }
    case 'price-range':
    case 'date-range': {
      const a = t.marketToScreen(d.start);
      const b = t.marketToScreen(d.end);
      if (!a || !b) return false;
      return (
        x >= Math.min(a.x, b.x) - tol && x <= Math.max(a.x, b.x) + tol &&
        y >= Math.min(a.y, b.y) - tol && y <= Math.max(a.y, b.y) + tol
      );
    }
    case 'price-label': {
      const p = t.marketToScreen(d.end);
      return p ? Math.abs(y - p.y) <= tol : false;
    }
    case 'horizontal': {
      const p = t.marketToScreen({ time: 0, price: d.price });
      return p ? Math.abs(y - p.y) <= tol : false;
    }
    case 'vertical': {
      const p = t.marketToScreen({ time: d.time, price: 0 });
      return p ? Math.abs(x - p.x) <= tol : false;
    }
    case 'rectangle': {
      const a = t.marketToScreen(d.start);
      const b = t.marketToScreen(d.end);
      if (!a || !b) return false;
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
      const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      return x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol;
    }
    case 'fibonacci': {
      const a = t.marketToScreen(d.start);
      const b = t.marketToScreen(d.end);
      if (!a || !b) return false;
      return distToSegment(x, y, a, b) <= tol;
    }
    case 'text': {
      const p = t.marketToScreen(d.point);
      return p ? Math.hypot(p.x - x, p.y - y) <= tol + 8 : false;
    }
    case 'long-position':
    case 'short-position': {
      const e = t.marketToScreen(d.entry);
      const s = t.marketToScreen(d.stop);
      const tp = t.marketToScreen(d.takeProfit);
      if (!e || !s || !tp) return false;
      return Math.abs(y - e.y) <= tol || Math.abs(y - s.y) <= tol || Math.abs(y - tp.y) <= tol;
    }
    case 'horizontal-ray': {
      const p = t.marketToScreen(d.start);
      return p ? Math.abs(y - p.y) <= tol && x >= p.x - tol : false;
    }
    case 'brush':
    case 'highlighter': {
      const pts = d.points.length > 1 ? d.points : [d.start, d.end];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = t.marketToScreen(pts[i]);
        const b = t.marketToScreen(pts[i + 1]);
        if (a && b && distToSegment(x, y, a, b) <= tol + 4) return true;
      }
      return false;
    }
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
    case 'heart': {
      const a = t.marketToScreen(d.start);
      const b = t.marketToScreen(d.end);
      if (!a || !b) return false;
      return (
        x >= Math.min(a.x, b.x) - tol && x <= Math.max(a.x, b.x) + tol &&
        y >= Math.min(a.y, b.y) - tol * 3 && y <= Math.max(a.y, b.y) + tol * 3
      );
    }
    default:
      return false;
  }
}

function distToSegment(px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - a.x, py - a.y);
  let t = ((px - a.x) * dx + (py - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function drawArrowHead(c: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }): void {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const size = 8;
  c.beginPath();
  c.moveTo(b.x, b.y);
  c.lineTo(b.x - size * Math.cos(angle - Math.PI / 6), b.y - size * Math.sin(angle - Math.PI / 6));
  c.moveTo(b.x, b.y);
  c.lineTo(b.x - size * Math.cos(angle + Math.PI / 6), b.y - size * Math.sin(angle + Math.PI / 6));
  c.stroke();
}
