// ── Orderflow: tape / ladder / TPO / big-trade studies ───────────────────────
// Pure transforms from stored prints to the shapes the Charts page's orderflow
// dock renders. Everything here is derived from real trades (or explicitly
// unavailable) — never a synthetic book. Mirrors the vocabulary in
// docs/charting-and-orderflow.md §2.8–2.9 and §8.9–8.10.

import { derivePriceStep, type StoredTrade } from './footprints';

export type TradePrint = StoredTrade;

export interface TapeRow {
  ts: number;
  price: number;
  qty: number;
  side: 'buy' | 'sell';
  notional: number;
}

/** Latest prints first, capped. */
export function buildTape(trades: StoredTrade[], limit = 80): TapeRow[] {
  return trades
    .filter((t) => Number.isFinite(t.ts) && Number.isFinite(t.price) && t.qty > 0)
    .slice()
    .sort((a, b) => b.ts - a.ts)
    .slice(0, Math.max(1, limit))
    .map((t) => ({
      ts: t.ts,
      price: t.price,
      qty: t.qty,
      side: t.side,
      notional: t.price * t.qty,
    }));
}

export interface LadderLevel {
  price: number;
  buy: number;
  sell: number;
  total: number;
  delta: number;
  /** Prints that traded at this price. */
  count: number;
}

export interface LadderProfile {
  levels: LadderLevel[];
  step: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  poc: number | null;
  maxTotal: number;
  trades: number;
}

/**
 * Aggregate prints into price rows, high price first (a ladder reads top-down).
 * `step` defaults to the instrument's observed tick.
 */
export function buildLadder(
  trades: StoredTrade[],
  options: { step?: number; maxLevels?: number } = {}
): LadderProfile {
  const valid = trades.filter((t) => Number.isFinite(t.ts) && Number.isFinite(t.price) && t.qty > 0);
  const step = options.step && options.step > 0 ? options.step : derivePriceStep(valid);
  const rows = new Map<number, { buy: number; sell: number; count: number }>();
  let buyVolume = 0;
  let sellVolume = 0;
  for (const trade of valid) {
    const bin = Math.round(trade.price / step) * step;
    const key = Number(bin.toFixed(10));
    const row = rows.get(key) ?? { buy: 0, sell: 0, count: 0 };
    if (trade.side === 'sell') {
      row.sell += trade.qty;
      sellVolume += trade.qty;
    } else {
      row.buy += trade.qty;
      buyVolume += trade.qty;
    }
    row.count += 1;
    rows.set(key, row);
  }
  let levels: LadderLevel[] = [...rows.entries()]
    .map(([price, row]) => ({
      price,
      buy: row.buy,
      sell: row.sell,
      total: row.buy + row.sell,
      delta: row.buy - row.sell,
      count: row.count,
    }))
    .sort((a, b) => b.price - a.price);
  if (options.maxLevels && levels.length > options.maxLevels) {
    // Keep the window around the POC rather than an arbitrary top slice.
    const pocIndex = levels.reduce((best, level, index) => (level.total > levels[best].total ? index : best), 0);
    const half = Math.floor(options.maxLevels / 2);
    const start = Math.max(0, Math.min(levels.length - options.maxLevels, pocIndex - half));
    levels = levels.slice(start, start + options.maxLevels);
  }
  const poc = levels.length
    ? levels.reduce((best, level) => (level.total > best.total ? level : best), levels[0]).price
    : null;
  return {
    levels,
    step,
    buyVolume,
    sellVolume,
    delta: buyVolume - sellVolume,
    poc,
    maxTotal: levels.reduce((max, level) => Math.max(max, level.total), 0),
    trades: valid.length,
  };
}

export interface TpoLevel {
  price: number;
  /** Number of time periods that traded at this price (TPO count). */
  count: number;
  buy: number;
  sell: number;
  /** Period letters (A, B, C…), one per period that touched this price. */
  letters?: string;
}

export interface TpoProfile {
  levels: TpoLevel[];
  step: number;
  bucketMs: number;
  periods: number;
  poc: number | null;
  valueLow: number | null;
  valueHigh: number | null;
  total: number;
  /** First period's price range. */
  initialBalance: { low: number; high: number } | null;
  /** Prices touched by exactly one period. */
  singlePrints: number[];
}

