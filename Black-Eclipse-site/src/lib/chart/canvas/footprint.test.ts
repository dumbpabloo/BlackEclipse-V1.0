import { describe, expect, it } from 'vitest';
import { analyzeFootprintLevels, type FootprintColumnData } from './footprint';

function column(levels: Array<{ price: number; buy: number; sell: number }>, poc: number | null): FootprintColumnData {
  return {
    start: 0,
    end: 60_000,
    buy: levels.reduce((s, l) => s + l.buy, 0),
    sell: levels.reduce((s, l) => s + l.sell, 0),
    delta: levels.reduce((s, l) => s + l.buy - l.sell, 0),
    poc,
    high: levels[levels.length - 1]?.price ?? 0,
    low: levels[0]?.price ?? 0,
    levels: levels.map((l) => ({ ...l, buyCount: 1, sellCount: 1 })),
  };
}

describe('footprint v3 diagnostics', () => {
  it('flags horizontal and diagonal imbalances with a configurable ratio', () => {
    const sellTop = column(
      [
        { price: 100, buy: 1, sell: 10 },
        { price: 101, buy: 1, sell: 1 },
      ],
      100
    );
    const rowsSell = analyzeFootprintLevels(sellTop, { imbalanceRatio: 3 });
    expect(rowsSell[0].sellImbalance).toBe(true);
    expect(rowsSell[0].diagonalSell).toBe(true); // 10 >= buy above (1) * 3
    expect(rowsSell[0].isPoc).toBe(true);

    const buyBottom = column(
      [
        { price: 100, buy: 1, sell: 1 },
        { price: 101, buy: 12, sell: 1 },
      ],
      101
    );
    const rowsBuy = analyzeFootprintLevels(buyBottom, { imbalanceRatio: 3 });
    expect(rowsBuy[1].buyImbalance).toBe(true);
    expect(rowsBuy[1].diagonalBuy).toBe(true); // 12 >= sell below (1) * 3
    expect(rowsBuy[1].isPoc).toBe(true);
    expect(rowsBuy[0].buyImbalance).toBe(false);
  });

  it('respects a higher ratio threshold', () => {
    const col = column([{ price: 100, buy: 4, sell: 1 }], null);
    expect(analyzeFootprintLevels(col, { imbalanceRatio: 3 })[0].buyImbalance).toBe(true);
    expect(analyzeFootprintLevels(col, { imbalanceRatio: 5 })[0].buyImbalance).toBe(false);
  });
});
