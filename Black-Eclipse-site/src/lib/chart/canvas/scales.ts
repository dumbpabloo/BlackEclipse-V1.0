// ── Canvas chart: price scale ─────────────────────────────────────────────────
// Pure price-axis maths for the canvas engine: a "nice" tick step, the visible
// domain (linear, log or percent-from-base), and value formatting at the
// instrument's own precision. No DOM, no canvas.

export type PriceScaleMode = 'linear' | 'log' | 'percent';

export interface PriceDomain {
  min: number;
  max: number;
  mode: PriceScaleMode;
  /** Percent mode: the close of the first visible bar. */
  base?: number;
}

export interface PriceTick {
  value: number;
  /** Domain position 0 (top) .. 1 (bottom). */
  position: number;
  label: string;
}

const NICE_STEPS = [1, 2, 2.5, 5, 10];

/** A rounded step ≥ `raw`, built from 1/2/2.5/5 × 10^k. */
export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const power = Math.floor(Math.log10(raw));
  const base = 10 ** power;
  const scaled = raw / base;
  const step = NICE_STEPS.find((candidate) => scaled <= candidate) ?? 10;
  return step * base;
}

/** Decimal places a price step needs (0.01 → 2, 0.25 → 2, 5 → 0). */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const text = String(step);
  if (text.includes('e-')) return Math.min(12, Number(text.split('e-')[1]) || 0);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : Math.min(12, text.length - dot - 1);
}

/** Compact price text at the step's precision. */
export function formatPrice(value: number, step: number): string {
  if (!Number.isFinite(value)) return '—';
  const decimals = stepDecimals(step);
  if (Math.abs(value) >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (Math.abs(value) >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  return value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Compact quantity/volume text. */
export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return abs >= 1 ? value.toFixed(1) : value.toFixed(3);
}

/**
 * The value a domain maps to at position `t` (0 = top, 1 = bottom).
 * Log clamps non-positive values to the domain floor; percent is linear in the
 * rebased value, which is what a percent axis displays.
 */
export function positionToValue(domain: PriceDomain, t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  if (domain.mode === 'log') {
    const min = Math.max(domain.min, Number.MIN_VALUE);
    const max = Math.max(domain.max, min * (1 + 1e-9));
    return Math.exp(Math.log(max) + (Math.log(min) - Math.log(max)) * clamped);
  }
  if (domain.mode === 'percent' && domain.base) {
    const low = percentValue(domain.min, domain.base);
    const high = percentValue(domain.max, domain.base);
    return domain.base * (1 + (high + (low - high) * clamped) / 100);
  }
  return domain.max + (domain.min - domain.max) * clamped;
}

/** Value → 0..1 position (top..bottom). */
export function valueToPosition(domain: PriceDomain, value: number): number {
  const span = domain.max - domain.min;
  if (domain.mode === 'log') {
    const min = Math.max(domain.min, Number.MIN_VALUE);
    const v = Math.max(value, min);
    const range = Math.log(domain.max || min) - Math.log(min);
    if (!Number.isFinite(range) || Math.abs(range) < 1e-12) return 0.5;
    return (Math.log(domain.max) - Math.log(v)) / range;
  }
  if (domain.mode === 'percent' && domain.base) {
    const low = percentValue(domain.min, domain.base);
    const high = percentValue(domain.max, domain.base);
    const current = percentValue(value, domain.base);
    if (Math.abs(high - low) < 1e-12) return 0.5;
    return (high - current) / (high - low);
  }
  if (!Number.isFinite(span) || Math.abs(span) < 1e-12) return 0.5;
  return (domain.max - value) / span;
}

export function percentValue(value: number, base: number): number {
  if (!base) return 0;
  return (value / base - 1) * 100;
}

/** Price ticks for the domain, top→bottom, with labels at the step precision. */
export function priceTicks(domain: PriceDomain, targetTicks = 6): PriceTick[] {
  const ticks: PriceTick[] = [];
  if (!Number.isFinite(domain.min) || !Number.isFinite(domain.max) || domain.max <= domain.min) {
    return ticks;
  }
  if (domain.mode === 'percent' && domain.base) {
    const low = percentValue(domain.min, domain.base);
    const high = percentValue(domain.max, domain.base);
    const step = niceStep((high - low) / Math.max(2, targetTicks));
    const first = Math.ceil(low / step) * step;
    for (let value = first; value <= high + step * 1e-6; value += step) {
      // Percent labels are percentages, not prices.
      const position = 1 - (value - low) / (high - low);
      ticks.push({ value, position, label: `${value > 0 ? '+' : ''}${value.toFixed(2)}%` });
    }
    return ticks;
  }
  if (domain.mode === 'log') {
    const min = Math.max(domain.min, Number.MIN_VALUE);
    const step = niceStep((Math.log10(domain.max) - Math.log10(min)) / Math.max(2, targetTicks));
    const first = Math.ceil(Math.log10(min) / step) * step;
    for (let exponent = first; exponent <= Math.log10(domain.max) + 1e-9; exponent += step) {
      const value = 10 ** exponent;
      ticks.push({
        value,
        position: valueToPosition(domain, value),
        label: formatPrice(value, value * 0.01),
      });
    }
    return ticks.reverse();
  }
  const step = niceStep((domain.max - domain.min) / Math.max(2, targetTicks));
  const first = Math.ceil(domain.min / step) * step;
  for (let value = first; value <= domain.max + step * 1e-6; value += step) {
    ticks.push({
      value,
      position: valueToPosition(domain, value),
      label: formatPrice(value, step),
    });
  }
  return ticks;
}

/** Pad a raw min/max so the extremes never touch the pane edges. */
export function paddedDomain(min: number, max: number, padFraction = 0.06): { min: number; max: number } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  if (max <= min) {
    const delta = Math.max(Math.abs(min) * 0.001, 0.5);
    return { min: min - delta, max: max + delta };
  }
  const pad = (max - min) * padFraction;
  return { min: min - pad, max: max + pad };
}
