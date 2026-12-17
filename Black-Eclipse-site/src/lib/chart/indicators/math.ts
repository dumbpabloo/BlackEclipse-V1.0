// Pure indicator math helpers (deterministic, no external deps). Shared by the
// native registry and the classic-indicator pack.

import type { PriceBar } from '@/lib/chart/types';

export function sma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}

export function ema(values: number[], period: number): (number | null)[] {
  const k = 2 / (period + 1);
  const out: (number | null)[] = [];
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) { out.push(null); continue; }
    if (prev === null) {
      const sum = values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0);
      prev = sum / period;
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out.push(prev);
  }
  return out;
}

export function wma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  const weightSum = (period * (period + 1)) / 2;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) { out.push(null); continue; }
    let sum = 0;
    for (let j = 0; j < period; j++) {
      sum += values[i - j] * (period - j);
    }
    out.push(sum / weightSum);
  }
  return out;
}

export function rma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) { out.push(null); continue; }
    if (prev === null) {
      prev = values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period;
    } else {
      prev = (prev * (period - 1) + values[i]) / period;
    }
    out.push(prev);
  }
  return out;
}

export function stdev(values: number[], period: number): (number | null)[] {
  const mid = sma(values, period);
  return values.map((_, i) => {
    const mean = mid[i];
    if (mean == null) return null;
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += (values[j] - mean) ** 2;
    return Math.sqrt(sum / period);
  });
}

export function rsi(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = [];
  let avgGain = 0, avgLoss = 0;
  for (let i = 0; i < values.length; i++) {
    if (i === 0) { out.push(null); continue; }
    const change = values[i] - values[i - 1];
    const gain = Math.max(0, change);
    const loss = Math.max(0, -change);
    if (i <= period) {
      avgGain += gain; avgLoss += loss;
      if (i === period) { avgGain /= period; avgLoss /= period; }
      out.push(null);
      continue;
    }
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    if (avgLoss === 0) { out.push(100); continue; }
    const rs = avgGain / avgLoss;
    out.push(100 - 100 / (1 + rs));
  }
  return out;
}

export function macd(values: number[], fast = 12, slow = 26, signal = 9): {
  macd: (number | null)[]; signal: (number | null)[]; hist: (number | null)[];
} {
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);
  const macdLine: (number | null)[] = values.map((_, i) =>
    emaFast[i] != null && emaSlow[i] != null ? (emaFast[i] as number) - (emaSlow[i] as number) : null
  );
  const valid = macdLine.filter((v): v is number => v != null);
  const signalLine = ema(valid, signal);
  const signalFull: (number | null)[] = new Array(values.length).fill(null);
  const startIdx = values.length - signalLine.length;
  for (let i = 0; i < signalLine.length; i++) signalFull[startIdx + i] = signalLine[i];
  const hist: (number | null)[] = macdLine.map((v, i) =>
    v != null && signalFull[i] != null ? v - (signalFull[i] as number) : null
  );
  return { macd: macdLine, signal: signalFull, hist };
}

export function trueRange(candles: PriceBar[]): number[] {
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) { trs.push(c.high != null && c.low != null ? c.high - c.low : 0); continue; }
    const prevClose = candles[i - 1].close;
    const high = c.high ?? prevClose;
    const low = c.low ?? prevClose;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  return trs;
}

export function atr(candles: PriceBar[], period = 14): (number | null)[] {
  const out: (number | null)[] = [];
  const trs = trueRange(candles);
  let prev: number | null = null;
  for (let i = 0; i < candles.length; i++) {
    if (i < period) { out.push(null); continue; }
    if (prev === null) {
      prev = trs.slice(1, period + 1).reduce((a, b) => a + b, 0) / period;
    } else {
      prev = (prev * (period - 1) + trs[i]) / period;
    }
    out.push(prev);
  }
  return out;
}

export function bollinger(values: number[], period = 20, mult = 2): {
  mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[];
} {
  const mid = sma(values, period);
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    if (mid[i] == null) { upper.push(null); lower.push(null); continue; }
    const slice = values.slice(i - period + 1, i + 1);
    const mean = mid[i] as number;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
    const sd = Math.sqrt(variance);
    upper.push(mean + mult * sd);
    lower.push(mean - mult * sd);
  }
  return { mid, upper, lower };
}

export function vwap(candles: PriceBar[]): (number | null)[] {
  const out: (number | null)[] = [];
  let cumPV = 0, cumVol = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const vol = c.volume ?? 0;
    const typical = (c.high ?? c.close) + (c.low ?? c.close) + c.close;
    cumPV += (typical / 3) * vol;
    cumVol += vol;
    out.push(cumVol > 0 ? cumPV / cumVol : null);
  }
  return out;
}

