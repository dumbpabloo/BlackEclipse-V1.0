// ── Orderflow: volume profile, value area and naked POC ──────────────────────
// A profile is a derived view over prints, never stored data: the same trade
// set can produce a visible-range, session or anchored profile with no
// re-download. POC ties go to the higher price and the value area expands from
// the POC to the larger adjacent pair, both as in flowsurface
// (docs/charting-and-orderflow.md §2.4, §2.8).

import {
  priceToTicks,
  roundToStepNearest,
  roundToStepSide,
  ticksToPrice,
  type TradePrint,
} from './units';

export interface ProfileLevel {
  price: number;
  buy: number;
  sell: number;
  total: number;
}

export interface ValueArea {
  /** Value-area low / high prices. */
  val: number;
  vah: number;
  /** Total volume inside the area and the requested percentage. */
  volume: number;
  targetPercent: number;
}

export interface VolumeProfile {
  levels: ProfileLevel[];
  buy: number;
  sell: number;
  total: number;
  poc: number | null;
  valueArea: ValueArea | null;
}

export interface ProfileOptions {
  step: number;
  /** Inclusive lower time bound, epoch ms. */
  from?: number;
  /** Inclusive upper time bound, epoch ms. */
  to?: number;
  /** Defaults to 70 — the market-profile convention. */
  valueAreaPercent?: number;
  sideRounding?: boolean;
}

const DEFAULT_VALUE_AREA_PERCENT = 70;

/** Volume profile over the given prints, ascending by price. */
export function volumeProfile(
  trades: readonly TradePrint[],
  options: ProfileOptions
): VolumeProfile {
  const { step } = options;
  const targetPercent = Math.min(
    100,
    Math.max(0, options.valueAreaPercent ?? DEFAULT_VALUE_AREA_PERCENT)
  );
  const rows = new Map<number, { buy: number; sell: number }>();

  for (const trade of trades) {
    if (!Number.isFinite(trade.price) || !Number.isFinite(trade.qty) || trade.qty <= 0) continue;
    if (options.from != null && trade.time < options.from) continue;
    if (options.to != null && trade.time > options.to) continue;
    const price = options.sideRounding
      ? roundToStepSide(trade.price, trade.side, step)
      : roundToStepNearest(trade.price, step);
    const ticks = priceToTicks(price, step);
    const row = rows.get(ticks) ?? { buy: 0, sell: 0 };
    if (trade.side === 'sell') row.sell += trade.qty;
    else row.buy += trade.qty;
    rows.set(ticks, row);
  }

  const levels: ProfileLevel[] = [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ticks, row]) => ({
      price: ticksToPrice(ticks, step),
      buy: row.buy,
      sell: row.sell,
      total: row.buy + row.sell,
    }));

  let buy = 0;
  let sell = 0;
  let poc: number | null = null;
  let pocIndex = -1;
  let pocVolume = -1;
  levels.forEach((level, index) => {
    buy += level.buy;
    sell += level.sell;
    if (level.total > 0 && level.total >= pocVolume) {
      pocVolume = level.total;
      poc = level.price;
      pocIndex = index;
    }
  });
  const total = buy + sell;

  return {
    levels,
    buy,
    sell,
    total,
    poc,
    valueArea: valueAreaFor(levels, pocIndex, total, targetPercent),
  };
}

/**
 * Expand from the POC to the larger of the two adjacent PAIRS until the target
 * volume is covered. Each step adds ONLY the new rows above/below (the POC row
 * is already counted). Ties go to the upper pair, so the result is determined.
 */
function valueAreaFor(
  levels: readonly ProfileLevel[],
  pocIndex: number,
  total: number,
  targetPercent: number
): ValueArea | null {
  if (pocIndex < 0 || total <= 0) return null;
  const target = (total * targetPercent) / 100;
  let low = pocIndex;
  let high = pocIndex;
  let covered = levels[pocIndex].total;

  while (covered < target && (low > 0 || high < levels.length - 1)) {
    const above = pairAbove(levels, high);
    const below = pairBelow(levels, low);
    if (above === 0 && below === 0) break;
    if (above >= below) {
      high = Math.min(levels.length - 1, high + 2);
      covered += above;
    } else {
      low = Math.max(0, low - 2);
      covered += below;
    }
  }

  return {
    val: levels[low].price,
    vah: levels[high].price,
    volume: covered,
    targetPercent,
  };
}

