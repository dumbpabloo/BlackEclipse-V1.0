import { describe, expect, it } from 'vitest';
import type { PriceBar } from './types';
import { RESAMPLE_SPECS, resampleBars, resampleForTimeframe, resampleSpec } from './resample-bars';

function secondBars(count: number): PriceBar[] {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(start + i * 1000).toISOString(),
    time: start + i * 1000,
    open: 100 + i * 0.1,
    high: 100 + i * 0.1 + 0.5,
    low: 100 + i * 0.1 - 0.4,
    close: 100 + i * 0.1 + 0.1,
    volume: 10 + i,
  }));
}

describe('bar resampling', () => {
  it('aggregates 1s bars into aligned 5s OHLCV buckets', () => {
    const bars = secondBars(12);
    const out = resampleBars(bars, 5_000);
    expect(out).toHaveLength(3);
    const first = out[0];
    expect(first.time).toBe(bars[0].time);
    expect(first.open).toBe(bars[0].open);
    expect(first.close).toBe(bars[4].close);
    expect(first.high).toBe(Math.max(...bars.slice(0, 5).map((b) => b.high as number)));
    expect(first.low).toBe(Math.min(...bars.slice(0, 5).map((b) => b.low as number)));
    expect(first.volume).toBe(bars.slice(0, 5).reduce((sum, b) => sum + (b.volume ?? 0), 0));
    expect(out[2].time).toBe(bars[10].time);
    expect(out[2].close).toBe(bars[11].close);
  });

  it('aligns buckets to epoch boundaries even for unaligned input', () => {
    const base = Date.UTC(2026, 0, 1, 0, 0, 3);
    const bars: PriceBar[] = [
      { date: new Date(base).toISOString(), time: base, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 },
      { date: new Date(base + 1_000).toISOString(), time: base + 1_000, open: 1.5, high: 3, low: 1, close: 2, volume: 2 },
    ];
    const out = resampleBars(bars, 5_000);
    expect(out).toHaveLength(1);
    expect(out[0].time).toBe(Date.UTC(2026, 0, 1, 0, 0, 0));
  });

  it('returns empty for empty input and keeps null volume when no bucket volume exists', () => {
    expect(resampleBars([], 5_000)).toEqual([]);
    const noVol: PriceBar[] = [
      { date: '2026-01-01T00:00:00.000Z', time: 0, open: 10, high: 11, low: 9, close: 10, volume: null },
      { date: '2026-01-01T00:00:01.000Z', time: 1, open: 10, high: 12, low: 8, close: 11, volume: null },
    ];
    const out = resampleBars(noVol, 5_000);
    expect(out).toHaveLength(1);
    expect(out[0].volume).toBeNull();
  });

  it('resamples per timeframe and leaves native timeframes untouched', () => {
    const bars = secondBars(10);
    expect(resampleForTimeframe('10s', bars)).toHaveLength(1);
    const twoMinute = resampleForTimeframe('2m', secondBars(300));
    expect(twoMinute).toHaveLength(3); // 300s = 2 full 120s buckets + 60s remainder
    expect(resampleSpec('2m')?.bucketMs).toBe(120_000);
    expect(resampleSpec('10m')?.bucketMs).toBe(600_000);
    expect(Object.keys(RESAMPLE_SPECS).sort()).toEqual(['10m', '10s', '15s', '2m', '30s', '5s']);
    const native = [{ date: '2026-01-01', time: 0, open: 1, high: 2, low: 1, close: 2, volume: 1 }];
    expect(resampleForTimeframe('1m', native)).toBe(native);
  });
});
