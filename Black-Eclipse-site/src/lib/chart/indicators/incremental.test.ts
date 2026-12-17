import { describe, expect, it } from 'vitest';
import type { IndicatorResult, PriceBar } from '@/lib/chart/types';
import { IndicatorIncrementalRunner, indicatorWarmup } from './incremental';
import { calculateIndicator } from './registry';

function bars(count = 30, base = 100): PriceBar[] {
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    time: Date.UTC(2026, 0, 1) + i * 60_000,
    open: base + i, high: base + i + 1, low: base + i - 1,
    close: base + i + 0.5, volume: 10 + i,
  }));
}

const closeResult = (list: readonly PriceBar[]): IndicatorResult => ({
  pane: 'overlay',
  series: [{ id: 'x', label: 'Close', kind: 'line', data: list.map((bar) => bar.close) }],
});

describe('indicator warmup + incremental preview_open', () => {
  it('reads definition warmup and derives a bounded default from numeric inputs', () => {
    expect(indicatorWarmup('sma', { period: 5 })).toBe(5);
    expect(indicatorWarmup('ema', { period: 20 })).toBe(100);
    expect(indicatorWarmup('rsi', { period: 14 })).toBe(70);
    expect(indicatorWarmup('macd', { fast: 12, slow: 26, signal: 9 })).toBe(130);
    expect(indicatorWarmup('unknown', {})).toBe(256);
    expect(indicatorWarmup('sma', { period: 5000 })).toBe(1024);
  });

  it('computes closed history once, then only warmup+1 bars per open tick', () => {
    const runner = new IndicatorIncrementalRunner();
    const calls: number[] = [];
    const compute = (list: readonly PriceBar[]) => { calls.push(list.length); return closeResult(list); };
    let list = bars(22);
    const first = runner.update({ definitionId: 'sma', settings: { period: 5 }, symbol: 'BTC', timeframe: '1m', bars: list }, compute);
    // closed bars 21 computed once, open preview over warmup(5)+1 bars
    expect(calls).toEqual([21, 6]);
    expect(first.mode).toBe('full');
    expect(first.reusedClosed).toBe(false);
    expect(first.computedBars).toBe(27);
    expect(first.warmup).toBe(5);
    expect(first.result?.series[0].data).toHaveLength(22);
    expect(first.result?.series[0].data[21]).toBe(list[21].close);

    // Open bar tick: closed sequence is unchanged -> no full closed recompute.
    calls.length = 0;
    list = list.slice();
    list[list.length - 1] = { ...list[list.length - 1], close: 999 };
    const tick = runner.update({ definitionId: 'sma', settings: { period: 5 }, symbol: 'BTC', timeframe: '1m', bars: list }, compute);
    expect(calls).toEqual([6]);
    expect(tick.mode).toBe('open-preview');
    expect(tick.reusedClosed).toBe(true);
    expect(tick.result?.series[0].data).toHaveLength(22);
    expect(tick.result?.series[0].data[21]).toBe(999);

    // New bar closes: new lastClosedBarTime -> full closed recompute + preview.
    calls.length = 0;
    list = [...list, { ...list[list.length - 1], time: (list[list.length - 1].time ?? 0) + 60_000, date: new Date(Date.UTC(2026, 0, 1, 0, 22)).toISOString(), close: 123 }];
    const next = runner.update({ definitionId: 'sma', settings: { period: 5 }, symbol: 'BTC', timeframe: '1m', bars: list }, compute);
    expect(calls[0]).toBe(22);
    expect(calls[1]).toBe(6);
    expect(next.mode).toBe('full');
    expect(next.result?.series[0].data).toHaveLength(23);
    expect(next.result?.series[0].data[22]).toBe(123);
  });

  it('matches full-history SMA exactly including open-bar ticks', () => {
    const runner = new IndicatorIncrementalRunner();
    let list = bars(30);
    const lookup = { definitionId: 'sma', settings: { period: 5 }, symbol: 'BTC', timeframe: '1m', bars: list };
    const run = (value: readonly PriceBar[]) => runner.update({ ...lookup, bars: value }, (windowBars, settings) =>
      calculateIndicator('sma', windowBars as PriceBar[], settings));
    const first = run(list);
    const expected = calculateIndicator('sma', list, { period: 5 });
    expect(first.result?.series[0].data).toEqual(expected?.series[0].data);

    list = list.slice();
    list[list.length - 1] = { ...list[list.length - 1], close: 150 };
    const tick = run(list);
    expect(tick.mode).toBe('open-preview');
    const expectedTick = calculateIndicator('sma', list, { period: 5 });
    expect(tick.result?.series[0].data).toEqual(expectedTick?.series[0].data);
  });

  it('previewOpen=false returns only the closed result with a null open slot', () => {
    const runner = new IndicatorIncrementalRunner();
    const calls: number[] = [];
    const list = bars(10);
    const out = runner.update(
      { definitionId: 'sma', settings: { period: 2 }, symbol: 'BTC', timeframe: '1m', bars: list, previewOpen: false },
      (windowBars) => { calls.push(windowBars.length); return closeResult(windowBars); }
    );
    expect(calls).toEqual([9]);
    expect(out.mode).toBe('full');
    expect(out.result?.series[0].data[9]).toBeNull();
    expect(out.result?.series[0].data[8]).toBe(list[8].close);
  });
});
