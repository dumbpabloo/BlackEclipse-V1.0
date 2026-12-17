import { describe, expect, it } from 'vitest';
import type { PriceBar } from '@/lib/chart/types';
import type { StoredTrade } from '@/lib/orderflow/footprints';
import {
  filterProfilePrints,
  nextTpoPeriod,
  profileWindowStart,
  tpoPeriodLabel,
  TPO_PERIODS,
} from './profile-window';

const bars: PriceBar[] = Array.from({ length: 20 }, (_, i) => ({
  date: `2026-01-${String(i + 1).padStart(2, '0')}`,
  time: Date.UTC(2026, 0, i + 1),
  open: 100, high: 101, low: 99, close: 100, volume: 10,
}));
const prints: StoredTrade[] = bars.flatMap((bar) => [
  { ts: bar.time as number, price: 100, qty: 1, side: 'buy' as const },
  { ts: (bar.time as number) + 3_600_000, price: 101, qty: 1, side: 'sell' as const },
]);

describe('profile window scoping', () => {
  it('visible mode starts at the oldest visible bar', () => {
    const from = profileWindowStart({ mode: 'visible', bars, visibleBars: 5 });
    expect(from).toBe(Date.UTC(2026, 0, 16));
    const scoped = filterProfilePrints(prints, { mode: 'visible', bars, visibleBars: 5 });
    expect(scoped.every((trade) => trade.ts >= from)).toBe(true);
    expect(scoped.length).toBeGreaterThan(0);
  });

  it('session mode starts at UTC midnight', () => {
    const now = Date.UTC(2026, 0, 20, 15, 30);
    const from = profileWindowStart({ mode: 'session', bars, now });
    expect(from).toBe(Date.UTC(2026, 0, 20));
    const scoped = filterProfilePrints(prints, { mode: 'session', bars, now });
    expect(scoped.every((trade) => trade.ts >= Date.UTC(2026, 0, 20))).toBe(true);
  });

  it('anchored mode starts at the first loaded bar', () => {
    const from = profileWindowStart({ mode: 'anchored', bars });
    expect(from).toBe(Date.UTC(2026, 0, 1));
    expect(filterProfilePrints(prints, { mode: 'anchored', bars })).toHaveLength(prints.length);
  });

  it('cycles TPO period options', () => {
    expect(TPO_PERIODS).toEqual([15, 30, 60, 120]);
    expect(nextTpoPeriod(30)).toBe(60);
    expect(nextTpoPeriod(120)).toBe(15);
    expect(tpoPeriodLabel(30)).toBe('30m');
    expect(tpoPeriodLabel(60)).toBe('1h');
  });
});
