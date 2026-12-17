import { describe, expect, it } from 'vitest';
import type { IndicatorResult, PriceBar } from '@/lib/chart/types';
import {
  IndicatorCache, definitionHash, lastClosedBarTime, settingsHash,
} from './cache';

function bars(count = 20, base = 100): PriceBar[] {
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    time: Date.UTC(2026, 0, 1) + i * 60_000,
    open: base + i, high: base + i + 1, low: base + i - 1, close: base + i + 0.5, volume: 10 + i,
  }));
}

const result = (label: string): IndicatorResult => ({
  pane: 'overlay',
  series: [{ id: 'x', label, kind: 'line', data: [1, 2, 3] }],
});

describe('indicator incremental cache', () => {
  it('hashes definitions deterministically and settings order-independently', () => {
    expect(definitionHash('ema')).toBe(definitionHash('ema'));
    expect(definitionHash('ema')).not.toBe(definitionHash('rsi'));
    expect(settingsHash({ period: 14, source: 'close' })).toBe(settingsHash({ source: 'close', period: 14 }));
    expect(settingsHash({ period: 14 })).not.toBe(settingsHash({ period: 20 }));
  });

  it('uses the plan key (definition, settings, symbol, timeframe, lastClosedBarTime)', () => {
    const cache = new IndicatorCache();
    const b = bars();
    const key = cache.key({ definitionId: 'ema', settings: { period: 20 }, symbol: 'AAPL', timeframe: '1D', bars: b });
    expect(key.startsWith(`${definitionHash('ema')}|${settingsHash({ period: 20 })}|AAPL|1D|${lastClosedBarTime(b)}`)).toBe(true);
    expect(lastClosedBarTime(b)).toBe(b[b.length - 2].time);
  });

  it('hits on identical inputs and reuses the exact result object', () => {
    const cache = new IndicatorCache();
    let calls = 0;
    const lookup = { definitionId: 'ema', settings: { period: 20 }, symbol: 'AAPL', timeframe: '1D', bars: bars() };
    const compute = () => { calls += 1; return result('ema'); };
    const first = cache.getOrCompute(lookup, compute);
    const second = cache.getOrCompute(lookup, compute);
    expect(first).toBe(second);
    expect(calls).toBe(1);
    expect(cache.stats.hits).toBe(1);
    expect(cache.stats.misses).toBe(1);
  });

  it('misses when settings, symbol, timeframe or lastClosedBarTime change', () => {
    const cache = new IndicatorCache();
    let calls = 0;
    const base = { definitionId: 'rsi', settings: { period: 14 }, symbol: 'AAPL', timeframe: '1D', bars: bars() };
    const compute = () => { calls += 1; return result(`r${calls}`); };
    cache.getOrCompute(base, compute);
    cache.getOrCompute({ ...base, settings: { period: 21 } }, compute);
    cache.getOrCompute({ ...base, symbol: 'MSFT' }, compute);
    cache.getOrCompute({ ...base, timeframe: '1H' }, compute);
    cache.getOrCompute({ ...base, bars: bars(21) }, compute);
    expect(calls).toBe(5);
    expect(cache.stats.hits).toBe(0);
  });

  it('recomputes under the same key when only the open bar moves or history is prepended', () => {
    const cache = new IndicatorCache();
    let calls = 0;
    const list = bars();
    const lookup = { definitionId: 'ema', settings: { period: 20 }, symbol: 'AAPL', timeframe: '1D', bars: list };
    const compute = () => { calls += 1; return result(`r${calls}`); };
    cache.getOrCompute(lookup, compute);
    const ticked = list.slice();
    ticked[ticked.length - 1] = { ...ticked[ticked.length - 1], close: 999 };
    const out = cache.getOrCompute({ ...lookup, bars: ticked }, compute);
    expect(calls).toBe(2);
    expect(out?.series[0].label).toBe('r2');
    expect(cache.stats.recomputes).toBe(2);

    // Prepending older history keeps lastClosedBarTime but changes count/first time.
    const prepended = [
      { ...list[0], time: list[0].time! - 60_000, date: new Date(list[0].time! - 60_000).toISOString() },
      ...ticked,
    ];
    cache.getOrCompute({ ...lookup, bars: prepended }, compute);
    expect(calls).toBe(3);
  });

  it('evicts least-recently-used entries past capacity', () => {
    const cache = new IndicatorCache(2);
    const compute = () => result('x');
    const b = bars();
    cache.getOrCompute({ definitionId: 'rsi', settings: {}, symbol: 'A', timeframe: '1D', bars: b }, compute);
    cache.getOrCompute({ definitionId: 'rsi', settings: {}, symbol: 'B', timeframe: '1D', bars: b }, compute);
    // touch A so B is least recently used
    cache.getOrCompute({ definitionId: 'rsi', settings: {}, symbol: 'A', timeframe: '1D', bars: b }, compute);
    cache.getOrCompute({ definitionId: 'rsi', settings: {}, symbol: 'C', timeframe: '1D', bars: b }, compute);
    expect(cache.size()).toBe(2);
    expect(cache.stats.evictions).toBe(1);
  });
});
