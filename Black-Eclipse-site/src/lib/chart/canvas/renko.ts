// Renko bricks derived from ordinary OHLC bars.
//
// Pure: a brick closes when price moves one full brick size in the current
// direction (up bricks use the brick top, down bricks the brick bottom). The
// renderer consumes the resulting bars as wick-less candles packed by brick
// index, so no extra data feed is needed.

import type { PriceBar } from '../types';

export interface RenkoBrick {
  time: number;
  open: number;
  close: number;
  direction: 'up' | 'down';
}

function timeOf(bar: PriceBar, index: number): number {
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (bar.date) {
    const parsed = Date.parse(bar.date.includes('T') ? bar.date : `${bar.date}T00:00:00Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return index;
}

/** Default brick size: median bar range, else 0.5% of the last close. */
export function defaultBrickSize(bars: readonly PriceBar[]): number {
  const ranges = bars
    .map((bar) => {
      const high = bar.high ?? bar.close;
      const low = bar.low ?? bar.close;
      const range = high - low;
      return Number.isFinite(range) && range > 0 ? range : null;
    })
    .filter((value): value is number => value != null)
    .sort((a, b) => a - b);
  if (ranges.length > 0) {
    const median = ranges[Math.floor(ranges.length / 2)];
    if (median > 0) return median;
  }
  const last = bars[bars.length - 1]?.close ?? 0;
  return Math.max(1e-9, Math.abs(last) * 0.005);
}

/**
 * Build close-driven Renko bricks. Every full `brickSize` move from the last
 * brick close emits one brick (multiple bricks on a large move); reversals
 * start from the last brick close. Bricks are timestamped with the bar that
 * completed them.
 */
export function buildRenkoBricks(bars: readonly PriceBar[], brickSize?: number): RenkoBrick[] {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const size = brickSize && Number.isFinite(brickSize) && brickSize > 0 ? brickSize : defaultBrickSize(bars);
  if (!(size > 0)) return [];
  const bricks: RenkoBrick[] = [];
  let anchor = bars[0].close;
  if (!Number.isFinite(anchor)) return [];
  for (let i = 1; i < bars.length; i += 1) {
    const close = bars[i].close;
    if (!Number.isFinite(close)) continue;
    const time = timeOf(bars[i], i);
    // Guard against pathological loops on gigantic moves.
    let guard = 0;
    while (close >= anchor + size && guard < 500) {
      const open = anchor;
      const next = open + size;
      bricks.push({ time, open, close: next, direction: 'up' });
      anchor = next;
      guard += 1;
    }
    while (close <= anchor - size && guard < 500) {
      const open = anchor;
      const next = open - size;
      bricks.push({ time, open, close: next, direction: 'down' });
      anchor = next;
      guard += 1;
    }
  }
  return bricks;
}

/** Convert Renko bricks to wick-less PriceBar rows for the canvas renderer. */
export function renkoBars(bricks: readonly RenkoBrick[]): PriceBar[] {
  return bricks.map((brick) => ({
    date: new Date(brick.time).toISOString(),
    time: brick.time,
    open: brick.open,
    high: Math.max(brick.open, brick.close),
    low: Math.min(brick.open, brick.close),
    close: brick.close,
    volume: null,
  }));
}

/** Chart-ready Renko bars derived from ordinary bars. */
export function buildRenkoBars(bars: readonly PriceBar[], brickSize?: number): PriceBar[] {
  return renkoBars(buildRenkoBricks(bars, brickSize));
}
