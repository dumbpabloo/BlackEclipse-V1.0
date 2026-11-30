// ── Orderflow: footprint aggregation ─────────────────────────────────────────
// A footprint is a bucket of prints, binned by price and split by taker side.
// Everything else (POC, delta, imbalance, profiles, CVD) reads these buckets, so
// there is exactly one place where a print becomes a cell — the same rule as
// flowsurface's `KlineTrades` (docs/charting-and-orderflow.md §2.4).

import {
  priceToTicks,
  roundToStepNearest,
  roundToStepSide,
  ticksToPrice,
  type TradePrint,
} from './units';

/** How a cell's magnitude is normalised for drawing. */
export type ClusterKind = 'bidAsk' | 'volumeProfile' | 'deltaProfile';

export type ClusterScaling =
  | { mode: 'visibleRange' }
  | { mode: 'datapoint' }
  | { mode: 'hybrid'; weight: number };

export interface FootprintLevel {
  price: number;
  buy: number;
  sell: number;
  buyCount: number;
  sellCount: number;
}

export interface FootprintColumn {
  /** Bucket start, epoch ms. */
  start: number;
  /** Bucket end (exclusive), epoch ms. */
  end: number;
  levels: FootprintLevel[];
  buy: number;
  sell: number;
  delta: number;
  /** Highest total volume; ties go to the higher price. `null` when empty. */
  poc: number | null;
  /** Highest price with volume in the bucket. */
  high: number;
  /** Lowest price with volume in the bucket. */
  low: number;
  /** BidAsk max cell, VolumeProfile max row total, DeltaProfile max |delta|. */
  maxCluster: Record<ClusterKind, number>;
}

export interface FootprintOptions {
  bucketMs: number;
  /** Price step for binning, in price units (e.g. `0.5`). */
  step: number;
  /**
   * `false` (default) bins to the nearest multiple — footprints/OHLC.
   * `true` bins by side (sells floor, buys ceil) — ladder semantics.
   */
  sideRounding?: boolean;
}

function emptyColumn(start: number, bucketMs: number): FootprintColumn {
  return {
    start,
    end: start + bucketMs,
    levels: [],
    buy: 0,
    sell: 0,
    delta: 0,
    poc: null,
    high: 0,
    low: 0,
    maxCluster: { bidAsk: 0, volumeProfile: 0, deltaProfile: 0 },
  };
}

interface MutableLevel {
  ticks: number;
  buy: number;
  sell: number;
  buyCount: number;
  sellCount: number;
}

function finalizeColumn(column: FootprintColumn, step: number): FootprintColumn {
  const levels = column.levels.slice().sort((a, b) => a.price - b.price);
  column.levels = levels;
  let poc: number | null = null;
  let pocVolume = -1;
  let maxBidAsk = 0;
  let maxVolumeProfile = 0;
  let maxDeltaProfile = 0;
  for (const level of levels) {
    const total = level.buy + level.sell;
    // Highest total wins; equal totals go to the higher price, which is why
    // levels are sorted ascending and we use `>=` here.
    if (total > 0 && total >= pocVolume) {
      pocVolume = total;
      poc = level.price;
    }
    maxBidAsk = Math.max(maxBidAsk, level.buy, level.sell);
    maxVolumeProfile = Math.max(maxVolumeProfile, total);
    maxDeltaProfile = Math.max(maxDeltaProfile, Math.abs(level.buy - level.sell));
  }
  column.poc = poc;
  column.maxCluster = {
    bidAsk: maxBidAsk,
    volumeProfile: maxVolumeProfile,
    deltaProfile: maxDeltaProfile,
  };
  if (levels.length > 0) {
    column.low = levels[0].price;
    column.high = levels[levels.length - 1].price;
  }
  // Keep prices at the step's precision so callers never render 100.130000001.
  for (const level of levels) level.price = ticksToPrice(priceToTicks(level.price, step), step);
  return column;
}

/**
 * Bucket prints into footprint columns, ascending by bucket start.
 * Empty buckets are not synthesised: a gap stays a gap.
 */
