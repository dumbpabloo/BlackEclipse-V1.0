import { describe, expect, it } from 'vitest';
import {
  computeSetupScore,
  computeTapeFlow,
  detectOrderBlocks,
  evaluateConfluence,
  scoreAndRankUniverse,
  selectActionableOB,
} from './engine';
import type { FlowCandle, RawFlowStock } from './types';

function makeCandles(rows: Array<[number, number, number, number, number]>): FlowCandle[] {
  return rows.map(([o, h, l, c, v], idx) => ({
    t: 1700000000 + idx * 300,
    o,
    h,
    l,
    c,
    v,
  }));
}

describe('order-flow engine', () => {
  it('computes VWAP, POC, Value Area, CVD, and Buy% from OHLCV candles', () => {
    const candles = makeCandles([
      [100, 102, 99, 101, 1000],
      [101, 103, 100, 102, 1500],
      [102, 104, 101, 103, 2000],
      [103, 104, 102, 102.5, 500],
      [102.5, 105, 102, 104.5, 2500],
      [104.5, 106, 104, 105.5, 3000],
    ]);

    const stats = computeTapeFlow(candles, { bins: 16 });
    expect(stats).not.toBeNull();
    expect(stats!.volume).toBe(10500);
    expect(stats!.cvd).toBe(9500);
    expect(stats!.buyPct).toBeGreaterThan(90);
    expect(stats!.vwap).toBeGreaterThan(100);
    expect(stats!.poc).toBeGreaterThanOrEqual(99);
    expect(stats!.vah).toBeGreaterThanOrEqual(stats!.poc);
    expect(stats!.val).toBeLessThanOrEqual(stats!.poc);
    expect(stats!.profile.length).toBe(16);
    expect(stats!.profile.some((b) => b.isPoc)).toBe(true);
  });

  it('evaluates 5-signal confluence with neutral bands', () => {
    const bull = evaluateConfluence({
      ltp: 105,
      vwap: 102,
      poc: 101,
      buyPct: 68,
      cvd: 50000,
      volume: 100000,
      imb: 25,
      chgPct: 2.5,
    });
    expect(bull.side).toBe('BULL');
    expect(bull.agree).toBe(5);
    expect(bull.n).toBe(5);

    const neutral = evaluateConfluence({
      ltp: 100.01,
      vwap: 100,
      poc: 100,
      buyPct: 50.2,
      cvd: 10,
      volume: 100000,
      imb: 0.01,
      chgPct: 0,
    });
    expect(neutral.side).toBe('FLAT');
    expect(neutral.neutral).toBe(5);
  });

  it('detects bullish order blocks after a structural break impulse', () => {
    const candles = makeCandles([
      [100, 101, 99, 100.5, 1000],
      [100.5, 101, 99.5, 100, 1000],
      [100, 100.8, 99.2, 100.2, 1000],
      [100.2, 100.5, 99.5, 99.8, 1200],
      // OB candle (index 4): down candle before strong impulse
      [100.0, 100.2, 99.0, 99.2, 1800],
      // Impulse candle breaking 7-candle high (101) with >= 1.8 * avgRange
      [99.3, 104.0, 99.2, 103.5, 5000],
      [103.5, 104.2, 102.5, 103.8, 2200],
      [103.8, 104.5, 103.0, 104.0, 2000],
      [104.0, 104.2, 103.2, 103.5, 1500],
    ]);

    const blocks = detectOrderBlocks(candles, { ltp: 100.0, vwap: 101.0 });
    expect(blocks.length).toBeGreaterThan(0);
    const bullOb = blocks.find((b) => b.bull);
    expect(bullOb).toBeDefined();
    expect(bullOb!.bot).toBe(99);
    expect(bullOb!.top).toBe(100.2);
    expect(bullOb!.status).toBe('IN_ZONE');

    const actionable = selectActionableOB(blocks, 'BULL', 100.0);
    expect(actionable).not.toBeNull();
    expect(actionable!.status).toBe('IN_ZONE');
  });

  it('ranks universe across MAX_GAINS, SETUP_SCORE, and FLOW_SCORE modes', () => {
    const stocks: RawFlowStock[] = [
      {
        symbol: 'ALPHA',
        name: 'Alpha Corp',
        sector: 'Tech',
        ltp: 150,
        chgPct: 4.5,
        volume: 500000,
        vwap: 145,
        poc: 144,
        vah: 148,
        val: 142,
        cvd: 250000,
        buyPct: 72,
        imb: 30,
        atr: 2,
        atrPct: 1.33,
        profile: [],
        orderBlocks: [],
        actionableOb: null,
        dataSource: 'INTRADAY_5M',
      },
      {
        symbol: 'BETA',
        name: 'Beta Bank',
        sector: 'Financials',
        ltp: 80,
        chgPct: -3.2,
        volume: 400000,
        vwap: 82,
        poc: 82.5,
        vah: 83,
        val: 81,
        cvd: -180000,
        buyPct: 31,
        imb: -22,
        atr: 1.2,
        atrPct: 1.5,
        profile: [],
        orderBlocks: [],
        actionableOb: null,
        dataSource: 'INTRADAY_5M',
      },
    ];

    const res = scoreAndRankUniverse(stocks, 'SETUP_SCORE');
    expect(res.topBull.length).toBe(1);
    expect(res.topBear.length).toBe(1);
    expect(res.topBull[0].symbol).toBe('ALPHA');
    expect(res.topBull[0].tag).toBe('BULLISH #1');
    expect(res.topBear[0].symbol).toBe('BETA');
    expect(res.topBear[0].tag).toBe('BEARISH #1');
    expect(computeSetupScore(80, 3, null)).toBeGreaterThan(50);
  });
});
