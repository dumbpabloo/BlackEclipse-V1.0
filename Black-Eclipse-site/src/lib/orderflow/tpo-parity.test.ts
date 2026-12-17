import { describe, expect, it } from 'vitest';
import { profileNodes } from '@/lib/chart/orderflow/profile';
import { buildTpo } from '@/lib/orderflow/tape';

describe('profile nodes', () => {
  it('splits levels into HVN and LVN sets', () => {
    const levels = [
      { price: 100, buy: 1, sell: 1, total: 2 },
      { price: 101, buy: 20, sell: 20, total: 40 },
      { price: 102, buy: 2, sell: 1, total: 3 },
      { price: 103, buy: 15, sell: 15, total: 30 },
    ];
    const { hvn, lvn } = profileNodes(levels, 0.7, 0.3);
    expect(hvn.map((l) => l.price)).toEqual([101, 103]);
    expect(lvn.map((l) => l.price)).toEqual([100, 102]);
  });

  it('returns empty node sets for no traded volume', () => {
    expect(profileNodes([])).toEqual({ hvn: [], lvn: [] });
  });
});

describe('TPO parity', () => {
  it('computes initial balance, period letters and single prints', () => {
    const bucketMs = 60_000;
    const trades = [
      // period 0 (A): 100, 101
      { ts: 0, price: 100, qty: 1, side: 'buy' as const },
      { ts: 10_000, price: 101, qty: 1, side: 'sell' as const },
      // period 1 (B): 100, 102
      { ts: bucketMs, price: 100, qty: 2, side: 'buy' as const },
      { ts: bucketMs + 5_000, price: 102, qty: 1, side: 'buy' as const },
      // period 2 (C): 100
      { ts: 2 * bucketMs, price: 100, qty: 1, side: 'sell' as const },
    ];
    const profile = buildTpo(trades, { bucketMs, step: 1, maxLevels: 20 });
    expect(profile.periods).toBe(3);
    expect(profile.initialBalance).toEqual({ low: 100, high: 101 });
    expect(profile.singlePrints.sort()).toEqual([101, 102]);
    const byPrice = new Map(profile.levels.map((level) => [level.price, level]));
    expect(byPrice.get(100)?.letters).toBe('ABC');
    expect(byPrice.get(101)?.letters).toBe('A');
    expect(byPrice.get(102)?.letters).toBe('B');
    expect(profile.poc).toBe(100);
  });

  it('returns empty parity fields when there are no trades', () => {
    const profile = buildTpo([], { bucketMs: 60_000 });
    expect(profile.initialBalance).toBeNull();
    expect(profile.singlePrints).toEqual([]);
  });
});
