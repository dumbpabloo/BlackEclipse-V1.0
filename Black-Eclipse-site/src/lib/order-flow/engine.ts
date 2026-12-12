import type {
  CheckState,
  ConfluenceCheck,
  ConfluenceResult,
  FlowCandle,
  FlowSide,
  OrderBlock,
  OrderBlockStatus,
  OrderFlowSortMode,
  RankedFlowStock,
  RawFlowStock,
  TapeFlowStats,
  VolumeProfileBin,
} from './types';

export const NEUTRAL_BANDS = Object.freeze({
  pricePct: 0.03,
  buyPct: 1,
  imbPct: 2,
  cvdVolFrac: 0.001,
});

export const SCALE_FLOORS = Object.freeze({
  buyEdge: 5,
  imbPct: 10,
  vwapAtr: 0.5,
  vwapPct: 0.25,
});

export const OB_RULES = Object.freeze({
  maxDistPct: 1.5,
  maxZoneAtr: 2.5,
  idealZoneAtr: [0.5, 1.5] as const,
  staleBars: 60,
  agingBars: 30,
  strongImpulse: 5,
  extremeImpulse: 8,
  stopAtr: 0.5,
  atrLookback: 14,
});

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function classifySigned(value: number | null, band = 0): -1 | 0 | 1 | null {
  if (!isNum(value)) return null;
  if (Math.abs(value) <= band) return 0;
  return value > 0 ? 1 : -1;
}

function normalizeImbPct(imb: number | null | undefined): number | null {
  if (!isNum(imb)) return null;
  return Math.abs(imb) <= 1 ? imb * 100 : imb;
}

function makeCheck(
  key: ConfluenceCheck['key'],
  label: string,
  dir: -1 | 0 | 1,
): ConfluenceCheck {
  const state: CheckState = dir > 0 ? 'BULL' : dir < 0 ? 'BEAR' : 'NEUTRAL';
  return { key, label, state, dir };
}

/**
 * Computes intraday order-flow metrics (VWAP, POC, 70% Value Area, bar tick-rule CVD,
 * aggressive Buy%, ATR, and Volume-at-Price bins with buy/sell split) from OHLCV candles.
 */