function periodLetter(index: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  if (index < letters.length) return letters[index];
  return letters[index % letters.length] + String(Math.floor(index / letters.length));
}

/**
 * Time-price-opportunity profile: each 30-minute period marks the prices it
 * traded once, so a level's count is the number of periods that touched it.
 * Value area is the 70% of TPOs nearest the POC (flowsurface's method).
 */
export function buildTpo(
  trades: StoredTrade[],
  options: { bucketMs?: number; step?: number; maxLevels?: number } = {}
): TpoProfile {
  const bucketMs = options.bucketMs && options.bucketMs > 0 ? options.bucketMs : 30 * 60_000;
  const valid = trades.filter((t) => Number.isFinite(t.ts) && Number.isFinite(t.price) && t.qty > 0);
  const step = options.step && options.step > 0 ? options.step : derivePriceStep(valid);
  if (valid.length === 0) {
    return {
      levels: [], step, bucketMs, periods: 0, poc: null, valueLow: null, valueHigh: null,
      total: 0, initialBalance: null, singlePrints: [],
    };
  }

  // period -> set of price bins touched
  const periods = new Map<number, Set<number>>();
  const volume = new Map<number, { buy: number; sell: number }>();
  for (const trade of valid) {
    const period = Math.floor(trade.ts / bucketMs) * bucketMs;
    const bin = Number((Math.round(trade.price / step) * step).toFixed(10));
    let touched = periods.get(period);
    if (!touched) {
      touched = new Set();
      periods.set(period, touched);
    }
    touched.add(bin);
    const row = volume.get(bin) ?? { buy: 0, sell: 0 };
    if (trade.side === 'sell') row.sell += trade.qty;
    else row.buy += trade.qty;
    volume.set(bin, row);
  }

  const counts = new Map<number, number>();
  for (const touched of periods.values()) {
    for (const price of touched) counts.set(price, (counts.get(price) ?? 0) + 1);
  }

  const periodKeys = [...periods.keys()].sort((a, b) => a - b);
  const lettersByPrice = new Map<number, string[]>();
  periodKeys.forEach((key, periodIndex) => {
    const letter = periodLetter(periodIndex);
    for (const price of periods.get(key) ?? []) {
      const list = lettersByPrice.get(price) ?? [];
      list.push(letter);
      lettersByPrice.set(price, list);
    }
  });

  const firstPeriod = periodKeys.length > 0 ? periods.get(periodKeys[0]) : undefined;
  let initialBalance: { low: number; high: number } | null = null;
  if (firstPeriod && firstPeriod.size > 0) {
    let ibLow = Infinity, ibHigh = -Infinity;
    for (const price of firstPeriod) { ibLow = Math.min(ibLow, price); ibHigh = Math.max(ibHigh, price); }
    initialBalance = { low: ibLow, high: ibHigh };
  }

  let levels: TpoLevel[] = [...counts.entries()]
    .map(([price, count]) => ({
      price,
      count,
      buy: volume.get(price)?.buy ?? 0,
      sell: volume.get(price)?.sell ?? 0,
      letters: (lettersByPrice.get(price) ?? []).join(''),
    }))
    .sort((a, b) => b.price - a.price);
  const singlePrints = levels.filter((level) => level.count === 1).map((level) => level.price);

  const total = levels.reduce((sum, level) => sum + level.count, 0);
  const poc = levels.reduce<TpoLevel | null>(
    (best, level) => (!best || level.count > best.count ? level : best),
    null
  )?.price ?? null;

  // Expand outward from the POC until 70% of TPOs are covered.
  let valueLow: number | null = null;
  let valueHigh: number | null = null;
  if (poc != null) {
    const pocIndex = levels.findIndex((level) => level.price === poc);
    let low = pocIndex;
    let high = pocIndex;
    let covered = levels[pocIndex]?.count ?? 0;
    const target = total * 0.7;
    while (covered < target && (low > 0 || high < levels.length - 1)) {
      const nextLow = low > 0 ? levels[low - 1].count : -1;
      const nextHigh = high < levels.length - 1 ? levels[high + 1].count : -1;
      if (nextHigh >= nextLow) {
        high += 1;
        covered += levels[high].count;
      } else {
        low -= 1;
        covered += levels[low].count;
      }
    }
    valueHigh = levels[low].price;
    valueLow = levels[high].price;
  }

  if (options.maxLevels && levels.length > options.maxLevels) {
    const pocIndex = levels.findIndex((level) => level.price === poc);
    const half = Math.floor(options.maxLevels / 2);
    const start = Math.max(0, Math.min(levels.length - options.maxLevels, pocIndex - half));
    levels = levels.slice(start, start + options.maxLevels);
  }

  return {
    levels, step, bucketMs, periods: periods.size, poc, valueLow, valueHigh, total,
    initialBalance, singlePrints,
  };
}

