// Additional classic-indicator math: the second half of the LSE catalogue.
// Split from math.ts to keep each module small; imports shared primitives.

import type { PriceBar } from '@/lib/chart/types';
import { ema, sma, rma, atr, rsi, stdev, forceIndex } from './math';

// ── Remaining LSE catalogue helpers ────────────────────────────────────────

export function t3(values: number[], period = 5, vfactor = 0.7): (number | null)[] {
  const es: (number | null)[][] = [];
  let cur: (number | null)[] = values.map((v) => v);
  for (let n = 1; n <= 6; n++) {
    const validIdx: number[] = [];
    const vals: number[] = [];
    for (let i = 0; i < cur.length; i++) {
      if (cur[i] != null) { validIdx.push(i); vals.push(cur[i] as number); }
    }
    const e = ema(vals, period);
    const aligned: (number | null)[] = new Array(values.length).fill(null);
    for (let i = 0; i < e.length; i++) if (e[i] != null) aligned[validIdx[i]] = e[i];
    es.push(aligned);
    cur = aligned;
  }
  const a = vfactor;
  const c1 = -(a ** 3);
  const c2 = 3 * a ** 2 + 3 * a ** 3;
  const c3 = -6 * a ** 2 - 3 * a - 3 * a ** 3;
  const c4 = 1 + 3 * a + 3 * a ** 2 + a ** 3;
  return values.map((_, i) => {
    const e3 = es[2][i], e4 = es[3][i], e5 = es[4][i], e6 = es[5][i];
    if (e3 == null || e4 == null || e5 == null || e6 == null) return null;
    return c1 * e6 + c2 * e5 + c3 * e4 + c4 * e3;
  });
}

export function linearRegression(values: number[], period = 14): {
  line: (number | null)[]; slope: (number | null)[];
} {
  const line: (number | null)[] = new Array(values.length).fill(null);
  const slope: (number | null)[] = new Array(values.length).fill(null);
  const sumX = (period * (period - 1)) / 2;
  const sumX2 = ((period - 1) * period * (2 * period - 1)) / 6;
  const denom = period * sumX2 - sumX * sumX;
  for (let i = period - 1; i < values.length; i++) {
    let sumY = 0, sumXY = 0;
    for (let j = 0; j < period; j++) {
      const y = values[i - period + 1 + j];
      sumY += y;
      sumXY += j * y;
    }
    const s = denom !== 0 ? (period * sumXY - sumX * sumY) / denom : 0;
    const intercept = (sumY - s * sumX) / period;
    slope[i] = s;
    line[i] = intercept + s * (period - 1);
  }
  return { line, slope };
}

export function mcgInley(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length === 0) return out;
  let prev = values[0];
  out[0] = prev;
  for (let i = 1; i < values.length; i++) {
    const ratio = prev !== 0 ? values[i] / prev : 1;
    const denom = period * (ratio ** 4);
    prev = denom !== 0 ? prev + (values[i] - prev) / denom : values[i];
    out[i] = Number.isFinite(prev) ? prev : values[i];
  }
  return out;
}

export function natr(candles: PriceBar[], period = 14): (number | null)[] {
  const a = atr(candles, period);
  return a.map((v, i) => (v != null && candles[i].close !== 0 ? (v / candles[i].close) * 100 : null));
}

export function accelerationBands(candles: PriceBar[], period = 20, factor = 4): {
  upper: (number | null)[]; mid: (number | null)[]; lower: (number | null)[];
} {
  const upperRaw = candles.map((c) => {
    const high = c.high ?? c.close, low = c.low ?? c.close;
    return high * (1 + factor * (high - low) / (high + low || 1));
  });
  const lowerRaw = candles.map((c) => {
    const high = c.high ?? c.close, low = c.low ?? c.close;
    return low * (1 - factor * (high - low) / (high + low || 1));
  });
  const upper = sma(upperRaw, period);
  const lower = sma(lowerRaw, period);
  const mid = sma(candles.map((c) => c.close), period);
  return { upper, mid, lower };
}

function smmaMedian(candles: PriceBar[], period: number, shift: number): (number | null)[] {
  const med = candles.map((c) => ((c.high ?? c.close) + (c.low ?? c.close)) / 2);
  const raw = rma(med, period);
  const out: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = 0; i < candles.length; i++) {
    const src = i - shift;
    if (src >= 0) out[i] = raw[src];
  }
  return out;
}

export function alligator(candles: PriceBar[]): {
  jaw: (number | null)[]; teeth: (number | null)[]; lips: (number | null)[];
} {
  return {
    jaw: smmaMedian(candles, 13, 8),
    teeth: smmaMedian(candles, 8, 5),
    lips: smmaMedian(candles, 5, 3),
  };
}