export function computeTapeFlow(
  rawCandles: FlowCandle[],
  options: { bins?: number; minBars?: number; atrLookback?: number } = {},
): TapeFlowStats | null {
  const bins = Math.max(8, options.bins ?? 24);
  const minBars = options.minBars ?? 5;
  const atrLookback = Math.max(1, options.atrLookback ?? OB_RULES.atrLookback);

  const bars = rawCandles.filter(
    (c) =>
      isNum(c.o) &&
      isNum(c.h) &&
      isNum(c.l) &&
      isNum(c.c) &&
      c.h >= c.l &&
      c.c > 0 &&
      isNum(c.v) &&
      c.v >= 0,
  );
  if (bars.length < minBars) return null;

  let lo = Infinity;
  let hi = -Infinity;
  let volume = 0;
  let up = 0;
  let down = 0;
  let cvd = 0;
  let vwapNum = 0;
  let prevClose: number | null = null;

  for (const c of bars) {
    if (c.l < lo) lo = c.l;
    if (c.h > hi) hi = c.h;
    const vol = c.v;
    volume += vol;
    const typical = (c.h + c.l + c.c) / 3;
    vwapNum += typical * vol;

    const dir =
      c.c > c.o
        ? 1
        : c.c < c.o
          ? -1
          : prevClose === null
            ? 0
            : c.c > prevClose
              ? 1
              : c.c < prevClose
                ? -1
                : 0;
    if (dir > 0) up += vol;
    else if (dir < 0) down += vol;
    cvd += dir * vol;
    prevClose = c.c;
  }

  const lastClose = bars[bars.length - 1].c;
  const vwap = volume > 0 ? vwapNum / volume : lastClose;

  // Trailing ATR (average high-low range over last atrLookback bars)
  const tail = bars.slice(-atrLookback);
  const atr =
    tail.reduce((sum, b) => sum + Math.max(0, b.h - b.l), 0) / Math.max(1, tail.length);
  const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 0;

  // Volume-at-price histogram with buy/sell split
  const span = hi - lo;
  const volArr = new Float64Array(bins);
  const buyArr = new Float64Array(bins);
  const sellArr = new Float64Array(bins);
  const step = span > 0 ? span / bins : 0;

  if (span > 0) {
    let prev: number | null = null;
    for (const c of bars) {
      const vol = c.v;
      if (vol <= 0) {
        prev = c.c;
        continue;
      }
      const dir =
        c.c > c.o
          ? 1
          : c.c < c.o
            ? -1
            : prev === null
              ? 0
              : c.c > prev
                ? 1
                : c.c < prev
                  ? -1
                  : 0;
      const buyShare = dir > 0 ? 1 : dir < 0 ? 0 : 0.5;
      const a = (c.l - lo) / step;
      const b = (c.h - lo) / step;
      if (b - a < 1e-9) {
        const idx = Math.min(bins - 1, Math.max(0, Math.floor(a)));
        volArr[idx] += vol;
        buyArr[idx] += vol * buyShare;
        sellArr[idx] += vol * (1 - buyShare);
      } else {
        const startK = Math.max(0, Math.floor(a));
        const endK = Math.min(bins - 1, Math.floor(b));
        for (let k = startK; k <= endK; k++) {
          const ov = Math.min(b, k + 1) - Math.max(a, k);
          if (ov > 0) {
            const sliceVol = (vol * ov) / (b - a);
            volArr[k] += sliceVol;
            buyArr[k] += sliceVol * buyShare;
            sellArr[k] += sliceVol * (1 - buyShare);
          }
        }
      }
      prev = c.c;
    }
  } else {
    volArr[0] = volume;
    buyArr[0] = up;
    sellArr[0] = down;
  }

  let pocIdx = 0;
  for (let k = 1; k < bins; k++) {
    if (volArr[k] > volArr[pocIdx]) pocIdx = k;
  }

  // 70% Value Area expanding outward from POC
  const totalProfileVol = volArr.reduce((s, v) => s + v, 0);
  const targetVaVol = totalProfileVol * 0.7;
  let vaLowIdx = pocIdx;
  let vaHighIdx = pocIdx;
  let vaVol = volArr[pocIdx];
  while (vaVol < targetVaVol && (vaLowIdx > 0 || vaHighIdx < bins - 1)) {
    const belowVol = vaLowIdx > 0 ? volArr[vaLowIdx - 1] : -1;
    const aboveVol = vaHighIdx < bins - 1 ? volArr[vaHighIdx + 1] : -1;
    if (aboveVol >= belowVol && vaHighIdx < bins - 1) {
      vaHighIdx += 1;
      vaVol += volArr[vaHighIdx];
    } else if (vaLowIdx > 0) {
      vaLowIdx -= 1;
      vaVol += volArr[vaLowIdx];
    } else {
      break;
    }
  }

  const poc = span > 0 ? lo + (pocIdx + 0.5) * step : lo;
  const val = span > 0 ? lo + vaLowIdx * step : lo;
  const vah = span > 0 ? lo + (vaHighIdx + 1) * step : hi;

  const profile: VolumeProfileBin[] = [];
  for (let k = 0; k < bins; k++) {
    const low = span > 0 ? lo + k * step : lo;
    const high = span > 0 ? lo + (k + 1) * step : hi;
    profile.push({
      price: round2((low + high) / 2),
      low: round2(low),
      high: round2(high),
      volume: Math.round(volArr[k]),
      buyVolume: Math.round(buyArr[k]),
      sellVolume: Math.round(sellArr[k]),
      isPoc: k === pocIdx,
      inValueArea: k >= vaLowIdx && k <= vaHighIdx,
    });
  }

  return {
    vwap: round2(vwap),
    poc: round2(poc),
    vah: round2(vah),
    val: round2(val),
    cvd: Math.round(cvd),
    buyPct: up + down > 0 ? round2((up / (up + down)) * 100) : null,
    volume: Math.round(volume),
    bars: bars.length,
    atr: round2(atr),
    atrPct: round2(atrPct),
    profile,
  };
}

/**
 * Evaluates the 5 directional order-flow confluence checks with neutral bands.
 */