export interface BigPrint extends TapeRow {
  /** True when notional clears the threshold. */
  big: true;
}

/** Prints at or above the notional threshold, biggest first. */
export function bigPrints(trades: StoredTrade[], threshold = 100_000, limit = 50): BigPrint[] {
  return trades
    .filter((t) => Number.isFinite(t.price) && t.qty > 0 && t.price * t.qty >= threshold)
    .map((t) => ({
      ts: t.ts,
      price: t.price,
      qty: t.qty,
      side: t.side,
      notional: t.price * t.qty,
      big: true as const,
    }))
    .sort((a, b) => b.notional - a.notional)
    .slice(0, Math.max(1, limit));
}

export interface ValueArea {
  poc: number | null;
  vah: number | null;
  val: number | null;
  total: number;
  /** Price levels, high to low. */
  levels: LadderLevel[];
  /** Highest-volume nodes (most traded prices). */
  hvn: LadderLevel[];
  /** Lowest-volume nodes between the traded range. */
  lvn: LadderLevel[];
}

/**
 * Value area around the POC (Tradoor's Values panel): expand outward to the
 * heavier neighbour until `percent` of traded volume is covered. HVN/LVN are
 * the fattest and thinnest price rows inside that range.
 */
export function valueArea(ladder: LadderProfile, percent = 0.7): ValueArea {
  const levels = ladder.levels;
  if (levels.length === 0) {
    return { poc: null, vah: null, val: null, total: 0, levels: [], hvn: [], lvn: [] };
  }
  const total = levels.reduce((sum, level) => sum + level.total, 0);
  const pocPrice = ladder.poc;
  const pocIndex = levels.findIndex((level) => level.price === pocPrice);
  let low = Math.max(0, pocIndex);
  let high = low;
  let covered = levels[low]?.total ?? 0;
  const target = total * Math.min(1, Math.max(0.1, percent));
  while (covered < target && (low > 0 || high < levels.length - 1)) {
    const below = low > 0 ? levels[low - 1].total : -1;
    const above = high < levels.length - 1 ? levels[high + 1].total : -1;
    if (above >= below) {
      high += 1;
      covered += levels[high].total;
    } else {
      low -= 1;
      covered += levels[low].total;
    }
  }
  // levels are high → low, so the later index is the lower price.
  const vah = levels[low]?.price ?? null;
  const val = levels[high]?.price ?? null;
  const traded = levels.filter((level) => level.total > 0);
  const hvn = traded.slice().sort((a, b) => b.total - a.total).slice(0, 5);
  const lvn = traded.slice().sort((a, b) => a.total - b.total).slice(0, 5);
  return { poc: pocPrice, vah, val, total, levels, hvn, lvn };
}

export interface FlowSummary {
  buyVolume: number;
  sellVolume: number;
  delta: number;
  /** 0–1 share of volume that was buyer-initiated. */
  buyShare: number;
  prints: number;
  /** Cumulative delta over the window (buy − sell cumulative). */
  cvd: number;
}

export function summarizeFlow(trades: StoredTrade[]): FlowSummary {
  let buyVolume = 0;
  let sellVolume = 0;
  let cvd = 0;
  let prints = 0;
  const ordered = trades
    .filter((t) => Number.isFinite(t.price) && t.qty > 0)
    .slice()
    .sort((a, b) => a.ts - b.ts);
  for (const trade of ordered) {
    prints += 1;
    if (trade.side === 'sell') {
      sellVolume += trade.qty;
      cvd -= trade.qty;
    } else {
      buyVolume += trade.qty;
      cvd += trade.qty;
    }
  }
  const total = buyVolume + sellVolume;
  return {
    buyVolume,
    sellVolume,
    delta: buyVolume - sellVolume,
    buyShare: total > 0 ? buyVolume / total : 0,
    prints,
    cvd,
  };
}
