// ── Orderflow: trade rows → footprint query result ───────────────────────────
// The Charts page asks `/api/orderflow/footprints` for a symbol/timeframe; this
// module turns stored TradeTick rows into the same buckets the canvas engine
// and the TS/Python orderflow cores use. Pure: no Prisma, no HTTP.

import { buildFootprint, type FootprintColumn } from '@/lib/chart/orderflow/footprint';
import { niceStep } from '@/lib/chart/canvas/scales';

export interface StoredTrade {
  ts: number;
  price: number;
  qty: number;
  side: 'buy' | 'sell';
}

export interface FootprintResult {
  columns: FootprintColumn[];
  step: number;
  bucketMs: number;
  trades: number;
  /** Always false: these are real stored prints, not a candle approximation. */
  derived: false;
}

export const FOOTPRINT_TIMEFRAMES: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

export function bucketMsForTimeframe(timeframe: string): number {
  return FOOTPRINT_TIMEFRAMES[timeframe.toLowerCase()] ?? FOOTPRINT_TIMEFRAMES['1m'];
}

/**
 * The instrument's observed price increment. Using the smallest positive gap
 * between prints means a footprint row is one real tick, not an arbitrary
 * subdivision; sparse windows fall back to a nice step over the range.
 */
export function derivePriceStep(trades: StoredTrade[]): number {
  if (trades.length === 0) return 0.01;
  const prices = [...new Set(trades.map((t) => t.price))].sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < prices.length; i++) {
    const gap = prices[i] - prices[i - 1];
    if (gap > 0) minGap = Math.min(minGap, gap);
  }
  if (Number.isFinite(minGap) && minGap > 0) return minGap;
  const min = prices[0];
  const max = prices[prices.length - 1];
  return niceStep(Math.max((max - min) / 60, 1e-8));
}

export interface BuildFootprintOptions {
  bucketMs: number;
  /** Omit to derive the instrument's tick from the prints. */
  step?: number;
  maxColumns?: number;
}

export function footprintFromTrades(
  trades: StoredTrade[],
  options: BuildFootprintOptions
): FootprintResult {
  const bucketMs = options.bucketMs > 0 ? options.bucketMs : 60_000;
  const step = options.step && options.step > 0 ? options.step : derivePriceStep(trades);
  const prints = trades
    .filter((t) => Number.isFinite(t.ts) && Number.isFinite(t.price) && t.qty > 0)
    .map((t) => ({ time: t.ts, price: t.price, qty: t.qty, side: t.side }));
  let columns = buildFootprint(prints, { bucketMs, step });
  if (options.maxColumns && columns.length > options.maxColumns) {
    columns = columns.slice(columns.length - options.maxColumns);
  }
  return { columns, step, bucketMs, trades: prints.length, derived: false };
}
