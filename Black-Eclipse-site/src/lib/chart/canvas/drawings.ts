// ── Canvas chart: drawing geometry ───────────────────────────────────────────
// Pure helpers for the drawing layer: time↔bar-index interpolation, hit tests
// and the per-kind anchor extraction. Objects are the shared `ChartDrawing`
// types, so they persist in the same per-symbol document as the ECharts chart.

import type { ChartDrawing, ChartPoint } from '@/lib/chart/types';

export interface DrawingFrame {
  /** Bar timestamps (ms), ascending. */
  times: number[];
  /** Screen x for a fractional bar index. */
  xForIndex: (index: number) => number;
  /** Screen y for a price in the price pane. */
  yForPrice: (price: number) => number;
  /** Price for a screen y in the price pane. */
  priceForY: (y: number) => number;
}

/** Fractional bar index for a timestamp (interpolates between neighbours). */
export function timeToIndex(times: number[], time: number): number {
  if (times.length === 0) return 0;
  if (time <= times[0]) return 0;
  if (time >= times[times.length - 1]) return times.length - 1;
  let low = 0;
  let high = times.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (times[mid] <= time) low = mid;
    else high = mid;
  }
  const span = times[high] - times[low];
  const fraction = span > 0 ? (time - times[low]) / span : 0;
  return low + fraction;
}

export function timeToX(times: number[], time: number, frame: DrawingFrame): number {
  return frame.xForIndex(timeToIndex(times, time));
}

/** Bar timestamp nearest an index (for drawing creation from a pointer). */
export function indexToTime(times: number[], index: number): number {
  if (times.length === 0) return Date.now();
  const clamped = Math.max(0, Math.min(times.length - 1, Math.round(index)));
  return times[clamped];
}

export function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function drawingStart(drawing: ChartDrawing): ChartPoint | null {
  switch (drawing.type) {
    case 'trendline':
    case 'ray':
    case 'arrow':
    case 'rectangle':
    case 'fibonacci':
    case 'measure':
    case 'parallel-channel':
    case 'horizontal-ray':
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
    case 'brush':
    case 'highlighter':
      return drawing.start;
    case 'long-position':
    case 'short-position':
      return drawing.entry;
    case 'text':
      return drawing.point;
    default:
      return null;
  }
}

export function drawingEnd(drawing: ChartDrawing): ChartPoint | null {
  switch (drawing.type) {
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
    case 'brush':
    case 'highlighter':
      return drawing.end;
    case 'horizontal-ray':
      return drawing.start;
    default:
      return null;
  }
}

/** True when the pointer is close enough to select the drawing. */
export function hitTestDrawing(
  drawing: ChartDrawing,
  frame: DrawingFrame,
  times: number[],
  x: number,
  y: number,
  tolerance = 7
): boolean {
  if (!drawing.visible) return false;
  const start = drawingStart(drawing);
  const end = drawingEnd(drawing);

  switch (drawing.type) {
    case 'horizontal': {
      const level = frame.yForPrice(drawing.price);
      return Math.abs(y - level) <= tolerance;
    }
    case 'vertical': {
      const line = timeToX(times, drawing.time, frame);
      return Math.abs(x - line) <= tolerance;
    }
    case 'text': {
      const px = timeToX(times, drawing.point.time, frame);
      const py = frame.yForPrice(drawing.point.price);
      return Math.abs(x - px) <= 40 && Math.abs(y - py) <= 14;
    }
    case 'horizontal-ray': {
      const x1 = timeToX(times, drawing.start.time, frame);
      const y1 = frame.yForPrice(drawing.start.price);
      return Math.abs(y - y1) <= tolerance && x >= x1 - tolerance;
    }
    case 'trendline':
    case 'ray':
    case 'arrow':
    case 'measure':
    case 'rectangle':
    case 'fibonacci':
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
    case 'brush':
    case 'highlighter': {
      if (drawing.type === 'brush' || drawing.type === 'highlighter') {
        const pts = drawing.points.length > 1 ? drawing.points : [drawing.start, drawing.end];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          if (distanceToSegment(
            x, y,
            timeToX(times, a.time, frame), frame.yForPrice(a.price),
            timeToX(times, b.time, frame), frame.yForPrice(b.price),
          ) <= tolerance + 4) return true;
        }
        return false;
      }
      if (!start || !end) return false;
      const x1 = timeToX(times, start.time, frame);
      const y1 = frame.yForPrice(start.price);
      const x2 = timeToX(times, end.time, frame);
      const y2 = frame.yForPrice(end.price);
      if (drawing.type === 'rectangle') {
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        const nearEdge =
          Math.abs(x - left) <= tolerance ||
          Math.abs(x - right) <= tolerance ||
          Math.abs(y - top) <= tolerance ||
          Math.abs(y - bottom) <= tolerance;
        const inside = x >= left && x <= right && y >= top && y <= bottom;
        return nearEdge || inside;
      }
      if (drawing.type === 'fibonacci') {
        const levels = drawing.levels ?? [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
        return levels.some((level) => {
          const ly = y1 + (y2 - y1) * level;
          return y >= Math.min(y1, y2) - tolerance && y <= Math.max(y1, y2) + tolerance && Math.abs(y - ly) <= tolerance + 2;
        });
      }
      if (drawing.type === 'fib-extension' || drawing.type === 'parallel-channel') {
        // Bound by the anchor box plus the extension to the right edge.
        const left = Math.min(x1, x2);
        const top = Math.min(y1, y2) - tolerance * 3;
        const bottom = Math.max(y1, y2) + tolerance * 3;
        return x >= left && x <= frame.xForIndex(times.length - 1) && y >= top && y <= bottom;
      }
      if (drawing.type === 'square' || drawing.type === 'circle' || drawing.type === 'oval'
        || drawing.type === 'triangle' || drawing.type === 'free-triangle' || drawing.type === 'parallelogram'
        || drawing.type === 'octagon' || drawing.type === 'diamond' || drawing.type === 'pentagon'
        || drawing.type === 'hexagon' || drawing.type === 'star' || drawing.type === 'cross'
        || drawing.type === 'arrow-block' || drawing.type === 'wedge' || drawing.type === 'heart') {
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        return x >= left - tolerance && x <= right + tolerance && y >= top - tolerance && y <= bottom + tolerance;
      }
      return distanceToSegment(x, y, x1, y1, x2, y2) <= tolerance;
    }
    default:
      return false;
  }
}

