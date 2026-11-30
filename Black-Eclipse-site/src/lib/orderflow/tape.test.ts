import { describe, expect, it } from 'vitest';
import {
  bigPrints,
  buildLadder,
  buildTape,
  buildTpo,
  summarizeFlow,
} from './tape';

const trades = [
  { ts: 1_000, price: 100, qty: 5, side: 'buy' as const },
  { ts: 2_000, price: 100.5, qty: 3, side: 'sell' as const },
  { ts: 3_000, price: 101, qty: 2, side: 'buy' as const },
  { ts: 4_000, price: 100, qty: 1, side: 'sell' as const },
];

describe('buildTape', () => {
  it('returns newest prints first with notional', () => {
    const rows = buildTape(trades, 2);
    expect(rows).toHaveLength(2);
    expect(rows[0].ts).toBe(4_000);
    expect(rows[0].notional).toBe(100);
  });
});

describe('buildLadder', () => {
  it('bins prints by price and computes delta/poc', () => {
    const ladder = buildLadder(trades, { step: 0.5 });
    expect(ladder.levels.map((level) => level.price)).toEqual([101, 100.5, 100]);
    expect(ladder.buyVolume).toBe(7);
    expect(ladder.sellVolume).toBe(4);
    expect(ladder.delta).toBe(3);
    expect(ladder.poc).toBe(100);
    expect(ladder.levels[2]).toMatchObject({ buy: 5, sell: 1, total: 6, count: 2 });
  });

  it('caps levels around the POC', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      ts: i * 1_000, price: 100 + i, qty: i === 25 ? 100 : 1, side: 'buy' as const,
    }));
    const ladder = buildLadder(many, { step: 1, maxLevels: 10 });
    expect(ladder.levels).toHaveLength(10);
    expect(ladder.levels.some((level) => level.price === 125)).toBe(true);
  });
});

describe('buildTpo', () => {
  it('counts one TPO per period per price, 70% value area', () => {
    // Three 30-minute periods, all trading 100; period 2 also trades 101.
    const tpoTrades = [
      { ts: 0, price: 100, qty: 1, side: 'buy' as const },
      { ts: 30 * 60_000, price: 100, qty: 1, side: 'buy' as const },
      { ts: 30 * 60_000 + 1, price: 101, qty: 1, side: 'sell' as const },
      { ts: 60 * 60_000, price: 100, qty: 1, side: 'sell' as const },
    ];
    const tpo = buildTpo(tpoTrades, { step: 1 });
    expect(tpo.periods).toBe(3);
    expect(tpo.levels.find((level) => level.price === 100)?.count).toBe(3);
    expect(tpo.levels.find((level) => level.price === 101)?.count).toBe(1);
    expect(tpo.poc).toBe(100);
    expect(tpo.total).toBe(4);
    expect(tpo.valueLow).toBe(100);
    expect(tpo.valueHigh).toBe(100);
  });

  it('is empty without prints', () => {
    const tpo = buildTpo([]);
    expect(tpo.levels).toHaveLength(0);
    expect(tpo.poc).toBeNull();
  });
});

describe('bigPrints', () => {
  it('filters by notional and sorts biggest first', () => {
    const rows = bigPrints(
      [
        { ts: 1, price: 100, qty: 2_000, side: 'buy' },
        { ts: 2, price: 100, qty: 500, side: 'sell' },
      ],
      100_000
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].notional).toBe(200_000);
  });
});

describe('summarizeFlow', () => {
  it('computes buy/sell volumes, delta and buy share', () => {
    const flow = summarizeFlow(trades);
    expect(flow.buyVolume).toBe(7);
    expect(flow.sellVolume).toBe(4);
    expect(flow.delta).toBe(3);
    expect(flow.buyShare).toBeCloseTo(7 / 11);
    expect(flow.prints).toBe(4);
  });
});