export function obv(candles: PriceBar[]): (number | null)[] {
  const out: (number | null)[] = [];
  let prev = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const vol = c.volume ?? 0;
    if (i === 0) { out.push(vol); prev = vol; continue; }
    const prevClose = candles[i - 1].close;
    if (c.close > prevClose) prev += vol;
    else if (c.close < prevClose) prev -= vol;
    out.push(prev);
  }
  return out;
}

// ── Moving-average variants ────────────────────────────────────────────────

export function dema(values: number[], period: number): (number | null)[] {
  const e1 = ema(values, period);
  const valid = e1.filter((v): v is number => v != null);
  const e2 = ema(valid, period);
  const offset = values.length - e2.length;
  return values.map((_, i) => {
    const a = e1[i];
    const b = i >= offset ? e2[i - offset] : null;
    return a != null && b != null ? 2 * a - b : null;
  });
}

export function tema(values: number[], period: number): (number | null)[] {
  const e1 = ema(values, period);
  const v1 = e1.filter((v): v is number => v != null);
  const e2 = ema(v1, period);
  const v2 = e2.filter((v): v is number => v != null);
  const e3 = ema(v2, period);
  const o2 = values.length - e2.length;
  const o3 = values.length - e3.length;
  return values.map((_, i) => {
    const a = e1[i];
    const b = i >= o2 ? e2[i - o2] : null;
    const c = i >= o3 ? e3[i - o3] : null;
    return a != null && b != null && c != null ? 3 * a - 3 * b + c : null;
  });
}

export function hma(values: number[], period: number): (number | null)[] {
  const half = Math.max(1, Math.round(period / 2));
  const sqrtPeriod = Math.max(1, Math.round(Math.sqrt(period)));
  const wmaHalf = wma(values, half);
  const wmaFull = wma(values, period);
  const diff: number[] = [];
  const diffStart: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (wmaHalf[i] != null && wmaFull[i] != null) {
      diff.push(2 * (wmaHalf[i] as number) - (wmaFull[i] as number));
      diffStart.push(i);
    }
  }
  const smoothed = wma(diff, sqrtPeriod);
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 0; i < smoothed.length; i++) {
    if (smoothed[i] != null) out[diffStart[i]] = smoothed[i];
  }
  return out;
}

export function zlema(values: number[], period: number): (number | null)[] {
  const lag = Math.floor((period - 1) / 2);
  const adjusted = values.map((v, i) => (i >= lag ? v + (v - values[i - lag]) : v));
  return ema(adjusted, period);
}

export function kama(values: number[], period = 10, fast = 2, slow = 30): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  const fastK = 2 / (fast + 1);
  const slowK = 2 / (slow + 1);
  let prev = values[period - 1];
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    const change = Math.abs(values[i] - values[i - period]);
    let volatility = 0;
    for (let j = i - period + 1; j <= i; j++) volatility += Math.abs(values[j] - values[j - 1]);
    const er = volatility > 0 ? change / volatility : 0;
    const sc = (er * (fastK - slowK) + slowK) ** 2;
    prev = prev + sc * (values[i] - prev);
    out[i] = prev;
  }
  return out;
}

export function lsma(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const n = period;
  const sumX = (n * (n - 1)) / 2;
  const sumX2 = ((n - 1) * n * (2 * n - 1)) / 6;
  const denom = n * sumX2 - sumX * sumX;
  for (let i = period - 1; i < values.length; i++) {
    let sumY = 0, sumXY = 0;
    for (let j = 0; j < n; j++) {
      const y = values[i - n + 1 + j];
      sumY += y;
      sumXY += j * y;
    }
    const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0;
    const intercept = (sumY - slope * sumX) / n;
    out[i] = intercept + slope * (n - 1);
  }
  return out;
}

export function alma(values: number[], period: number, offset = 0.85, sigma = 6): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const m = offset * (period - 1);
  const s = period / sigma;
  const weights: number[] = [];
  for (let i = 0; i < period; i++) weights.push(Math.exp(-((i - m) ** 2) / (2 * s * s)));
  const norm = weights.reduce((a, b) => a + b, 0);
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += values[i - period + 1 + j] * weights[j];
    out[i] = sum / norm;
  }
  return out;
}

// ── Oscillators & trend strength ───────────────────────────────────────────