/** All market anchors of a drawing (for marquee selection). */
export function drawingAnchors(drawing: ChartDrawing): ChartPoint[] {
  switch (drawing.type) {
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
    case 'horizontal-ray':
      return [drawing.start, drawing.end];
    case 'brush':
    case 'highlighter':
      return drawing.points.length > 0 ? drawing.points : [drawing.start, drawing.end];
    case 'long-position':
    case 'short-position':
      return [drawing.entry, drawing.stop, drawing.takeProfit];
    case 'horizontal':
      return [{ time: 0, price: drawing.price }];
    case 'vertical':
      return [{ time: drawing.time, price: 0 }];
    case 'text':
      return [drawing.point];
    default:
      return [];
  }
}

export interface ScreenRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * True when a drawing is hit by a screen-space marquee rectangle: any anchor
 * inside the box, or (for full-width/full-height reference lines) the line
 * crosses the box.
 */
export function drawingInRect(
  drawing: ChartDrawing,
  frame: DrawingFrame,
  times: number[],
  rect: ScreenRect
): boolean {
  if (!drawing.visible) return false;
  const minX = Math.min(rect.x0, rect.x1);
  const maxX = Math.max(rect.x0, rect.x1);
  const minY = Math.min(rect.y0, rect.y1);
  const maxY = Math.max(rect.y0, rect.y1);
  if (drawing.type === 'horizontal') {
    const y = frame.yForPrice(drawing.price);
    return y >= minY && y <= maxY;
  }
  if (drawing.type === 'vertical') {
    const x = timeToX(times, drawing.time, frame);
    return x >= minX && x <= maxX;
  }
  if (drawing.type === 'horizontal-ray') {
    const y = frame.yForPrice(drawing.start.price);
    const x = timeToX(times, drawing.start.time, frame);
    return y >= minY && y <= maxY && maxX >= x;
  }
  for (const anchor of drawingAnchors(drawing)) {
    const x = timeToX(times, anchor.time, frame);
    const y = frame.yForPrice(anchor.price);
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) return true;
  }
  return false;
}

/** Snap a raw price to the nearest OHLC of a bar (magnet drawing mode). */
export function snapPriceToBar(
  price: number,
  bar: { open: number | null; high: number | null; low: number | null; close: number }
): number {
  const candidates = [bar.open, bar.high, bar.low, bar.close].filter(
    (value): value is number => value != null && Number.isFinite(value)
  );
  if (candidates.length === 0) return price;
  let best = candidates[0];
  let bestDist = Math.abs(best - price);
  for (const candidate of candidates) {
    const dist = Math.abs(candidate - price);
    if (dist < bestDist) { best = candidate; bestDist = dist; }
  }
  return best;
}

/** Move every anchor by a bar delta and a price delta. */
export function translateDrawing(drawing: ChartDrawing, dTimeMs: number, dPrice: number): ChartDrawing {
  const move = (point: ChartPoint): ChartPoint => ({ time: point.time + dTimeMs, price: point.price + dPrice });
  switch (drawing.type) {
    case 'trendline':
    case 'ray':
    case 'arrow':
    case 'rectangle':
    case 'fibonacci':
    case 'measure':
    case 'parallel-channel':
    case 'horizontal-ray':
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
      return { ...drawing, start: move(drawing.start), end: move(drawing.end) };
    case 'brush':
    case 'highlighter':
      return { ...drawing, start: move(drawing.start), end: move(drawing.end), points: drawing.points.map(move) };
    case 'long-position':
    case 'short-position':
      return { ...drawing, entry: move(drawing.entry), stop: move(drawing.stop), takeProfit: move(drawing.takeProfit) };
    case 'horizontal':
      return { ...drawing, price: drawing.price + dPrice };
    case 'vertical':
      return { ...drawing, time: drawing.time + dTimeMs };
    case 'text':
      return { ...drawing, point: move(drawing.point) };
    default:
      return drawing;
  }
}
