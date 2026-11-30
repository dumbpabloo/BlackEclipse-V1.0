// ── Canvas chart: visible-range volume profile ──────────────────────────────
// A profile built from CANDLE volume (the approximation flowsurface documents
// for candle-based studies): each bar's volume is spread evenly across its
// low..high, and split buy/sell by the bar's direction. It is labelled
// "candles" in the UI because only trades can produce an exact profile. The
// value-area rule is the same one used by the trade profile.

import type { PriceBar } from '@/lib/chart/types';
import { niceStep } from './scales';

export interface ProfileLevel {
  price: number;
  buy: number;
  sell: number;
  total: number;
}

export interface CandleVolumeProfile {
  levels: ProfileLevel[];
  poc: number | null;
  vah: number | null;
  val: number | null;
  /** Volume inside the value area. */
  valueAreaVolume: number;
  totalVolume: number;
  step: number;
  /** Always true: this is not a trade print profile. */
  derived: true;
}

export interface CandleProfileOptions {
  /** Explicit price step; otherwise derived from the visible range/height. */
  step?: number;
  /** Target number of rows (default 60). */
  bins?: number;
  valueAreaPercent?: number;
}

/**
 * Build the visible-range profile from bars `[first..last]`.
 * Returns null when there is no price range to bin.
 */
export function buildCandleVolumeProfile(
  bars: PriceBar[],
  first: number,
  last: number,
  options: CandleProfileOptions = {}
): CandleVolumeProfile | null {
  if (bars.length === 0 || last < first) return null;
  let min = Infinity;
  let max = -Infinity;
  for (let i = first; i <= last; i++) {
    const bar = bars[i];
    if (!bar) continue;
    min = Math.min(min, bar.low ?? bar.close);
    max = Math.max(max, bar.high ?? bar.close);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;

  const bins = Math.max(10, Math.min(200, Math.round(options.bins ?? 60)));
  const step = options.step && options.step > 0 ? options.step : niceStep((max - min) / bins);
  const rows = new Map<number, { buy: number; sell: number }>();
  let distributed = 0;

  for (let i = first; i <= last; i++) {
    const bar = bars[i];
    if (!bar || bar.volume == null || bar.volume <= 0) continue;
    const low = Math.min(bar.low ?? bar.close, bar.high ?? bar.close);
    const high = Math.max(bar.low ?? bar.close, bar.high ?? bar.close);
    const startBin = Math.floor(low / step);
    const endBin = Math.max(startBin, Math.floor(high / step));
    const count = endBin - startBin + 1;
    const share = bar.volume / count;
    const buy = bar.close >= (bar.open ?? bar.close);
    for (let bin = startBin; bin <= endBin; bin++) {
      const row = rows.get(bin) ?? { buy: 0, sell: 0 };
      if (buy) row.buy += share;
      else row.sell += share;
      rows.set(bin, row);
      distributed += share;
    }
  }
  if (rows.size === 0) return null;

  const levels: ProfileLevel[] = [...rows.entries()]
    .map(([bin, row]) => ({
      price: bin * step,
      buy: row.buy,
      sell: row.sell,
      total: row.buy + row.sell,
    }))
    .sort((a, b) => a.price - b.price);

  let poc: number | null = null;
  let pocIndex = -1;
  let pocVolume = -1;
  levels.forEach((level, index) => {
    // Highest total wins; ties go to the higher price.
    if (level.total > 0 && level.total >= pocVolume) {
      pocVolume = level.total;
      poc = level.price;
      pocIndex = index;
    }
  });
  if (pocIndex < 0) return null;

  const valueArea = expandValueArea(
    levels,
    pocIndex,
    distributed,
    options.valueAreaPercent ?? 70
  );

  return {
    levels,
    poc,
    vah: valueArea.high,
    val: valueArea.low,
    valueAreaVolume: valueArea.volume,
    totalVolume: distributed,
    step,
    derived: true,
  };
}

/** Expand from the POC to the larger adjacent pair, adding only new rows. */
function expandValueArea(
  levels: ProfileLevel[],
  pocIndex: number,
  total: number,
  targetPercent: number
): { low: number | null; high: number | null; volume: number } {
  const target = (total * Math.min(100, Math.max(0, targetPercent))) / 100;
  let low = pocIndex;
  let high = pocIndex;
  let covered = levels[pocIndex].total;
  const pairAbove = (index: number) =>
    (levels[index + 1]?.total ?? 0) + (levels[index + 2]?.total ?? 0);
  const pairBelow = (index: number) =>
    (levels[index - 1]?.total ?? 0) + (levels[index - 2]?.total ?? 0);

  while (covered < target && (low > 0 || high < levels.length - 1)) {
    const above = pairAbove(high);
    const below = pairBelow(low);
    if (above === 0 && below === 0) break;
    if (above >= below) {
      high = Math.min(levels.length - 1, high + 2);
      covered += above;
    } else {
      low = Math.max(0, low - 2);
      covered += below;
    }
  }
  return { low: levels[low].price, high: levels[high].price, volume: covered };
}