export function adx(candles: PriceBar[], period = 14): {
  adx: (number | null)[]; plusDi: (number | null)[]; minusDi: (number | null)[];
} {
  const n = candles.length;
  const tr = trueRange(candles);
  const plusDM: number[] = new Array(n).fill(0);
  const minusDM: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = (candles[i].high ?? candles[i].close) - (candles[i - 1].high ?? candles[i - 1].close);
    const down = (candles[i - 1].low ?? candles[i - 1].close) - (candles[i].low ?? candles[i].close);
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const smooth = (arr: number[]): (number | null)[] => {
    const out: (number | null)[] = [];
    let prev: number | null = null;
    for (let i = 0; i < arr.length; i++) {
      if (i < period) { out.push(null); continue; }
      if (prev === null) prev = arr.slice(1, period + 1).reduce((a, b) => a + b, 0);
      else prev = prev - prev / period + arr[i];
      out.push(prev);
    }
    return out;
  };
  const str = smooth(tr);
  const sp = smooth(plusDM);
  const sm = smooth(minusDM);
  const plusDi: (number | null)[] = str.map((v, i) => (v != null && v > 0 && sp[i] != null ? ((sp[i] as number) / v) * 100 : null));
  const minusDi: (number | null)[] = str.map((v, i) => (v != null && v > 0 && sm[i] != null ? ((sm[i] as number) / v) * 100 : null));
  const dx: number[] = [];
  const dxStart: number[] = [];
  for (let i = 0; i < n; i++) {
    if (plusDi[i] != null && minusDi[i] != null) {
      const sum = (plusDi[i] as number) + (minusDi[i] as number);
      dx.push(sum > 0 ? (Math.abs((plusDi[i] as number) - (minusDi[i] as number)) / sum) * 100 : 0);
      dxStart.push(i);
    }
  }
  const adxSmooth = rma(dx, period);
  const adxOut: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < adxSmooth.length; i++) if (adxSmooth[i] != null) adxOut[dxStart[i]] = adxSmooth[i];
  return { adx: adxOut, plusDi, minusDi };
}

export function cci(candles: PriceBar[], period = 20): (number | null)[] {
  const tp = candles.map((c) => ((c.high ?? c.close) + (c.low ?? c.close) + c.close) / 3);
  const mid = sma(tp, period);
  return tp.map((_, i) => {
    const mean = mid[i];
    if (mean == null) return null;
    let dev = 0;
    for (let j = i - period + 1; j <= i; j++) dev += Math.abs(tp[j] - mean);
    const md = dev / period;
    return md > 0 ? (tp[i] - mean) / (0.015 * md) : 0;
  });
}

export function stochastic(candles: PriceBar[], kPeriod = 14, dPeriod = 3): {
  k: (number | null)[]; d: (number | null)[];
} {
  const k: (number | null)[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (i < kPeriod - 1) { k.push(null); continue; }
    let hh = -Infinity, ll = Infinity;
    for (let j = i - kPeriod + 1; j <= i; j++) {
      hh = Math.max(hh, candles[j].high ?? candles[j].close);
      ll = Math.min(ll, candles[j].low ?? candles[j].close);
    }
    k.push(hh === ll ? 50 : ((candles[i].close - ll) / (hh - ll)) * 100);
  }
  const kd = k.filter((v): v is number => v != null);
  const dSm = sma(kd, dPeriod);
  const d: (number | null)[] = new Array(candles.length).fill(null);
  const start = candles.length - dSm.length;
  for (let i = 0; i < dSm.length; i++) d[start + i] = dSm[i];
  return { k, d };
}

export function stochasticRsi(values: number[], rsiPeriod = 14, stochPeriod = 14, kSmooth = 3, dSmooth = 3): {
  k: (number | null)[]; d: (number | null)[];
} {
  const r = rsi(values, rsiPeriod);
  const rv = r.map((v) => (v == null ? 50 : v));
  const raw: (number | null)[] = new Array(values.length).fill(null);
  for (let i = stochPeriod - 1; i < values.length; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - stochPeriod + 1; j <= i; j++) {
      hh = Math.max(hh, rv[j]);
      ll = Math.min(ll, rv[j]);
    }
    raw[i] = hh === ll ? 50 : ((rv[i] - ll) / (hh - ll)) * 100;
  }
  const rawVals = raw.filter((v): v is number => v != null);
  const kS = sma(rawVals, kSmooth);
  const k: (number | null)[] = new Array(values.length).fill(null);
  const kStart = values.length - kS.length;
  for (let i = 0; i < kS.length; i++) k[kStart + i] = kS[i];
  const kVals = k.filter((v): v is number => v != null);
  const dS = sma(kVals, dSmooth);
  const d: (number | null)[] = new Array(values.length).fill(null);
  const dStart = values.length - dS.length;
  for (let i = 0; i < dS.length; i++) d[dStart + i] = dS[i];
  return { k, d };
}

export function mfi(candles: PriceBar[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let pos = 0, neg = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const tp = ((c.high ?? c.close) + (c.low ?? c.close) + c.close) / 3;
    const prev = candles[i - 1];
    const prevTp = ((prev.high ?? prev.close) + (prev.low ?? prev.close) + prev.close) / 3;
    const flow = tp * (c.volume ?? 0);
    if (i <= period) {
      if (tp >= prevTp) pos += flow; else neg += flow;
      if (i === period) out[i] = neg > 0 ? 100 - 100 / (1 + pos / neg) : 100;
      continue;
    }
    const old = candles[i - period];
    const oldTp = ((old.high ?? old.close) + (old.low ?? old.close) + old.close) / 3;
    const oldPrev = candles[i - period - 1];
    const oldPrevTp = ((oldPrev.high ?? oldPrev.close) + (oldPrev.low ?? oldPrev.close) + oldPrev.close) / 3;
    const oldFlow = oldTp * (old.volume ?? 0);
    if (oldTp >= oldPrevTp) pos -= oldFlow; else neg -= oldFlow;
    if (tp >= prevTp) pos += flow; else neg += flow;
    out[i] = neg > 0 ? 100 - 100 / (1 + pos / neg) : 100;
  }
  return out;
}