export function gator(candles: PriceBar[]): { upper: (number | null)[]; lower: (number | null)[] } {
  const { jaw, teeth, lips } = alligator(candles);
  return {
    upper: jaw.map((v, i) => (v != null && teeth[i] != null ? v - (teeth[i] as number) : null)),
    lower: teeth.map((v, i) => (v != null && lips[i] != null ? v - (lips[i] as number) : null)),
  };
}

export function chandelierExit(candles: PriceBar[], period = 22, mult = 3): {
  long: (number | null)[]; short: (number | null)[];
} {
  const a = atr(candles, period);
  const long: (number | null)[] = new Array(candles.length).fill(null);
  const short: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hh = Math.max(hh, candles[j].high ?? candles[j].close);
      ll = Math.min(ll, candles[j].low ?? candles[j].close);
    }
    if (a[i] != null) {
      long[i] = hh - mult * (a[i] as number);
      short[i] = ll + mult * (a[i] as number);
    }
  }
  return { long, short };
}

export function chandeKrollStop(candles: PriceBar[], period = 10, mult = 3): {
  long: (number | null)[]; short: (number | null)[];
} {
  const a = atr(candles, period);
  const firstLong: (number | null)[] = new Array(candles.length).fill(null);
  const firstShort: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hh = Math.max(hh, candles[j].high ?? candles[j].close);
      ll = Math.min(ll, candles[j].low ?? candles[j].close);
    }
    if (a[i] != null) {
      firstLong[i] = hh - mult * (a[i] as number);
      firstShort[i] = ll + mult * (a[i] as number);
    }
  }
  const long = sma(firstLong.map((v) => v ?? 0), period).map((v, i) => (firstLong[i] == null ? null : v));
  const short = sma(firstShort.map((v) => v ?? 0), period).map((v, i) => (firstShort[i] == null ? null : v));
  return { long, short };
}

export function connorsRsi(candles: PriceBar[], rsiPeriod = 3, streakPeriod = 2, pctPeriod = 100): (number | null)[] {
  const closesV = candles.map((c) => c.close);
  const r = rsi(closesV, rsiPeriod);
  const streak: number[] = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) {
    const diff = closesV[i] - closesV[i - 1];
    if (diff > 0) streak[i] = streak[i - 1] > 0 ? streak[i - 1] + 1 : 1;
    else if (diff < 0) streak[i] = streak[i - 1] < 0 ? streak[i - 1] - 1 : -1;
    else streak[i] = 0;
  }
  const streakRsi = rsi(streak, streakPeriod);
  const pctRank: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = pctPeriod; i < candles.length; i++) {
    const window = closesV.slice(i - pctPeriod, i);
    const below = window.filter((v) => v < closesV[i]).length;
    pctRank[i] = (below / pctPeriod) * 100;
  }
  return candles.map((_, i) => {
    if (r[i] == null || streakRsi[i] == null || pctRank[i] == null) return null;
    return ((r[i] as number) + (streakRsi[i] as number) + (pctRank[i] as number)) / 3;
  });
}

export function rollingCorrelation(a: number[], b: number[], period = 20): (number | null)[] {
  const out: (number | null)[] = new Array(a.length).fill(null);
  for (let i = period - 1; i < a.length; i++) {
    let sa = 0, sb = 0;
    for (let j = i - period + 1; j <= i; j++) { sa += a[j]; sb += b[j]; }
    const ma = sa / period, mb = sb / period;
    let cov = 0, va = 0, vb = 0;
    for (let j = i - period + 1; j <= i; j++) {
      cov += (a[j] - ma) * (b[j] - mb);
      va += (a[j] - ma) ** 2;
      vb += (b[j] - mb) ** 2;
    }
    out[i] = va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
  }
  return out;
}

export function envelopes(values: number[], period = 20, pct = 10): {
  upper: (number | null)[]; mid: (number | null)[]; lower: (number | null)[];
} {
  const mid = sma(values, period);
  return {
    mid,
    upper: mid.map((v) => (v == null ? null : v * (1 + pct / 100))),
    lower: mid.map((v) => (v == null ? null : v * (1 - pct / 100))),
  };
}

export function priceChannel(candles: PriceBar[], period = 20): {
  upper: (number | null)[]; lower: (number | null)[];
} {
  const upper: (number | null)[] = new Array(candles.length).fill(null);
  const lower: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period; j < i; j++) {
      hi = Math.max(hi, candles[j].high ?? candles[j].close);
      lo = Math.min(lo, candles[j].low ?? candles[j].close);
    }
    upper[i] = hi;
    lower[i] = lo;
  }
  return { upper, lower };
}

