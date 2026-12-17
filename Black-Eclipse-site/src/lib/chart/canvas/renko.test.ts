import { describe, expect, it } from 'vitest';
import type { PriceBar } from '@/lib/chart/types';
import { buildRenkoBars, buildRenkoBricks, defaultBrickSize, renkoBars } from './renko';

function bars(closes: number[], range = 1): PriceBar[] {
  return closes.map((close, i) => ({
    date: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    time: Date.UTC(2026, 0, 1) + i * 60_000,
    open: close, high: close + range, low: close - range, close, volume: 100,
  }));
}

describe('Renko bricks', () => {
  it('emits up bricks for rising closes and down bricks for falling closes', () => {
    const bricks = buildRenkoBricks(bars([100, 101, 102, 103, 102, 101, 100]), 1);
    expect(bricks.map((b) => b.direction)).toEqual(['up', 'up', 'up', 'down', 'down', 'down']);
    expect(bricks[0]).toMatchObject({ open: 100, close: 101, direction: 'up' });
    expect(bricks[5]).toMatchObject({ open: 101, close: 100, direction: 'down' });
    for (const brick of bricks) {
      expect(Math.abs((brick.close - brick.open) - Math.sign(brick.close - brick.open) * 1)).toBeLessThan(1e-9);
    }
  });

  it('emits multiple bricks on a single large move and timestamps with that bar', () => {
    const series = bars([100, 100]);
    series[1].close = 103.2;
    const bricks = buildRenkoBricks(series, 1);
    expect(bricks).toHaveLength(3);
    expect(bricks.every((b) => b.time === series[1].time)).toBe(true);
    expect(bricks.map((b) => b.close)).toEqual([101, 102, 103]);
  });

  it('produces no bricks when price never moves a full brick', () => {
    expect(buildRenkoBricks(bars([100, 100.2, 100.4, 100.6]), 1)).toEqual([]);
    expect(buildRenkoBricks([], 1)).toEqual([]);
  });

  it('derives a positive default brick size from median range or close', () => {
    const sized = defaultBrickSize(bars([100, 102], 1.5));
    expect(sized).toBeCloseTo(3, 9); // high-low = 3
    expect(defaultBrickSize([])).toBeGreaterThan(0);
  });

  it('converts bricks to wick-less OHLC bars for the renderer', () => {
    const source = bars([100, 101, 102]);
    const out = buildRenkoBars(source, 1);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ open: 100, close: 101, high: 101, low: 100, volume: null });
    const direct = renkoBars(buildRenkoBricks(source, 1));
    expect(direct).toHaveLength(out.length);
  });
});