export function momentum(values: number[], period = 10): (number | null)[] {
  return values.map((v, i) => (i >= period ? v - values[i - period] : null));
}

export function roc(values: number[], period = 10): (number | null)[] {
  return values.map((v, i) => {
    if (i < period) return null;
    const base = values[i - period];
    return base !== 0 ? ((v - base) / base) * 100 : 0;
  });
}

export function cmo(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let gain = 0, loss = 0;
  for (let i = 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const g = Math.max(0, diff);
    const l = Math.max(0, -diff);
    if (i <= period) {
      gain += g; loss += l;
      if (i === period) out[i] = gain + loss > 0 ? ((gain - loss) / (gain + loss)) * 100 : 0;
      continue;
    }
    const oldDiff = values[i - period] - values[i - period - 1];
    gain += g - Math.max(0, oldDiff);
    loss += l - Math.max(0, -oldDiff);
    out[i] = gain + loss > 0 ? ((gain - loss) / (gain + loss)) * 100 : 0;
  }
  return out;
}

export function trix(values: number[], period = 15): (number | null)[] {
  const e1 = ema(values, period).filter((v): v is number => v != null);
  const e2 = ema(e1, period).filter((v): v is number => v != null);
  const e3 = ema(e2, period);
  const offset = values.length - e3.length;
  return values.map((_, i) => {
    const j = i - offset;
    if (j < 1 || e3[j] == null || e3[j - 1] == null) return null;
    const prev = e3[j - 1] as number;
    return prev !== 0 ? ((e3[j] as number) - prev) / prev * 100 : 0;
  });
}

export function ppo(values: number[], fast = 12, slow = 26, signal = 9): {
  ppo: (number | null)[]; signal: (number | null)[]; hist: (number | null)[];
} {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line = values.map((_, i) => f[i] != null && s[i] != null && s[i] !== 0 ? ((f[i] as number) - (s[i] as number)) / (s[i] as number) * 100 : null);
  const valid = line.filter((v): v is number => v != null);
  const sig = ema(valid, signal);
  const sigFull: (number | null)[] = new Array(values.length).fill(null);
  const start = values.length - sig.length;
  for (let i = 0; i < sig.length; i++) sigFull[start + i] = sig[i];
  const hist = line.map((v, i) => v != null && sigFull[i] != null ? v - (sigFull[i] as number) : null);
  return { ppo: line, signal: sigFull, hist };
}

export function awesomeOscillator(candles: PriceBar[], fast = 5, slow = 34): (number | null)[] {
  const med = candles.map((c) => ((c.high ?? c.close) + (c.low ?? c.close)) / 2);
  const f = sma(med, fast);
  const s = sma(med, slow);
  return med.map((_, i) => (f[i] != null && s[i] != null ? (f[i] as number) - (s[i] as number) : null));
}

export function ultimateOscillator(candles: PriceBar[], p1 = 7, p2 = 14, p3 = 28): (number | null)[] {
  const bp: number[] = [];
  const tr: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.close;
    const trueLow = i > 0 ? Math.min(c.low ?? c.close, prevClose) : (c.low ?? c.close);
    bp.push(c.close - trueLow);
    const trueHigh = i > 0 ? Math.max(c.high ?? c.close, prevClose) : (c.high ?? c.close);
    tr.push(trueHigh - trueLow);
  }
  const avg = (arr: number[], end: number, len: number): number => {
    let sum = 0;
    const start = Math.max(0, end - len + 1);
    for (let i = start; i <= end; i++) sum += arr[i];
    return sum;
  };
  return candles.map((_, i) => {
    if (i < p3) return null;
    const a1 = avg(tr, i, p1) !== 0 ? avg(bp, i, p1) / avg(tr, i, p1) : 0;
    const a2 = avg(tr, i, p2) !== 0 ? avg(bp, i, p2) / avg(tr, i, p2) : 0;
    const a3 = avg(tr, i, p3) !== 0 ? avg(bp, i, p3) / avg(tr, i, p3) : 0;
    return (100 * (4 * a1 + 2 * a2 + a3)) / 7;
  });
}