/** Volume in the next two rows above `high`. */
function pairAbove(levels: readonly ProfileLevel[], high: number): number {
  let sum = 0;
  if (high + 1 < levels.length) sum += levels[high + 1].total;
  if (high + 2 < levels.length) sum += levels[high + 2].total;
  return sum;
}

/** Volume in the next two rows below `low`. */
function pairBelow(levels: readonly ProfileLevel[], low: number): number {
  let sum = 0;
  if (low - 1 >= 0) sum += levels[low - 1].total;
  if (low - 2 >= 0) sum += levels[low - 2].total;
  return sum;
}

// ── Naked POC ────────────────────────────────────────────────────────────────

/** One profile's price range and its POC, as produced by a footprint column. */
export interface ProfileRange {
  /** Profile start, epoch ms. */
  start: number;
  high: number;
  low: number;
  poc: number | null;
}

export interface PocLine {
  price: number;
  /** Profile start that created the line. */
  from: number;
  /** Profile start that traded through it; `null` while it is still naked. */
  to: number | null;
  status: 'naked' | 'filled';
}

/**
 * Track naked POCs across consecutive profiles.
 *
 * A POC is filled when a LATER profile's high/low range covers its price; it
 * stays naked (and extends to the right edge) otherwise. The most recent
 * profile's POC is naked by construction, because no later profile exists yet.
 * This is flowsurface's `PocLineTracker` lifecycle, minus the incremental cache.
 */
export function trackNakedPocs(profiles: readonly ProfileRange[]): PocLine[] {
  const ordered = profiles.slice().sort((a, b) => a.start - b.start);
  const lines: PocLine[] = [];

  for (const profile of ordered) {
    if (profile.poc == null) continue;
    for (const line of lines) {
      if (line.status !== 'naked') continue;
      if (line.from >= profile.start) continue;
      if (profile.low <= line.price && line.price <= profile.high) {
        line.status = 'filled';
        line.to = profile.start;
      }
    }
    lines.push({ price: profile.poc, from: profile.start, to: null, status: 'naked' });
  }

  return lines;
}

/** Convenience: profile ranges straight from footprint columns. */
export function profileRanges(
  columns: readonly { start: number; high: number; low: number; poc: number | null }[]
): ProfileRange[] {
  return columns.map((column) => ({
    start: column.start,
    high: column.high,
    low: column.low,
    poc: column.poc,
  }));
}

export interface ProfileNodes {
  /** High-volume nodes: levels at/above `highRatio` of the peak volume. */
  hvn: ProfileLevel[];
  /** Low-volume nodes: levels in the bottom `lowRatio` band of traded volume. */
  lvn: ProfileLevel[];
}

/**
 * Split profile rows into HVN and LVN sets. HVN marks acceptance shelves;
 * LVN marks rejection valleys between them. Pure and deterministic.
 */
export function profileNodes(
  levels: readonly ProfileLevel[],
  highRatio = 0.7,
  lowRatio = 0.3
): ProfileNodes {
  const traded = levels.filter((level) => level.total > 0);
  if (traded.length === 0) return { hvn: [], lvn: [] };
  const totals = traded.map((level) => level.total);
  const max = Math.max(...totals);
  const min = Math.min(...totals);
  const highCut = max * Math.min(1, Math.max(0.05, highRatio));
  const lowCut = min + (max - min) * Math.min(1, Math.max(0, lowRatio));
  return {
    hvn: traded.filter((level) => level.total >= highCut),
    lvn: traded.filter((level) => level.total <= lowCut && level.total < highCut),
  };
}
