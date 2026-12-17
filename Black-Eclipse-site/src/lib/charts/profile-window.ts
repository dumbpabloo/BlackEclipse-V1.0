// Profile / TPO time-window scoping for the Charts page.
//
// A volume profile or TPO is derived over a trade window:
//   visible  — prints inside the current chart's visible bar range
//   session  — prints since the current UTC day open
//   anchored — prints since the first loaded bar (anchored to the data start)
// Pure so the page and tests agree on the exact window boundaries.

import type { PriceBar } from '@/lib/chart/types';
import type { StoredTrade } from '@/lib/orderflow/footprints';

export type ProfileWindowMode = 'visible' | 'session' | 'anchored';

export interface ProfileWindowOptions {
  mode: ProfileWindowMode;
  bars: readonly PriceBar[];
  /** Bars currently in view (engine viewport readout). */
  visibleBars?: number | null;
  /** Override "now" for deterministic tests. */
  now?: number;
}

function barTime(bar: PriceBar | undefined): number {
  if (!bar) return Number.NaN;
  if (typeof bar.time === 'number' && Number.isFinite(bar.time)) return bar.time;
  if (!bar.date) return Number.NaN;
  return Date.parse(bar.date.includes('T') ? bar.date : `${bar.date}T00:00:00Z`);
}

/** Inclusive lower time bound (epoch ms) for the chosen profile window. */
export function profileWindowStart(options: ProfileWindowOptions): number {
  const { mode, bars } = options;
  if (mode === 'session') {
    const now = options.now ?? Date.now();
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  if (mode === 'anchored') {
    return bars.length ? barTime(bars[0]) : Number.NaN;
  }
  // visible: start at the oldest visible bar.
  if (!bars.length) return Number.NaN;
  const count = Math.max(1, Math.round(options.visibleBars ?? 90));
  const startIdx = Math.max(0, bars.length - count);
  return barTime(bars[startIdx]);
}

/** Filter prints to the chosen profile window. Non-finite bounds keep all. */
export function filterProfilePrints(
  prints: readonly StoredTrade[],
  options: ProfileWindowOptions
): StoredTrade[] {
  const from = profileWindowStart(options);
  if (!Number.isFinite(from)) return [...prints];
  return prints.filter((trade) => Number.isFinite(trade.ts) && trade.ts >= from);
}

/** TPO period options in minutes. */
export const TPO_PERIODS = [15, 30, 60, 120] as const;

export function nextTpoPeriod(current: number): number {
  const idx = TPO_PERIODS.indexOf(current as (typeof TPO_PERIODS)[number]);
  return TPO_PERIODS[(idx + 1) % TPO_PERIODS.length];
}

export function tpoPeriodLabel(minutes: number): string {
  return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
}