export function chaikinMoneyFlow(candles: PriceBar[], period = 20): (number | null)[] {
  const mfv = candles.map((c) => {
    const high = c.high ?? c.close;
    const low = c.low ?? c.close;
    const mfm = high === low ? 0 : ((c.close - low) - (high - c.close)) / (high - low);
    return mfm * (c.volume ?? 0);
  });
  const vol = candles.map((c) => c.volume ?? 0);
  return candles.map((_, i) => {
    if (i < period - 1) return null;
    let sumMfv = 0, sumVol = 0;
    for (let j = i - period + 1; j <= i; j++) { sumMfv += mfv[j]; sumVol += vol[j]; }
    return sumVol > 0 ? sumMfv / sumVol : 0;
  });
}

export function adLine(candles: PriceBar[]): (number | null)[] {
  const out: (number | null)[] = [];
  let acc = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const high = c.high ?? c.close;
    const low = c.low ?? c.close;
    const mfm = high === low ? 0 : ((c.close - low) - (high - c.close)) / (high - low);
    acc += mfm * (c.volume ?? 0);
    out.push(acc);
  }
  return out;
}

export function forceIndex(candles: PriceBar[], period = 13): (number | null)[] {
  const raw = candles.map((c, i) => (i === 0 ? 0 : (c.close - candles[i - 1].close) * (c.volume ?? 0)));
  return ema(raw, period);
}

export function easeOfMovement(candles: PriceBar[], period = 14): (number | null)[] {
  const emv: number[] = candles.map((c, i) => {
    if (i === 0) return 0;
    const midMove = ((c.high ?? c.close) + (c.low ?? c.close)) / 2 - ((candles[i - 1].high ?? candles[i - 1].close) + (candles[i - 1].low ?? candles[i - 1].close)) / 2;
    const vol = c.volume ?? 0;
    const range = (c.high ?? c.close) - (c.low ?? c.close);
    if (vol <= 0) return 0;
    const boxRatio = range > 0 ? vol / 1e6 / range : 0;
    return boxRatio !== 0 ? midMove / boxRatio : 0;
  });
  return sma(emv, period);
}

export function vortex(candles: PriceBar[], period = 14): { viPlus: (number | null)[]; viMinus: (number | null)[] } {
  const vmPlus: number[] = [];
  const vmMinus: number[] = [];
  const tr = trueRange(candles);
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) { vmPlus.push(0); vmMinus.push(0); continue; }
    vmPlus.push(Math.abs((candles[i].high ?? candles[i].close) - (candles[i - 1].low ?? candles[i - 1].close)));
    vmMinus.push(Math.abs((candles[i].low ?? candles[i].close) - (candles[i - 1].high ?? candles[i - 1].close)));
  }
  const viPlus: (number | null)[] = new Array(candles.length).fill(null);
  const viMinus: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let sp = 0, sm = 0, str = 0;
    for (let j = i - period + 1; j <= i; j++) { sp += vmPlus[j]; sm += vmMinus[j]; str += tr[j]; }
    if (str > 0) { viPlus[i] = sp / str; viMinus[i] = sm / str; }
  }
  return { viPlus, viMinus };
}

export function aroon(candles: PriceBar[], period = 14): {
  up: (number | null)[]; down: (number | null)[];
} {
  const up: (number | null)[] = new Array(candles.length).fill(null);
  const down: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let hiIdx = i, loIdx = i;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period; j <= i; j++) {
      const h = candles[j].high ?? candles[j].close;
      const l = candles[j].low ?? candles[j].close;
      if (h >= hi) { hi = h; hiIdx = j; }
      if (l <= lo) { lo = l; loIdx = j; }
    }
    up[i] = ((period - (i - hiIdx)) / period) * 100;
    down[i] = ((period - (i - loIdx)) / period) * 100;
  }
  return { up, down };
}

export function donchian(candles: PriceBar[], period = 20): {
  upper: (number | null)[]; lower: (number | null)[]; mid: (number | null)[];
} {
  const upper: (number | null)[] = [];
  const lower: (number | null)[] = [];
  const mid: (number | null)[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (i < period - 1) { upper.push(null); lower.push(null); mid.push(null); continue; }
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hi = Math.max(hi, candles[j].high ?? candles[j].close);
      lo = Math.min(lo, candles[j].low ?? candles[j].close);
    }
    upper.push(hi); lower.push(lo); mid.push((hi + lo) / 2);
  }
  return { upper, lower, mid };
}

export function keltner(candles: PriceBar[], emaPeriod = 20, atrPeriod = 10, mult = 2): {
  mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[];
} {
  const mid = ema(candles.map((c) => c.close), emaPeriod);
  const a = atr(candles, atrPeriod);
  const upper = mid.map((v, i) => (v != null && a[i] != null ? v + mult * (a[i] as number) : null));
  const lower = mid.map((v, i) => (v != null && a[i] != null ? v - mult * (a[i] as number) : null));
  return { mid, upper, lower };
}