export function evaluateConfluence(
  stock: Pick<RawFlowStock, 'ltp' | 'vwap' | 'poc' | 'buyPct' | 'cvd' | 'volume' | 'imb' | 'chgPct'>,
  bands = NEUTRAL_BANDS,
): ConfluenceResult {
  const checks: ConfluenceCheck[] = [];
  const ltp = stock.ltp;
  const pctFrom = (level: number | null) =>
    isNum(ltp) && ltp > 0 && isNum(level) && level > 0 ? ((ltp - level) / level) * 100 : null;

  const vwapDir = classifySigned(pctFrom(stock.vwap), bands.pricePct);
  if (vwapDir !== null) checks.push(makeCheck('vwap', 'LTP > VWAP', vwapDir));

  const pocDir = classifySigned(pctFrom(stock.poc), bands.pricePct);
  if (pocDir !== null) checks.push(makeCheck('poc', 'LTP > POC', pocDir));

  const buyDir = classifySigned(isNum(stock.buyPct) ? stock.buyPct - 50 : null, bands.buyPct);
  if (buyDir !== null) checks.push(makeCheck('buy_pct', 'Buy% > 50%', buyDir));

  const cvdBand = isNum(stock.volume) && stock.volume > 0 ? stock.volume * bands.cvdVolFrac : 0;
  const cvdDir = classifySigned(stock.cvd, cvdBand);
  if (cvdDir !== null) checks.push(makeCheck('cvd', 'CVD > 0', cvdDir));

  const imbNorm = normalizeImbPct(stock.imb);
  const imbDir = classifySigned(imbNorm, bands.imbPct);
  if (imbDir !== null) {
    checks.push(makeCheck('imb', 'Book Imb > 0', imbDir));
  } else if (isNum(stock.chgPct)) {
    const flowDir = classifySigned(stock.chgPct, 0);
    if (flowDir !== null) checks.push(makeCheck('flow', 'Momentum > 0', flowDir));
  }

  const bull = checks.filter((c) => c.dir > 0).length;
  const bear = checks.filter((c) => c.dir < 0).length;
  const neutral = checks.length - bull - bear;
  const n = checks.length;
  const score = bull - bear;
  const side: FlowSide = score > 0 ? 'BULL' : score < 0 ? 'BEAR' : 'FLAT';
  const agree = side === 'BULL' ? bull : side === 'BEAR' ? bear : Math.max(bull, bear);

  return {
    bull,
    bear,
    neutral,
    n,
    agree,
    score,
    side,
    imb: stock.imb ?? null,
    checks,
    notionalFlow: (stock.cvd ?? 0) * (ltp || 0),
  };
}

export function computeOBDistance(ltp: number, ob: { bot: number; top: number }): number {
  if (ltp >= ob.bot && ltp <= ob.top) return 0;
  if (ltp > ob.top) return Number((((ltp - ob.top) / ltp) * 100).toFixed(3));
  return Number((((ob.bot - ltp) / ltp) * 100).toFixed(3));
}

export function scoreOBQuality(
  ob: { bull: boolean; top: number; bot: number; str: number },
  ctx: { atr: number; ageBars: number; ltp: number; vwap: number | null },
): { quality: number; notes: string[]; zoneAtr: number | null } {
  let q = 100;
  const notes: string[] = [];
  const zoneAtr = ctx.atr > 0 ? (ob.top - ob.bot) / ctx.atr : null;
  if (zoneAtr !== null) {
    if (zoneAtr < OB_RULES.idealZoneAtr[0]) {
      q -= 10;
      notes.push('thin zone');
    } else if (zoneAtr >= OB_RULES.idealZoneAtr[1]) {
      q -= 10;
      notes.push('wide zone');
    }
  }
  if (ctx.ageBars >= OB_RULES.staleBars) {
    q -= 25;
    notes.push('stale');
  } else if (ctx.ageBars >= OB_RULES.agingBars) {
    q -= 10;
    notes.push('aging');
  }
  if (ob.str >= OB_RULES.extremeImpulse) {
    q -= 35;
    notes.push('extreme impulse');
  } else if (ob.str >= OB_RULES.strongImpulse) {
    q -= 20;
    notes.push('strong impulse');
  }
  if (isNum(ctx.vwap) && ctx.vwap > 0 && ctx.ltp > 0) {
    const withVwap = ob.bull ? ctx.ltp > ctx.vwap : ctx.ltp < ctx.vwap;
    if (!withVwap) {
      q -= 15;
      notes.push('against VWAP');
    }
  }
  return {
    quality: Math.max(0, q),
    notes,
    zoneAtr: zoneAtr === null ? null : round2(zoneAtr),
  };
}

/**
 * Detects institutional Order Blocks (supply/demand origin zones) on closed candles
 * using a trailing 14-bar ATR (no lookahead) and 7-candle structural break.
 */
