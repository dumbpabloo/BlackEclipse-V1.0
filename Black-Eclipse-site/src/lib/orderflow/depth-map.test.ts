import { describe, expect, it } from 'vitest';
import { buildDepthGrid } from './depth-map';

describe('orderflow depth-map grid', () => {
  it('builds a time x price grid and carries the latest book forward', () => {
    const grid = buildDepthGrid(
      [{ ts: 1_000, bids: [[100, 5]], asks: [[101, 4]] }],
      { from: 0, to: 20_000, res: 10_000, priceStep: 1 }
    );
    expect(grid.columns).toBe(3);
    expect(grid.rows).toBe(2);
    expect(grid.lo).toBe(100);
    expect(grid.hi).toBe(102);
    expect(grid.known).toEqual([true, true, true]);
    expect(grid.shares).toEqual([[5, 5, 5], [4, 4, 4]]);
    expect(grid.reference).toBe(5);
    expect(grid.knownUntil).toBe(1_000);
  });

  it('marks columns before the first snapshot unknown (null), never zero', () => {
    const grid = buildDepthGrid(
      [{ ts: 25_000, bids: [[100, 2]], asks: [[101, 3]] }],
      { from: 0, to: 30_000, res: 10_000, priceStep: 1 }
    );
    expect(grid.known).toEqual([false, false, true, true]);
    expect(grid.shares[0]).toEqual([null, null, 2, 2]);
    expect(grid.shares[1]).toEqual([null, null, 3, 3]);
  });

  it('reports an explicit reason when there are no snapshots and refreshes the empty grid', () => {
    const grid = buildDepthGrid([], { from: 0, to: 30_000, res: 10_000 });
    expect(grid.shares).toEqual([]);
    expect(grid.rows).toBe(0);
    expect(grid.reason).toContain('no depth snapshots');
  });

  it('caps rows and coarsens the price step rather than exceeding maxRows', () => {
    const bids = Array.from({ length: 50 }, (_, i) => [100 + i, 1] as [number, number]);
    const grid = buildDepthGrid(
      [{ ts: 1_000, bids, asks: [[150, 1]] }],
      { from: 0, to: 10_000, res: 10_000, priceStep: 1, maxRows: 10 }
    );
    expect(grid.rows).toBeLessThanOrEqual(10);
    expect(grid.stepsPerRow).toBeGreaterThan(1);
  });
});