export function supertrend(candles: PriceBar[], period = 10, mult = 3): (number | null)[] {
  const a = atr(candles, period);
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let upperBand = 0, lowerBand = 0;
  let prevUpper = 0, prevLower = 0;
  let trend = 1;
  for (let i = 0; i < candles.length; i++) {
    const hl2 = ((candles[i].high ?? candles[i].close) + (candles[i].low ?? candles[i].close)) / 2;
    if (a[i] == null) continue;
    const atrVal = a[i] as number;
    upperBand = hl2 + mult * atrVal;
    lowerBand = hl2 - mult * atrVal;
    if (i === period) {
      prevUpper = upperBand;
      prevLower = lowerBand;
    }
    const prevClose = candles[i - 1].close;
    if (prevClose <= prevUpper) upperBand = Math.min(upperBand, prevUpper);
    if (prevClose >= prevLower) lowerBand = Math.max(lowerBand, prevLower);
    if (trend === 1 && candles[i].close < prevLower) trend = -1;
    else if (trend === -1 && candles[i].close > prevUpper) trend = 1;
    trend = trend; // kept for clarity
    out[i] = trend === 1 ? lowerBand : upperBand;
    prevUpper = upperBand;
    prevLower = lowerBand;
  }
  return out;
}

export function parabolicSar(candles: PriceBar[], step = 0.02, max = 0.2): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length < 2) return out;
  let trendUp = candles[1].close >= candles[0].close;
  let af = step;
  let ep = trendUp ? (candles[1].high ?? candles[1].close) : (candles[1].low ?? candles[1].close);
  let sar = trendUp ? (candles[0].low ?? candles[0].close) : (candles[0].high ?? candles[0].close);
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const high = c.high ?? c.close;
    const low = c.low ?? c.close;
    sar = sar + af * (ep - sar);
    if (trendUp) {
      sar = Math.min(sar, candles[i - 1].low ?? candles[i - 1].close);
      if (high > ep) { ep = high; af = Math.min(max, af + step); }
      if (low < sar) { trendUp = false; sar = ep; ep = low; af = step; }
    } else {
      sar = Math.max(sar, candles[i - 1].high ?? candles[i - 1].close);
      if (low < ep) { ep = low; af = Math.min(max, af + step); }
      if (high > sar) { trendUp = true; sar = ep; ep = high; af = step; }
    }
    out[i] = sar;
  }
  return out;
}

export function ichimoku(candles: PriceBar[], tenkan = 9, kijun = 26, senkouB = 52): {
  conversion: (number | null)[]; base: (number | null)[]; spanA: (number | null)[]; spanB: (number | null)[];
} {
  const mid = (period: number): (number | null)[] => candles.map((_, i) => {
    if (i < period - 1) return null;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hi = Math.max(hi, candles[j].high ?? candles[j].close);
      lo = Math.min(lo, candles[j].low ?? candles[j].close);
    }
    return (hi + lo) / 2;
  });
  const conversion = mid(tenkan);
  const base = mid(kijun);
  const spanB = mid(senkouB);
  const spanA = candles.map((_, i) => {
    const a = conversion[i], b = base[i];
    return a != null && b != null ? (a + b) / 2 : null;
  });
  return { conversion, base, spanA, spanB };
}

export function typicalPrice(candles: PriceBar[]): number[] {
  return candles.map((c) => ((c.high ?? c.close) + (c.low ?? c.close) + c.close) / 3);
}

export function medianPrice(candles: PriceBar[]): number[] {
  return candles.map((c) => ((c.high ?? c.close) + (c.low ?? c.close)) / 2);
}

export function weightedClose(candles: PriceBar[]): number[] {
  return candles.map((c) => ((c.high ?? c.close) + (c.low ?? c.close) + 2 * c.close) / 4);
}

export function vwma(candles: PriceBar[], period = 20): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < candles.length; i++) {
    if (i < period - 1) { out.push(null); continue; }
    let pv = 0, v = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const vol = candles[j].volume ?? 0;
      pv += candles[j].close * vol;
      v += vol;
    }
    out.push(v > 0 ? pv / v : null);
  }
  return out;
}

export function volumeOscillator(candles: PriceBar[], fast = 5, slow = 20): (number | null)[] {
  const vol = candles.map((c) => c.volume ?? 0);
  const f = sma(vol, fast);
  const s = sma(vol, slow);
  return vol.map((_, i) => (f[i] != null && s[i] != null && s[i] !== 0 ? ((f[i] as number) - (s[i] as number)) / (s[i] as number) * 100 : null));
}

export function vroc(candles: PriceBar[], period = 14): (number | null)[] {
  const vol = candles.map((c) => c.volume ?? 0);
  return vol.map((v, i) => (i >= period && vol[i - period] !== 0 ? ((v - vol[i - period]) / vol[i - period]) * 100 : null));
}

export function netVolume(candles: PriceBar[]): (number | null)[] {
  return candles.map((c, i) => {
    if (i === 0) return c.volume ?? 0;
    const dir = c.close > candles[i - 1].close ? 1 : c.close < candles[i - 1].close ? -1 : 0;
    return dir * (c.volume ?? 0);
  });
}

