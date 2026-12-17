// Incremental indicator runtime with warmup + preview_open semantics.
//
// Closed-bar history is computed once (through IndicatorCache, keyed by
// definition/settings/symbol/timeframe/lastClosedBarTime). Every open-bar tick
// runs the indicator over only `warmup + 1` bars (last warmup closed bars plus
// the open bar) and splices just the open bar's value into the cached closed
// result, instead of recomputing the whole dataset.

import type { IndicatorResult, PriceBar } from '@/lib/chart/types';
import { indicatorCache, lastClosedBarTime } from './cache';
import { getIndicator } from './registry';

export type IndicatorSettings = Record<string, number | string | boolean>;

export interface IncrementalLookup {
  definitionId: string;
  settings?: IndicatorSettings;
  symbol: string;
  timeframe: string;
  bars: readonly PriceBar[];
  /** Default true: evaluate the open bar from warmup tail and append it. */
  previewOpen?: boolean;
}

export interface IncrementalUpdate {
  result: IndicatorResult | null;
  mode: 'full' | 'open-preview' | 'closed-hit';
  /** Bars actually passed to the indicator calculate() this update. */
  computedBars: number;
  warmup: number;
  /** True when the closed-bar sequence came from the cache without recompute. */
  reusedClosed: boolean;
}

/** Resolve the warmup window (in bars) for one indicator/settings pair. */
export function indicatorWarmup(definitionId: string, settings: IndicatorSettings = {}): number {
  const def = getIndicator(definitionId);
  const raw = def?.warmup;
  let bars = 0;
  if (typeof raw === 'number') bars = raw;
  else if (typeof raw === 'function') bars = Number(raw(settings));
  else if (def) {
    let maxNumeric = 0;
    for (const input of def.inputs) {
      if (input.type !== 'number') continue;
      const value = Number(settings[input.key] ?? input.default);
      if (Number.isFinite(value)) maxNumeric = Math.max(maxNumeric, value);
    }
    bars = maxNumeric > 0 ? Math.max(16, maxNumeric * 5) : 256;
  } else {
    bars = 256;
  }
  if (!Number.isFinite(bars) || bars <= 0) bars = 32;
  return Math.max(1, Math.min(1024, Math.floor(bars)));
}

function cloneResultToLength(result: IndicatorResult, length: number): IndicatorResult {
  return {
    ...result,
    series: result.series.map((series) => {
      const data: Array<number | null> = new Array(length).fill(null);
      for (let i = 0; i < Math.min(length, series.data.length); i += 1) data[i] = series.data[i] ?? null;
      return { ...series, data };
    }),
  };
}

function combineClosedAndOpen(
  closed: IndicatorResult | null,
  tail: IndicatorResult,
  tailLength: number,
  totalLength: number
): IndicatorResult {
  const base = closed ?? tail;
  const prefix = Math.max(0, totalLength - tailLength);
  const closedCount = closed ? closed.series[0]?.data.length ?? 0 : 0;
  const tailById = new Map(tail.series.map((series) => [series.id, series]));
  const seen = new Set<string>();
  const series = base.series.map((closedSeries) => {
    seen.add(closedSeries.id);
    const tailSeries = tailById.get(closedSeries.id);
    const openValue = tailSeries?.data[tailSeries.data.length - 1] ?? null;
    const data: Array<number | null> = new Array(totalLength).fill(null);
    if (closed) {
      for (let i = 0; i < Math.min(closedCount, totalLength - 1); i += 1) data[i] = closedSeries.data[i] ?? null;
      data[totalLength - 1] = openValue;
    } else {
      for (let i = 0; i < tailLength && prefix + i < totalLength; i += 1) data[prefix + i] = tailSeries?.data[i] ?? null;
    }
    return { ...closedSeries, data };
  });
  // Series that exist only in the tail result (rare dynamic indicator output).
  for (const tailSeries of tail.series) {
    if (seen.has(tailSeries.id)) continue;
    const data: Array<number | null> = new Array(totalLength).fill(null);
    for (let i = 0; i < tailLength && prefix + i < totalLength; i += 1) data[prefix + i] = tailSeries.data[i] ?? null;
    series.push({ ...tailSeries, data });
  }
  return { ...base, series };
}

export class IndicatorIncrementalRunner {
  private lastWarmup = 0;

  update(
    lookup: IncrementalLookup,
    compute: (bars: readonly PriceBar[], settings: IndicatorSettings) => IndicatorResult | null
  ): IncrementalUpdate {
    const bars = lookup.bars ?? [];
    const settings = lookup.settings ?? {};
    const definitionId = lookup.definitionId;
    if (bars.length === 0) {
      return { result: null, mode: 'full', computedBars: 0, warmup: 0, reusedClosed: false };
    }
    if (bars.length === 1) {
      const result = compute(bars, settings);
      const warmup = indicatorWarmup(definitionId, settings);
      this.lastWarmup = warmup;
      return { result, mode: 'full', computedBars: 1, warmup, reusedClosed: false };
    }

    const closedCount = bars.length - 1;
    const closedBars = bars.slice(0, closedCount);
    let closedComputed = false;
    const closedResult = indicatorCache.getOrCompute(
      {
        definitionId,
        settings,
        symbol: lookup.symbol,
        timeframe: lookup.timeframe,
        bars: closedBars,
        closedBarTime: lastClosedBarTime(bars),
      },
      () => {
        closedComputed = true;
        return compute(closedBars, settings);
      }
    );
    let computedBars = closedComputed ? closedCount : 0;
    const warmup = indicatorWarmup(definitionId, settings);
    this.lastWarmup = warmup;

    if (lookup.previewOpen === false) {
      return {
        result: closedResult ? cloneResultToLength(closedResult, bars.length) : null,
        mode: closedComputed ? 'full' : 'closed-hit',
        computedBars,
        warmup,
        reusedClosed: !closedComputed,
      };
    }

    const closedTail = closedBars.slice(-Math.max(1, warmup));
    const openBar = bars[bars.length - 1];
    const tailBars = [...closedTail, openBar];
    const tailResult = compute(tailBars, settings);
    computedBars += tailBars.length;
    if (!tailResult) {
      return {
        result: closedResult ? cloneResultToLength(closedResult, bars.length) : null,
        mode: closedComputed ? 'full' : 'closed-hit',
        computedBars,
        warmup,
        reusedClosed: !closedComputed,
      };
    }
    const result = combineClosedAndOpen(closedResult, tailResult, tailBars.length, bars.length);
    return {
      result,
      mode: closedComputed ? 'full' : 'open-preview',
      computedBars,
      warmup,
      reusedClosed: !closedComputed,
    };
  }
}