export function buildFootprint(
  trades: readonly TradePrint[],
  options: FootprintOptions
): FootprintColumn[] {
  const { bucketMs, step } = options;
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) {
    throw new Error(`invalid bucket size: ${bucketMs}`);
  }
  const byBucket = new Map<number, Map<number, MutableLevel>>();

  for (const trade of trades) {
    if (!Number.isFinite(trade.price) || !Number.isFinite(trade.qty) || trade.qty <= 0) continue;
    const start = Math.floor(trade.time / bucketMs) * bucketMs;
    const price = options.sideRounding
      ? roundToStepSide(trade.price, trade.side, step)
      : roundToStepNearest(trade.price, step);
    const ticks = priceToTicks(price, step);
    let levels = byBucket.get(start);
    if (!levels) {
      levels = new Map();
      byBucket.set(start, levels);
    }
    let level = levels.get(ticks);
    if (!level) {
      level = { ticks, buy: 0, sell: 0, buyCount: 0, sellCount: 0 };
      levels.set(ticks, level);
    }
    if (trade.side === 'sell') {
      level.sell += trade.qty;
      level.sellCount += 1;
    } else {
      level.buy += trade.qty;
      level.buyCount += 1;
    }
  }

  const columns: FootprintColumn[] = [];
  for (const [start, levels] of [...byBucket.entries()].sort((a, b) => a[0] - b[0])) {
    const column = emptyColumn(start, bucketMs);
    for (const level of levels.values()) {
      column.levels.push({
        price: ticksToPrice(level.ticks, step),
        buy: level.buy,
        sell: level.sell,
        buyCount: level.buyCount,
        sellCount: level.sellCount,
      });
      column.buy += level.buy;
      column.sell += level.sell;
    }
    column.delta = column.buy - column.sell;
    columns.push(finalizeColumn(column, step));
  }
  return columns;
}

/**
 * Cell scale for drawing: how large a cell may grow, in `qty` units.
 * `visibleRange` normalises to the largest cell on screen, `datapoint` to the
 * candle's own largest cell, `hybrid` blends the two.
 */
export function clusterScale(
  visibleMax: number,
  ownMax: number,
  scaling: ClusterScaling
): number {
  switch (scaling.mode) {
    case 'visibleRange':
      return visibleMax > 0 ? visibleMax : 1;
    case 'datapoint':
      return ownMax > 0 ? ownMax : 1;
    case 'hybrid': {
      const weight = Math.min(1, Math.max(0, scaling.weight));
      const blended = visibleMax * weight + ownMax * (1 - weight);
      return blended > 0 ? blended : 1;
    }
  }
}

export interface ImbalanceMark {
  price: number;
  side: 'buy' | 'sell';
  /** Cell volume as a percentage of the diagonal opposite cell. */
  ratioPercent: number;
}

export interface ImbalanceOptions {
  /** e.g. 200 means "2× the diagonal". */
  thresholdPercent: number;
  ignoreZeros?: boolean;
}

/**
 * Diagonal footprint imbalance, the flowsurface rule: a sell cell is flagged
 * when it exceeds the buy cell one tick ABOVE it, a buy cell when it exceeds the
 * sell cell one tick BELOW. Adjacent levels in the same column are not compared.
 */
export function footprintImbalances(
  column: FootprintColumn,
  options: ImbalanceOptions
): ImbalanceMark[] {
  const threshold = Math.max(0, options.thresholdPercent);
  const ignoreZeros = options.ignoreZeros ?? true;
  const byPrice = new Map<number, FootprintLevel>();
  for (const level of column.levels) byPrice.set(level.price, level);
  const marks: ImbalanceMark[] = [];

  for (const level of column.levels) {
    if (ignoreZeros && level.sell === 0 && level.buy === 0) continue;
    if (level.sell > 0) {
      const abovePrice = nextLevel(column, level.price, 1);
      const buyAbove = abovePrice == null ? 0 : (byPrice.get(abovePrice)?.buy ?? 0);
      // A zero diagonal cannot form a ratio. With `ignoreZeros` (the default)
      // that is simply not an imbalance; without it, treat it as unbounded.
      if (buyAbove <= 0) {
        if (ignoreZeros) continue;
      }
      const ratio = buyAbove > 0 ? (level.sell / buyAbove) * 100 : Infinity;
      if (ratio > threshold) {
        marks.push({ price: level.price, side: 'sell', ratioPercent: ratio });
      }
    }
    if (level.buy > 0) {
      const belowPrice = nextLevel(column, level.price, -1);
      const sellBelow = belowPrice == null ? 0 : (byPrice.get(belowPrice)?.sell ?? 0);
      if (sellBelow <= 0) {
        if (ignoreZeros) continue;
      }
      const ratio = sellBelow > 0 ? (level.buy / sellBelow) * 100 : Infinity;
      if (ratio > threshold) {
        marks.push({ price: level.price, side: 'buy', ratioPercent: ratio });
      }
    }
  }
  return marks;
}

/** The actual neighbouring level price in the column, or `null` at an edge. */
function nextLevel(column: FootprintColumn, price: number, direction: 1 | -1): number | null {
  let best: number | null = null;
  for (const level of column.levels) {
    if (direction === 1 ? level.price > price : level.price < price) {
      if (best === null || Math.abs(level.price - price) < Math.abs(best - price)) {
        best = level.price;
      }
    }
  }
  return best;
}