export function nvi(candles: PriceBar[]): (number | null)[] {
  const out: (number | null)[] = [];
  let value = 1000;
  for (let i = 0; i < candles.length; i++) {
    if (i > 0 && (candles[i].volume ?? 0) < (candles[i - 1].volume ?? 0)) {
      value *= 1 + (candles[i].close - candles[i - 1].close) / candles[i - 1].close;
    }
    out.push(value);
  }
  return out;
}

export function pvi(candles: PriceBar[]): (number | null)[] {
  const out: (number | null)[] = [];
  let value = 1000;
  for (let i = 0; i < candles.length; i++) {
    if (i > 0 && (candles[i].volume ?? 0) > (candles[i - 1].volume ?? 0)) {
      value *= 1 + (candles[i].close - candles[i - 1].close) / candles[i - 1].close;
    }
    out.push(value);
  }
  return out;
}

export function pvt(candles: PriceBar[]): (number | null)[] {
  const out: (number | null)[] = [];
  let acc = 0;
  for (let i = 0; i < candles.length; i++) {
    if (i > 0 && candles[i - 1].close !== 0) {
      acc += ((candles[i].close - candles[i - 1].close) / candles[i - 1].close) * (candles[i].volume ?? 0);
    }
    out.push(acc);
  }
  return out;
}

export function chaikinVolatility(candles: PriceBar[], period = 10): (number | null)[] {
  const range = candles.map((c) => (c.high ?? c.close) - (c.low ?? c.close));
  const e = ema(range, period);
  return e.map((v, i) => {
    if (v == null || i < period) return null;
    const prev = e[i - period];
    return prev != null && prev !== 0 ? ((v - prev) / prev) * 100 : null;
  });
}

export function choppiness(candles: PriceBar[], period = 14): (number | null)[] {
  const tr = trueRange(candles);
  const out: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let sumTr = 0;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      sumTr += tr[j];
      hi = Math.max(hi, candles[j].high ?? candles[j].close);
      lo = Math.min(lo, candles[j].low ?? candles[j].close);
    }
    out[i] = hi - lo > 0 ? (100 * Math.log10(sumTr / (hi - lo))) / Math.log10(period) : 0;
  }
  return out;
}

export function vhf(candles: PriceBar[], period = 28): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period; i < candles.length; i++) {
    let hi = -Infinity, lo = Infinity, sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      hi = Math.max(hi, candles[j].high ?? candles[j].close);
      lo = Math.min(lo, candles[j].low ?? candles[j].close);
      sum += Math.abs(candles[j].close - candles[j - 1].close);
    }
    out[i] = sum > 0 ? (hi - lo) / sum : 0;
  }
  return out;
}

export function massIndex(candles: PriceBar[], period = 25): (number | null)[] {
  const n = candles.length;
  const range = candles.map((c) => (c.high ?? c.close) - (c.low ?? c.close));
  const e1 = ema(range, 9);
  const e1Start = e1.findIndex((v) => v != null);
  const e1Valid = e1.filter((v): v is number => v != null);
  const e2 = ema(e1Valid, 9);
  const e2Start = e1Start + (e1Valid.length - e2.length);
  const e2Full: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < e2.length; i++) e2Full[e2Start + i] = e2[i];
  const ratio: number[] = [];
  const ratioIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = e1[i];
    const b = e2Full[i];
    if (a != null && b != null && b !== 0) { ratio.push(a / b); ratioIdx.push(i); }
  }
  const smoothed = sma(ratio, period);
  const out: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < smoothed.length; i++) {
    if (smoothed[i] != null) out[ratioIdx[i]] = smoothed[i];
  }
  return out;
}

export function fisherTransform(candles: PriceBar[], period = 10): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let value = 0;
  for (let i = period - 1; i < candles.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const h = (candles[j].high ?? candles[j].close) + (candles[j].low ?? candles[j].close);
      hi = Math.max(hi, h / 2);
      lo = Math.min(lo, h / 2);
    }
    const mid = ((candles[i].high ?? candles[i].close) + (candles[i].low ?? candles[i].close)) / 2;
    const raw = hi === lo ? 0 : (2 * ((mid - lo) / (hi - lo)) - 1);
    value = 0.33 * raw + 0.67 * value;
    const clamped = Math.max(-0.999, Math.min(0.999, value));
    out[i] = 0.5 * Math.log((1 + clamped) / (1 - clamped));
  }
  return out;
}

export function dpo(values: number[], period = 20): (number | null)[] {
  const sm = sma(values, period);
  return values.map((v, i) => {
    const shift = i - Math.floor(period / 2) - 1;
    return shift >= 0 && sm[shift] != null ? v - (sm[shift] as number) : null;
  });
}