export function detectOrderBlocks(
  rawCandles: FlowCandle[],
  options: { maxBlocks?: number; atrLookback?: number; ltp?: number; vwap?: number | null } = {},
): OrderBlock[] {
  const candles = rawCandles.filter(
    (c) => isNum(c.o) && isNum(c.h) && isNum(c.l) && isNum(c.c) && c.h >= c.l,
  );
  if (candles.length < 8) return [];

  const maxBlocks = options.maxBlocks ?? 4;
  const atrLookback = Math.max(1, options.atrLookback ?? OB_RULES.atrLookback);
  const ltp = options.ltp ?? candles[candles.length - 1].c;

  // Prefix sums of candle ranges for O(1) trailing averages
  const rangePrefix: number[] = [0];
  for (const c of candles) {
    rangePrefix.push(rangePrefix[rangePrefix.length - 1] + Math.max(0, c.h - c.l));
  }
  const trailingAvgRange = (idx: number): number => {
    const start = Math.max(0, idx - atrLookback);
    const count = idx - start;
    const avg = count > 0 ? (rangePrefix[idx] - rangePrefix[start]) / count : 0;
    return avg > 0 ? avg : Math.max(1e-6, Math.abs(candles[idx].c) * 0.0005);
  };

  const currentAtr = trailingAvgRange(candles.length - 1);
  const candidates: OrderBlock[] = [];

  for (let l = 3; l < candles.length - 1; l++) {
    const r = candles[l];
    const avgRange = trailingAvgRange(l);
    const prevWindow = candles.slice(Math.max(0, l - 6), l + 1);
    const nextWindow = candles.slice(l + 1, l + 4);
    if (nextWindow.length === 0) continue;

    for (const bull of [true, false]) {
      // Bullish OB requires a down candle; Bearish OB requires an up candle
      if (bull ? r.c >= r.o : r.c <= r.o) continue;

      const extremeClose = bull
        ? Math.max(...nextWindow.map((c) => c.c))
        : Math.min(...nextWindow.map((c) => c.c));

      const brokeStructure = bull
        ? extremeClose > Math.max(...prevWindow.map((c) => c.h))
        : extremeClose < Math.min(...prevWindow.map((c) => c.l));

      const move = bull ? extremeClose - r.l : r.h - extremeClose;
      if (!brokeStructure || move < 1.8 * avgRange) continue;

      const breakOffset = nextWindow.findIndex((c) => c.c === extremeClose);
      const breakIdx = l + 1 + Math.max(0, breakOffset);
      const top = round2(r.h);
      const bot = round2(r.l);
      const postBreak = candles.slice(breakIdx + 1);

      const mit = postBreak.some((c) => (bull ? c.l <= top : c.h >= bot));
      const invalidated = postBreak.some((c) => (bull ? c.c < bot : c.c > top));
      const vol = nextWindow
        .slice(0, breakIdx - l)
        .reduce((sum, c) => sum + (c.v || 0), r.v || 0);
      const str = round2(move / avgRange);
      const distPct = computeOBDistance(ltp, { bot, top });

      const status: OrderBlockStatus = invalidated
        ? 'MITIGATED'
        : distPct === 0
          ? 'IN_ZONE'
          : mit
            ? 'RETESTED_HELD'
            : 'UNTESTED';

      const ageBars = candles.length - 1 - l;
      const { quality, notes, zoneAtr } = scoreOBQuality(
        { bull, top, bot, str },
        { atr: currentAtr, ageBars, ltp, vwap: options.vwap ?? null },
      );

      const refStop = bull
        ? round2(bot - OB_RULES.stopAtr * currentAtr)
        : round2(top + OB_RULES.stopAtr * currentAtr);

      candidates.push({
        bull,
        side: bull ? 'BULL' : 'BEAR',
        action: bull ? 'BUY' : 'SELL',
        index: l,
        t: r.t,
        top,
        bot,
        mid: round2((top + bot) / 2),
        vol: Math.round(vol),
        str,
        mit,
        invalidated,
        breakIdx,
        status,
        distPct,
        quality,
        qualityNotes: notes,
        zoneAtr,
        refStop,
      });
    }
  }

  // Deduplicate overlapping same-side zones: unmitigated first, then highest str
  candidates.sort((a, b) => Number(a.mit) - Number(b.mit) || b.str - a.str);

  const selected: OrderBlock[] = [];
  for (const ob of candidates) {
    const overlaps = selected.some(
      (existing) =>
        existing.bull === ob.bull && ob.bot <= existing.top && ob.top >= existing.bot,
    );
    if (!overlaps && selected.length < maxBlocks) {
      selected.push(ob);
    }
  }

  return selected;
}

