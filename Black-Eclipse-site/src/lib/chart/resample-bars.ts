// Derive sub-minute and extra intraday timeframes from the feeds that exist.
//
// Binance offers 1s and 1m klines (not 5s/10s/15s/30s/2m/10m); Yahoo offers 2m
// but not the others. Rather than inventing bars, we request the real base
// interval (1s or 1m) and aggregate the true OHLCV into the target bucket size.
// Pure so both the client subscription manager and tests agree.

import type { PriceBar, Timeframe } from './types';

export interface ResampleSpec {
  /** Provider interval to request before resampling. */
  baseInterval: string;
  /** Target bucket size in milliseconds. */
  bucketMs: number;
}

/** Timeframes that are resampled from a smaller real interval. */
export const RESAMPLE_SPECS: Partial<Record<Timeframe, ResampleSpec>> = {
  '5s': { baseInterval: '1s', bucketMs: 5_000 },
  '10s': { baseInterval: '1s', bucketMs: 10_000 },
  '15s': { baseInterval: '1s', bucketMs: 15_000 },
  '30s': { baseInterval: '1s', bucketMs: 30_000 },
  '2m': { baseInterval: '1m', bucketMs: 120_000 },
  '10m': { baseInterval: '1m', bucketMs: 600_000 },
};

export function resampleSpec(timeframe: Timeframe): ResampleSpec | null {
  return RESAMPLE_SPECS[timeframe] ?? null;
}

function barTime(bar: PriceBar, fallbackIndex: number): number {
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (bar.date) {
    const parsed = Date.parse(bar.date.includes('T') ? bar.date : `${bar.date}T00:00:00Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackIndex;
}

/**
 * Aggregate bars into fixed `bucketMs` OHLCV buckets aligned to the epoch.
 * Open = first open (falling back to close), high = max, low = min, close =
 * last close, volume = sum of non-null volumes (null only when every input in
 * the bucket has no volume). Buckets are emitted ascending by time.
 */
export function resampleBars(bars: readonly PriceBar[], bucketMs: number): PriceBar[] {
  if (!Array.isArray(bars) || bars.length === 0 || !(bucketMs > 0)) return [];
  const buckets = new Map<number, {
    open: number | null; high: number | null; low: number | null; close: number;
    volume: number | null; hasVolume: boolean;
  }>();
  bars.forEach((bar, index) => {
    if (!Number.isFinite(bar.close)) return;
    const time = barTime(bar, index);
    const bucket = Math.floor(time / bucketMs) * bucketMs;
    const agg = buckets.get(bucket);
    const open = bar.open ?? bar.close;
    const high = bar.high ?? Math.max(open, bar.close);
    const low = bar.low ?? Math.min(open, bar.close);
    if (!agg) {
      buckets.set(bucket, {
        open,
        high,
        low,
        close: bar.close,
        volume: bar.volume ?? null,
        hasVolume: bar.volume != null && Number.isFinite(bar.volume),
      });
    } else {
      agg.high = agg.high != null ? Math.max(agg.high, high) : high;
      agg.low = agg.low != null ? Math.min(agg.low, low) : low;
      agg.close = bar.close;
      if (bar.volume != null && Number.isFinite(bar.volume)) {
        agg.volume = (agg.volume ?? 0) + bar.volume;
        agg.hasVolume = true;
      }
    }
  });
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([time, agg]) => ({
      date: new Date(time).toISOString(),
      time,
      open: agg.open,
      high: agg.high,
      low: agg.low,
      close: agg.close,
      volume: agg.hasVolume ? agg.volume : null,
    }));
}

/** Resample when the timeframe is derived; otherwise return the bars as-is. */
export function resampleForTimeframe(timeframe: Timeframe, bars: readonly PriceBar[]): PriceBar[] {
  const spec = RESAMPLE_SPECS[timeframe];
  if (!spec) return bars as PriceBar[];
  return resampleBars(bars, spec.bucketMs);
}
