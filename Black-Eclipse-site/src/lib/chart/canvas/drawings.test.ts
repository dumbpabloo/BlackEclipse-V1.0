import { describe, expect, it } from 'vitest';
import type { ChartDrawing } from '@/lib/chart/types';
import { distanceToSegment, drawingInRect, hitTestDrawing, snapPriceToBar, timeToIndex, translateDrawing, type DrawingFrame } from './drawings';

const times = [1000, 2000, 3000, 4000];
const frame: DrawingFrame = {
  times,
  xForIndex: (index) => index * 10,
  yForPrice: (price) => 200 - price,
  priceForY: (y) => 200 - y,
};

function trend(): ChartDrawing {
  return {
    id: 't1',
    type: 'trendline',
    visible: true,
    locked: false,
    style: { color: '#fff', width: 1 },
    createdAt: 1,
    updatedAt: 1,
    start: { time: 1000, price: 100 },
    end: { time: 4000, price: 160 },
  };
}

describe('drawing geometry', () => {
  it('interpolates a fractional bar index for a timestamp', () => {
    expect(timeToIndex(times, 500)).toBe(0);
    expect(timeToIndex(times, 1500)).toBeCloseTo(0.5, 9);
    expect(timeToIndex(times, 2500)).toBeCloseTo(1.5, 9);
    expect(timeToIndex(times, 9999)).toBe(3);
  });

  it('measures distance to a segment', () => {
    expect(distanceToSegment(0, 5, 0, 0, 10, 0)).toBeCloseTo(5, 9);
    expect(distanceToSegment(-5, 0, 0, 0, 10, 0)).toBeCloseTo(5, 9);
    expect(distanceToSegment(5, 0, 0, 0, 10, 0)).toBe(0);
  });

  it('hit-tests a trendline within tolerance', () => {
    const drawing = trend();
    // Segment (0,100) → (30,40): point (15,70) is on it.
    expect(hitTestDrawing(drawing, frame, times, 15, 70)).toBe(true);
    expect(hitTestDrawing(drawing, frame, times, 15, 120)).toBe(false);
  });

  it('hit-tests a level and a vertical', () => {
    const level: ChartDrawing = {
      id: 'h',
      type: 'horizontal',
      visible: true,
      locked: false,
      style: { color: '#fff', width: 1 },
      createdAt: 1,
      updatedAt: 1,
      price: 120,
    };
    expect(hitTestDrawing(level, frame, times, 500, 80)).toBe(true);
    expect(hitTestDrawing(level, frame, times, 500, 120)).toBe(false);
    const vertical: ChartDrawing = {
      id: 'v',
      type: 'vertical',
      visible: true,
      locked: false,
      style: { color: '#fff', width: 1 },
      createdAt: 1,
      updatedAt: 1,
      time: 3000,
    };
    expect(hitTestDrawing(vertical, frame, times, 20, 999)).toBe(true);
  });

  it('translates every anchor', () => {
    const moved = translateDrawing(trend(), 1000, 5) as unknown as {
      start: { time: number; price: number };
      end: { time: number; price: number };
    };
    expect(moved.start).toEqual({ time: 2000, price: 105 });
    expect(moved.end).toEqual({ time: 5000, price: 165 });
  });

  it('snaps a price to the nearest bar OHLC (magnet)', () => {
    const bar = { open: 100, high: 105, low: 99, close: 102 };
    expect(snapPriceToBar(104.4, bar)).toBe(105);
    expect(snapPriceToBar(101.8, bar)).toBe(102);
    expect(snapPriceToBar(99.2, bar)).toBe(99);
    expect(snapPriceToBar(100.3, bar)).toBe(100);
  });

  it('marquee-selects drawings by anchors and reference lines', () => {
    const line = trend();
    // End anchor (30,40) is inside this rect.
    expect(drawingInRect(line, frame, times, { x0: 20, y0: 30, x1: 40, y1: 50 })).toBe(true);
    // Rect on the segment but containing no anchor still misses (anchors rule).
    expect(drawingInRect(line, frame, times, { x0: 10, y0: 60, x1: 25, y1: 80 })).toBe(false);
    // Rect far to the right of both anchors.
    expect(drawingInRect(line, frame, times, { x0: 200, y0: 0, x1: 260, y1: 100 })).toBe(false);
    const level: ChartDrawing = {
      id: 'h', type: 'horizontal', visible: true, locked: false,
      style: { color: '#fff', width: 1 }, createdAt: 1, updatedAt: 1, price: 120,
    };
    // Horizontal lines span the full width: any rect covering their price selects them.
    expect(drawingInRect(level, frame, times, { x0: 500, y0: 70, x1: 520, y1: 90 })).toBe(true);
    expect(drawingInRect(level, frame, times, { x0: 500, y0: 0, x1: 520, y1: 40 })).toBe(false);
    const vertical: ChartDrawing = {
      id: 'v', type: 'vertical', visible: true, locked: false,
      style: { color: '#fff', width: 1 }, createdAt: 1, updatedAt: 1, time: 3000,
    };
    expect(drawingInRect(vertical, frame, times, { x0: 15, y0: 500, x1: 25, y1: 520 })).toBe(true);
    expect(drawingInRect(vertical, frame, times, { x0: 0, y0: 500, x1: 5, y1: 520 })).toBe(false);
  });
});