export function fractals(candles: PriceBar[]): { highs: (number | null)[]; lows: (number | null)[] } {
  const highs: (number | null)[] = new Array(candles.length).fill(null);
  const lows: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = 2; i < candles.length - 2; i++) {
    const h = candles[i].high ?? candles[i].close;
    const l = candles[i].low ?? candles[i].close;
    const isHigh = [-2, -1, 1, 2].every((d) => h >= (candles[i + d].high ?? candles[i + d].close));
    const isLow = [-2, -1, 1, 2].every((d) => l <= (candles[i + d].low ?? candles[i + d].close));
    if (isHigh) highs[i] = h;
    if (isLow) lows[i] = l;
  }
  return { highs, lows };
}

export function histVolatility(candles: PriceBar[], period = 20, annual = 252): (number | null)[] {
  const closesV = candles.map((c) => c.close);
  const logRet = closesV.map((v, i) => (i > 0 && closesV[i - 1] > 0 && v > 0 ? Math.log(v / closesV[i - 1]) : 0));
  const sd = stdev(logRet, period);
  return sd.map((v) => (v == null ? null : v * Math.sqrt(annual) * 100));
}

export function klinger(candles: PriceBar[], fast = 34, slow = 55): {
  line: (number | null)[]; signal: (number | null)[];
} {
  const vf: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) { vf.push(0); continue; }
    const prev = candles[i - 1];
    const hlc = c.high != null && c.low != null ? c.high + c.low + c.close : c.close * 3;
    const prevHlc = prev.high != null && prev.low != null ? prev.high + prev.low + prev.close : prev.close * 3;
    const trend = hlc > prevHlc ? 1 : hlc < prevHlc ? -1 : 0;
    const dm = (c.high ?? c.close) - (c.low ?? c.close);
    const cm = Math.abs((c.high ?? c.close) + (c.low ?? c.close) / 2 - ((prev.high ?? prev.close) + (prev.low ?? prev.close)) / 2);
    const vol = c.volume ?? 0;
    vf.push(vol * trend * (dm + cm || 1));
  }
  const fastE = ema(vf, fast);
  const slowE = ema(vf, slow);
  const line = vf.map((_, i) => (fastE[i] != null && slowE[i] != null ? (fastE[i] as number) - (slowE[i] as number) : null));
  const valid = line.filter((v): v is number => v != null);
  const sig = ema(valid, 13);
  const signal: (number | null)[] = new Array(candles.length).fill(null);
  const start = candles.length - sig.length;
  for (let i = 0; i < sig.length; i++) signal[start + i] = sig[i];
  return { line, signal };
}

export function psychologicalLine(values: number[], period = 12): (number | null)[] {
  return values.map((_, i) => {
    if (i < period) return null;
    let up = 0;
    for (let j = i - period + 1; j <= i; j++) if (values[j] > values[j - 1]) up++;
    return (up / period) * 100;
  });
}

export function qstick(candles: PriceBar[], period = 10): (number | null)[] {
  return sma(candles.map((c) => c.close - (c.open ?? c.close)), period);
}

export function twiggsMoneyFlow(candles: PriceBar[], period = 21): (number | null)[] {
  const ad = candles.map((c) => {
    const high = c.high ?? c.close, low = c.low ?? c.close;
    const trueHigh = Math.max(high, c.close);
    const trueLow = Math.min(low, c.close);
    const range = trueHigh - trueLow;
    const mfv = range === 0 ? 0 : ((c.close - trueLow) - (trueHigh - c.close)) / range * (c.volume ?? 0);
    return mfv;
  });
  const adv = ema(ad, period);
  const av = ema(candles.map((c) => c.volume ?? 0), period);
  return adv.map((v, i) => (v != null && av[i] != null && av[i] !== 0 ? v / (av[i] as number) : null));
}

export function ulcerIndex(candles: PriceBar[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    let maxClose = -Infinity;
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      maxClose = Math.max(maxClose, candles[j].close);
      const dd = maxClose > 0 ? ((candles[j].close - maxClose) / maxClose) * 100 : 0;
      sumSq += dd * dd;
    }
    out[i] = Math.sqrt(sumSq / period);
  }
  return out;
}

