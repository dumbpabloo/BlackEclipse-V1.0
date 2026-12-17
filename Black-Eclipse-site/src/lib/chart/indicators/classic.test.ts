import { describe, expect, it } from 'vitest';
import type { PriceBar } from '@/lib/chart/types';
import { getAllIndicators, getIndicator } from '@/lib/chart/indicators/registry';
import * as M from '@/lib/chart/indicators/math';

function makeBars(count = 160): PriceBar[] {
  const bars: PriceBar[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    const drift = Math.sin(i / 7) * 1.4 + Math.cos(i / 13) * 0.8;
    const open = price;
    price = Math.max(5, price + drift);
    const high = Math.max(open, price) + 1 + Math.abs(Math.sin(i));
    const low = Math.min(open, price) - 1 - Math.abs(Math.cos(i));
    bars.push({
      date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      time: Date.UTC(2025, 0, 1 + i),
      open, high, low, close: price, volume: 1000 + i * 10 + Math.round(Math.abs(drift) * 500),
    });
  }
  return bars;
}

describe('classic indicator pack', () => {
  it('registers the full classic catalogue plus native indicators', () => {
    const all = getAllIndicators();
    expect(all.length).toBeGreaterThanOrEqual(105);
    for (const id of ['adx', 'ichimoku', 'supertrend', 'mfi', 't3', 'alligator', 'connors-rsi', 'klinger', 'schaff-trend-cycle', 'camarilla-pivots', 'zigzag']) {
      expect(getIndicator(id), id).toBeTruthy();
    }
  });

  it('computes every registered indicator without throwing and with finite data', () => {
    const bars = makeBars();
    for (const def of getAllIndicators()) {
      if (def.category === 'black-eclipse' && def.id.startsWith('be-')) continue;
      const result = def.calculate(bars, {});
      for (const series of result.series) {
        expect(series.data.length, `${def.id}:${series.id} length`).toBe(bars.length);
        const finite = series.data.filter((v) => v != null);
        expect(finite.length, `${def.id}:${series.id} has values`).toBeGreaterThan(0);
        for (const value of finite) expect(Number.isFinite(value), `${def.id}:${series.id} finite`).toBe(true);
      }
    }
  });

  it('matches known moving-average values', () => {
    expect(M.sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(M.wma([1, 2, 3], 3)[2]).toBeCloseTo((1 + 4 + 9) / 6, 9);
    expect(M.momentum([1, 2, 4, 8], 2)).toEqual([null, null, 3, 6]);
    expect(M.roc([100, 110], 1)[1]).toBeCloseTo(10, 9);
  });

  it('keeps bounded oscillators in range', () => {
    const bars = makeBars();
    const rsi = M.rsi(bars.map((b) => b.close), 14).filter((v): v is number => v != null);
    expect(Math.min(...rsi)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...rsi)).toBeLessThanOrEqual(100);
    const stoch = M.stochastic(bars, 14, 3).k.filter((v): v is number => v != null);
    expect(Math.min(...stoch)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...stoch)).toBeLessThanOrEqual(100);
    const adx = M.adx(bars, 14).adx.filter((v): v is number => v != null);
    expect(Math.min(...adx)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...adx)).toBeLessThanOrEqual(100);
  });

  it('orders Donchian channel bands', () => {
    const { upper, lower } = M.donchian(makeBars(), 20);
    const last = upper.length - 1;
    expect(upper[last] as number).toBeGreaterThanOrEqual(lower[last] as number);
  });
});