const STATUS_PRIORITY: Record<OrderBlockStatus, number> = {
  IN_ZONE: 0,
  UNTESTED: 1,
  RETESTED_HELD: 2,
  MITIGATED: 3,
};

/**
 * Picks the best actionable Order Block aligned with the stock's flow side,
 * applying the backtest hard filters (dist <= 1.5%, zone width <= 2.5 ATR).
 */
export function selectActionableOB(
  blocks: OrderBlock[],
  side: FlowSide,
  ltp: number,
): OrderBlock | null {
  if (side === 'FLAT' || blocks.length === 0) return null;
  const wantBull = side === 'BULL';
  const eligible = blocks.filter((ob) => {
    if (ob.bull !== wantBull) return false;
    if (ob.invalidated || ob.status === 'MITIGATED') return false;
    if (wantBull && ltp < ob.bot) return false;
    if (!wantBull && ltp > ob.top) return false;
    if (ob.distPct > OB_RULES.maxDistPct) return false;
    if (ob.zoneAtr !== null && ob.zoneAtr > OB_RULES.maxZoneAtr) return false;
    return true;
  });

  if (eligible.length === 0) return null;
  eligible.sort(
    (a, b) =>
      STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status] ||
      b.quality - a.quality ||
      a.distPct - b.distPct,
  );
  return eligible[0];
}

function p90Abs(values: Array<number | null | undefined>, floor: number): number {
  const abs = values
    .filter(isNum)
    .map(Math.abs)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  if (!abs.length) return floor;
  const v = abs[Math.min(abs.length - 1, Math.floor(abs.length * 0.9))];
  return Math.max(floor, v);
}

/**
 * Computes Setup Score (0–100):
 *   60% Flow Strength + 20% Price Momentum (|chgPct| up to 5%) + 20% Aligned OB Proximity * quality
 */
export function computeSetupScore(
  strengthScore: number,
  chgPct: number,
  actionableOb: OrderBlock | null,
): number {
  const flowPts = Math.max(0, Math.min(100, strengthScore)) * 0.6;
  const momPts = clamp01(Math.abs(chgPct || 0) / 5) * 20;
  let obPts = 0;
  if (actionableOb) {
    let base = 5;
    if (actionableOb.status === 'IN_ZONE') base = 20;
    else if (actionableOb.status === 'RETESTED_HELD' && actionableOb.distPct <= 0.5) base = 17;
    else if (actionableOb.status === 'UNTESTED' && actionableOb.distPct <= 0.5) base = 15;
    else if (actionableOb.distPct <= 1.5) base = 10;
    obPts = base * (actionableOb.quality / 100);
  }
  return round1(flowPts + momPts + obPts);
}

/**
 * Scores and ranks the entire universe using relative P90 scaling across all 5 flow components.
 */