export function coppock(values: number[], roc1 = 11, roc2 = 14, wmaPeriod = 10): (number | null)[] {
  const r1 = roc(values, roc1);
  const r2 = roc(values, roc2);
  const sum: number[] = [];
  const start: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (r1[i] != null && r2[i] != null) { sum.push((r1[i] as number) + (r2[i] as number)); start.push(i); }
  }
  const smoothed = wma(sum, wmaPeriod);
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 0; i < smoothed.length; i++) if (smoothed[i] != null) out[start[i]] = smoothed[i];
  return out;
}

export function balanceOfPower(candles: PriceBar[], period = 14): (number | null)[] {
  const raw = candles.map((c) => {
    const high = c.high ?? c.close, low = c.low ?? c.close;
    return high === low ? 0 : (c.close - low - (high - c.close)) / (high - low);
  });
  return sma(raw, period);
}

export function elderRay(candles: PriceBar[], period = 13): {
  bull: (number | null)[]; bear: (number | null)[];
} {
  const e = ema(candles.map((c) => c.close), period);
  return {
    bull: candles.map((c, i) => (e[i] != null ? (c.high ?? c.close) - (e[i] as number) : null)),
    bear: candles.map((c, i) => (e[i] != null ? (c.low ?? c.close) - (e[i] as number) : null)),
  };
}

export function rvi(candles: PriceBar[], period = 10): { rvi: (number | null)[]; signal: (number | null)[] } {
  const num: number[] = [];
  const den: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const o = c.open ?? c.close;
    const p = i >= 3 ? candles[i - 3] : c;
    const po = p.open ?? p.close;
    num.push((c.close - o) + 2 * (candles[Math.max(0, i - 1)].close - (candles[Math.max(0, i - 1)].open ?? candles[Math.max(0, i - 1)].close)) + 2 * (candles[Math.max(0, i - 2)].close - (candles[Math.max(0, i - 2)].open ?? candles[Math.max(0, i - 2)].close)) + (p.close - po));
    den.push((c.high ?? c.close) - (c.low ?? c.close) + 2 * ((candles[Math.max(0, i - 1)].high ?? candles[Math.max(0, i - 1)].close) - (candles[Math.max(0, i - 1)].low ?? candles[Math.max(0, i - 1)].close)) + 2 * ((candles[Math.max(0, i - 2)].high ?? candles[Math.max(0, i - 2)].close) - (candles[Math.max(0, i - 2)].low ?? candles[Math.max(0, i - 2)].close)) + ((p.high ?? p.close) - (p.low ?? p.close)));
  }
  const sn = sma(num, period);
  const sd = sma(den, period);
  const line = sn.map((v, i) => (v != null && sd[i] != null && sd[i] !== 0 ? v / (sd[i] as number) : null));
  const valid = line.filter((v): v is number => v != null);
  const sig = sma(valid, 4);
  const signal: (number | null)[] = new Array(candles.length).fill(null);
  const start = candles.length - sig.length;
  for (let i = 0; i < sig.length; i++) signal[start + i] = sig[i];
  return { rvi: line, signal };
}

export function kst(candles: PriceBar[]): (number | null)[] {
  const close = candles.map((c) => c.close);
  const r1 = roc(close, 10), r2 = roc(close, 15), r3 = roc(close, 20), r4 = roc(close, 30);
  const s1 = sma(r1.map((v) => v ?? 0), 10);
  const s2 = sma(r2.map((v) => v ?? 0), 10);
  const s3 = sma(r3.map((v) => v ?? 0), 10);
  const s4 = sma(r4.map((v) => v ?? 0), 15);
  return close.map((_, i) => {
    if (i < 45) return null;
    return (s1[i] as number) * 1 + (s2[i] as number) * 2 + (s3[i] as number) * 3 + (s4[i] as number) * 4;
  });
}

export function pfe(values: number[], period = 10): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = period; i < values.length; i++) {
    let x = 0, y = 0;
    for (let j = 1; j <= period; j++) {
      const idx = i - period + j;
      const w = Math.sqrt(j);
      x += (values[idx] - values[idx - 1]) / values[idx - 1] * w;
      y += (Math.abs(values[idx] - values[idx - 1]) / values[idx - 1]) * w;
    }
    if (y > 0) {
      const v = (x / y) * Math.sqrt(period);
      out[i] = 100 * (v === 0 ? 0 : (1 - Math.exp(-v)) / (1 + Math.exp(-v)));
    }
  }
  return out;
}

export function rSquared(values: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0;
    for (let j = 0; j < period; j++) {
      const y = values[i - period + 1 + j];
      sumX += j; sumY += y; sumXY += j * y; sumX2 += j * j; sumY2 += y * y;
    }
    const denom = Math.sqrt((period * sumX2 - sumX * sumX) * (period * sumY2 - sumY * sumY));
    const r = denom !== 0 ? (period * sumXY - sumX * sumY) / denom : 0;
    out[i] = r * r;
  }
  return out;
}
