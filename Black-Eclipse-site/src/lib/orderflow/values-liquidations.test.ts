import { describe, expect, it } from 'vitest';
import { buildLadder, valueArea } from './tape';
import { normalizeLiquidation, summarizeLiquidations } from './liquidations';

const trades = [
  { ts: 1_000, price: 100, qty: 50, side: 'buy' as const },
  { ts: 2_000, price: 101, qty: 5, side: 'sell' as const },
  { ts: 3_000, price: 102, qty: 2, side: 'buy' as const },
  { ts: 4_000, price: 99, qty: 3, side: 'sell' as const },
];

describe('valueArea', () => {
  it('puts the POC where the most volume traded and expands a value area', () => {
    const ladder = buildLadder(trades, { step: 1 });
    const value = valueArea(ladder, 1);
    expect(value.poc).toBe(100);
    expect(value.total).toBe(ladder.levels.reduce((sum, level) => sum + level.total, 0));
    expect(value.vah).toBe(102);
    expect(value.val).toBe(99);
    expect(value.hvn[0].price).toBe(100);
    expect(value.levels).toHaveLength(4);
  });

  it('is empty without prints', () => {
    expect(valueArea(buildLadder([], { step: 1 }))).toMatchObject({ poc: null, total: 0, levels: [] });
  });
});

describe('normalizeLiquidation', () => {
  const raw = {
    e: 'forceOrder',
    E: 1_700_000_000_000,
    o: { s: 'BTCUSDT', S: 'SELL', q: '0.5', p: '58000', T: 1_700_000_000_100, i: 7 },
  };

  it('maps a sell force order to a liquidated long', () => {
    expect(normalizeLiquidation(raw, 'BTCUSDT')).toMatchObject({
      symbol: 'BTCUSDT', side: 'long', price: 58000, qty: 0.5, notional: 29000,
    });
  });

  it('maps a buy force order to a liquidated short', () => {
    const short = { ...raw, o: { ...raw.o, S: 'BUY' } };
    expect(normalizeLiquidation(short)).toMatchObject({ side: 'short' });
  });

  it('drops another market and malformed events', () => {
    expect(normalizeLiquidation(raw, 'ETHUSDT')).toBeNull();
    expect(normalizeLiquidation({ e: 'forceOrder' })).toBeNull();
    expect(normalizeLiquidation(null)).toBeNull();
  });

  it('summarizes notional by side', () => {
    const a = normalizeLiquidation(raw)!;
    const b = normalizeLiquidation({ ...raw, o: { ...raw.o, S: 'BUY', p: '100', q: '2' } })!;
    expect(summarizeLiquidations([a, b])).toMatchObject({ longNotional: 29000, shortNotional: 200, total: 29200, count: 2 });
  });
});