export function scoreAndRankUniverse(
  stocks: RawFlowStock[],
  sortMode: OrderFlowSortMode = 'SETUP_SCORE',
): {
  rankedStocks: RankedFlowStock[];
  topBull: RankedFlowStock[];
  topBear: RankedFlowStock[];
  sectors: string[];
} {
  if (!stocks.length) {
    return { rankedStocks: [], topBull: [], topBear: [], sectors: [] };
  }

  const confMap = new Map<string, ConfluenceResult>();
  for (const s of stocks) {
    confMap.set(s.symbol, evaluateConfluence(s));
  }

  const p90Flow = p90Abs(
    [...confMap.values()].map((c) => c.notionalFlow),
    1e-6,
  );
  const p90BuyEdge = p90Abs(
    stocks.map((s) => (isNum(s.buyPct) ? s.buyPct - 50 : null)),
    SCALE_FLOORS.buyEdge,
  );
  const p90Imb = p90Abs(
    [...confMap.values()].map((c) => normalizeImbPct(c.imb)),
    SCALE_FLOORS.imbPct,
  );

  const vwapDistPct = (s: RawFlowStock) =>
    isNum(s.vwap) && s.vwap > 0 && isNum(s.ltp) ? ((s.ltp - s.vwap) / s.vwap) * 100 : null;
  const vwapAtrUnits = (s: RawFlowStock) => {
    const d = vwapDistPct(s);
    return d !== null && isNum(s.atrPct) && s.atrPct > 0 ? d / s.atrPct : null;
  };
  const p90VwapAtr = p90Abs(stocks.map(vwapAtrUnits), SCALE_FLOORS.vwapAtr);
  const p90VwapPct = p90Abs(
    stocks.filter((s) => vwapAtrUnits(s) === null).map(vwapDistPct),
    SCALE_FLOORS.vwapPct,
  );

  const chgOrder = [...stocks]
    .sort((a, b) => (b.chgPct ?? 0) - (a.chgPct ?? 0))
    .map((s) => s.symbol);
  const chgRankMap = new Map(chgOrder.map((sym, idx) => [sym, idx + 1]));

  const ranked: RankedFlowStock[] = stocks.map((s) => {
    const conf = confMap.get(s.symbol)!;
    const dir = conf.side === 'BULL' ? 1 : conf.side === 'BEAR' ? -1 : 0;

    const confluencePts = conf.n > 0 ? (conf.agree / conf.n) * 40 : 0;
    const signedBuyEdge = ((isNum(s.buyPct) ? s.buyPct : 50) - 50) * dir;
    const buyDominancePts = clamp01(signedBuyEdge / p90BuyEdge) * 20;
    const cvdPts = clamp01((conf.notionalFlow * dir) / p90Flow) * 15;

    const imbNorm = normalizeImbPct(conf.imb);
    const depthPts =
      (imbNorm !== null ? clamp01((imbNorm * dir) / p90Imb) : 0.5) * 10;

    const vAtr = vwapAtrUnits(s);
    const vPct = vwapDistPct(s);
    const vwapPts =
      vAtr !== null
        ? clamp01((vAtr * dir) / p90VwapAtr) * 15
        : vPct !== null
          ? clamp01((vPct * dir) / p90VwapPct) * 15
          : 0;

    const strengthScore =
      dir === 0
        ? Math.round(confluencePts)
        : Math.round(confluencePts + buyDominancePts + cvdPts + depthPts + vwapPts);

    const actionableOb = s.actionableOb ?? selectActionableOB(s.orderBlocks, conf.side, s.ltp);
    const setupScore = computeSetupScore(strengthScore, s.chgPct, actionableOb);

    return {
      ...s,
      actionableOb,
      confluence: conf,
      side: conf.side,
      agree: conf.agree,
      strengthScore,
      setupScore,
      chgRank: chgRankMap.get(s.symbol) ?? stocks.length,
      tag: conf.side === 'FLAT' ? 'MIXED FLOW' : conf.side,
    };
  });

  const comparator = (a: RankedFlowStock, b: RankedFlowStock): number => {
    const dirFlowA = a.confluence.notionalFlow * (a.side === 'BEAR' ? -1 : 1);
    const dirFlowB = b.confluence.notionalFlow * (b.side === 'BEAR' ? -1 : 1);
    if (sortMode === 'MAX_GAINS') {
      return (
        Math.abs(b.chgPct) - Math.abs(a.chgPct) ||
        b.strengthScore - a.strengthScore ||
        dirFlowB - dirFlowA
      );
    }
    if (sortMode === 'FLOW_SCORE') {
      return (
        b.agree - a.agree ||
        b.strengthScore - a.strengthScore ||
        dirFlowB - dirFlowA ||
        Math.abs(b.chgPct) - Math.abs(a.chgPct)
      );
    }
    // SETUP_SCORE
    return (
      b.setupScore - a.setupScore ||
      b.agree - a.agree ||
      b.strengthScore - a.strengthScore ||
      dirFlowB - dirFlowA ||
      Math.abs(b.chgPct) - Math.abs(a.chgPct)
    );
  };

  ranked.sort(comparator);

  const topBull = ranked.filter((s) => s.side === 'BULL').slice(0, 12);
  const topBear = ranked.filter((s) => s.side === 'BEAR').slice(0, 12);

  topBull.forEach((s, i) => {
    s.tag = `BULLISH #${i + 1}`;
  });
  topBear.forEach((s, i) => {
    s.tag = `BEARISH #${i + 1}`;
  });

  const sectors = Array.from(new Set(stocks.map((s) => s.sector || 'Other'))).sort();

  return { rankedStocks: ranked, topBull, topBear, sectors };
}
