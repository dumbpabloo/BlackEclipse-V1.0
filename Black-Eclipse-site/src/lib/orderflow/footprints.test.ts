import { describe, expect, it } from 'vitest';
import {
  bucketMsForTimeframe,
  derivePriceStep,
  footprintFromTrades,
  type StoredTrade,
} from './footprints';
import { columnForBucket, type FootprintFeed } from '@/lib/chart/canvas/footprint';

function trade(ts: number, price: number, qty = 1, side: 'buy' | 'sell' = 'buy'): StoredTrade {
  return { ts, price, qty, side };
}

describe('stored footsteps → footprint columns', () => {
  it('maps timeframes to bucket sizes and falls back to 1m', () => {
    expect(bucketMsForTimeframe('5m')).toBe(300_000);
    expect(bucketMsForTimeframe('1H')).toBe(3_600_000);
    expect(bucketMsForTimeframe('nope')).toBe(60_000);
  });

  it("derives the instrument's observed tick", () => {
    expect(derivePriceStep([trade(0, 100), trade(1, 100.5), trade(2, 101)])).toBe(0.5);
    expect(derivePriceStep([trade(0, 100), trade(1, 100.01)])).toBeCloseTo(0.01, 9);
    // A single print has no gap: fall back to a nice step, never zero.
    expect(derivePriceStep([trade(0, 100)])).toBeGreaterThan(0);
  });

  it('buckets prints and reports real (non-derived) columns', () => {
    const result = footprintFromTrades(
      [
        trade(0, 100, 2, 'buy'),
        trade(1_000, 100.5, 1, 'sell'),
        trade(60_000, 101, 3, 'buy'),
      ],
      { bucketMs: 60_000, step: 0.5 }
    );
    expect(result.derived).toBe(false);
    expect(result.trades).toBe(3);
    expect(result.columns).toHaveLength(2);
    expect(result.columns[0]).toMatchObject({ start: 0, buy: 2, sell: 1, delta: 1 });
    expect(result.columns[1].levels).toHaveLength(1);
  });

  it('keeps only the newest columns when capped', () => {
    const trades = Array.from({ length: 10 }, (_, i) => trade(i * 60_000, 100 + i, 1));
    const result = footprintFromTrades(trades, { bucketMs: 60_000, step: 0.5, maxColumns: 3 });
    expect(result.columns).toHaveLength(3);
    expect(result.columns[2].start).toBe(9 * 60_000);
  });

  it('ignores malformed rows', () => {
    const result = footprintFromTrades(
      [trade(Number.NaN, 100, 1), trade(0, 100, 0), trade(0, 100, 1)],
      { bucketMs: 60_000, step: 0.5 }
    );
    expect(result.trades).toBe(1);
    expect(result.columns).toHaveLength(1);
  });

  it('resolves a bar time to its footprint bucket', () => {
    const feed = {
      symbol: 'X',
      timeframe: '1m',
      bucketMs: 60_000,
      step: 0.5,
      trades: 2,
      derived: false,
      columns: [
        { start: 0, end: 60_000, buy: 1, sell: 0, delta: 1, poc: 100, high: 100, low: 100, levels: [] },
        { start: 60_000, end: 120_000, buy: 2, sell: 0, delta: 2, poc: 101, high: 101, low: 101, levels: [] },
      ],
    } satisfies FootprintFeed;
    expect(columnForBucket(feed, 60_000)?.buy).toBe(2);
    expect(columnForBucket(feed, 30_000)?.buy).toBe(1);
    expect(columnForBucket(feed, 500_000)).toBeNull();
  });
});