export function zigzag(candles: PriceBar[], deviationPct = 5): number[] {
  const out: number[] = new Array(candles.length).fill(null as unknown as number);
  const pct = deviationPct / 100;
  if (candles.length === 0) return out;
  let lastPivot = candles[0].close;
  let lastIdx = 0;
  let direction = 0;
  for (let i = 1; i < candles.length; i++) {
    const price = candles[i].close;
    if (direction === 0) {
      if (price >= lastPivot * (1 + pct)) { direction = 1; out[lastIdx] = lastPivot; lastPivot = price; lastIdx = i; }
      else if (price <= lastPivot * (1 - pct)) { direction = -1; out[lastIdx] = lastPivot; lastPivot = price; lastIdx = i; }
    } else if (direction === 1) {
      if (price > lastPivot) { lastPivot = price; lastIdx = i; }
      else if (price <= lastPivot * (1 - pct)) { out[lastIdx] = lastPivot; direction = -1; lastPivot = price; lastIdx = i; }
    } else {
      if (price < lastPivot) { lastPivot = price; lastIdx = i; }
      else if (price >= lastPivot * (1 + pct)) { out[lastIdx] = lastPivot; direction = 1; lastPivot = price; lastIdx = i; }
    }
  }
  out[lastIdx] = lastPivot;
  return out;
}

export function squeezeMomentum(candles: PriceBar[], period = 20): (number | null)[] {
  const close = candles.map((c) => c.close);
  const avg = sma(close, period);
  const mom = close.map((v, i) => (avg[i] != null ? v - (avg[i] as number) : 0));
  return linearRegression(mom, period).line;
}

export function tsi(values: number[], long = 25, short = 13): (number | null)[] {
  const mom = values.map((v, i) => (i === 0 ? 0 : v - values[i - 1]));
  const abs = mom.map((v) => Math.abs(v));
  const l1 = ema(mom, long).filter((v): v is number => v != null);
  const s1 = ema(l1, short).filter((v): v is number => v != null);
  const l2 = ema(abs, long).filter((v): v is number => v != null);
  const s2 = ema(l2, short).filter((v): v is number => v != null);
  const out: (number | null)[] = new Array(values.length).fill(null);
  const start = values.length - Math.min(s1.length, s2.length);
  for (let i = 0; i < Math.min(s1.length, s2.length); i++) {
    out[start + i] = s2[i] !== 0 ? (s1[i] / s2[i]) * 100 : 0;
  }
  return out;
}

export function smi(candles: PriceBar[], k = 10, d = 3, smooth = 3): {
  smi: (number | null)[]; signal: (number | null)[];
} {
  const raw: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = k - 1; i < candles.length; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - k + 1; j <= i; j++) {
      hh = Math.max(hh, candles[j].high ?? candles[j].close);
      ll = Math.min(ll, candles[j].low ?? candles[j].close);
    }
    const range = hh - ll;
    if (range > 0) raw[i] = ((candles[i].close - (hh + ll) / 2) / (range / 2)) * 100;
  }
  const valid = raw.filter((v): v is number => v != null);
  const e1 = ema(valid, smooth);
  const e2 = ema(e1.filter((v): v is number => v != null), smooth);
  const smiOut: (number | null)[] = new Array(candles.length).fill(null);
  const start = candles.length - e2.length;
  for (let i = 0; i < e2.length; i++) smiOut[start + i] = e2[i];
  const sig = ema(e2.filter((v): v is number => v != null), d);
  const signal: (number | null)[] = new Array(candles.length).fill(null);
  const sStart = candles.length - sig.length;
  for (let i = 0; i < sig.length; i++) signal[sStart + i] = sig[i];
  return { smi: smiOut, signal };
}

export function schaffTrendCycle(values: number[], fast = 23, slow = 50, cycle = 10): (number | null)[] {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const macdLine = values.map((_, i) => (f[i] != null && s[i] != null ? (f[i] as number) - (s[i] as number) : null));
  const valid = macdLine.filter((v): v is number => v != null);
  const stoch: (number | null)[] = new Array(valid.length).fill(null);
  for (let i = cycle - 1; i < valid.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - cycle + 1; j <= i; j++) { hi = Math.max(hi, valid[j]); lo = Math.min(lo, valid[j]); }
    stoch[i] = hi === lo ? 50 : ((valid[i] - lo) / (hi - lo)) * 100;
  }
  const sv = stoch.filter((v): v is number => v != null);
  const e1 = ema(sv, 3);
  const e2 = ema(e1.filter((v): v is number => v != null), 3);
  const out: (number | null)[] = new Array(values.length).fill(null);
  const start = values.length - e2.length;
  for (let i = 0; i < e2.length; i++) out[start + i] = e2[i];
  return out;
}

export function elderForce(candles: PriceBar[], period = 13): (number | null)[] {
  return forceIndex(candles, period);
}

export function standardDeviation(values: number[], period = 20): (number | null)[] {
  return stdev(values, period);
}

export function lrSlope(values: number[], period = 14): (number | null)[] {
  return linearRegression(values, period).slope;
}
