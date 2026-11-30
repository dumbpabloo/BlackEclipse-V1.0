// ── Orderflow: tick-safe price arithmetic ────────────────────────────────────
// Every orderflow value (footprint bin, POC, profile row) must round the same
// way, or two panels disagree by one tick. Prices are converted to an integer
// tick index once, at the edge, and every derived value stays in tick space.
// This mirrors flowsurface's `Price`/`PriceStep` fixed-point units (see
// docs/charting-and-orderflow.md §2.2).

export type TradeSide = 'buy' | 'sell';

/** One executed print, as delivered by a venue's public trade stream. */
export interface TradePrint {
  /** Exchange trade time, epoch ms. */
  time: number;
  /** Raw traded price. */
  price: number;
  /** Base-asset quantity. */
  qty: number;
  /** Taker side: the side the aggressor lifted. */
  side: TradeSide;
}

/** Decimal places of a price step (`0.01` → 2, `1e-8` → 8, `1` → 0). */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) {
    throw new Error(`invalid price step: ${step}`);
  }
  const text = step.toString();
  const exp = text.includes('e-') ? Number(text.split('e-')[1]) : 0;
  if (exp > 0) return exp;
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

function roundDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Integer tick index for a price. */
export function priceToTicks(price: number, step: number): number {
  return Math.round(price / step);
}

/** Price for a tick index, rounded to the step's own precision. */
export function ticksToPrice(ticks: number, step: number): number {
  return roundDecimals(ticks * step, stepDecimals(step));
}

/** Nearest step multiple. A tie rounds up (flowsurface: footprint/OHLC binning). */
export function roundToStepNearest(price: number, step: number): number {
  return ticksToPrice(priceToTicks(price, step), step);
}

/**
 * Side-aware step multiple (flowsurface: ladder binning).
 * A sell is floored, a buy is ceiled, so a print sits on the level it
 * aggressed against. This deliberately introduces side bias at bin edges and
 * must not be used for footprints/OHLC.
 */
export function roundToStepSide(price: number, side: TradeSide, step: number): number {
  const raw = price / step;
  const ticks = side === 'sell' ? Math.floor(raw) : Math.ceil(raw);
  return ticksToPrice(ticks, step);
}

/** Ticks between two prices, at the given step. */
export function tickDistance(from: number, to: number, step: number): number {
  return priceToTicks(to, step) - priceToTicks(from, step);
}
