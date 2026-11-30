import { describe, expect, it } from 'vitest';
import {
  buildFootprint,
  clusterScale,
  footprintImbalances,
  priceToTicks,
  profileRanges,
  roundToStepNearest,
  roundToStepSide,
  ticksToPrice,
  trackNakedPocs,
  volumeProfile,
  type TradePrint,
} from './index';

function trade(overrides: Partial<TradePrint>): TradePrint {
  return { time: 1_700_000_000_000, price: 100, qty: 1, side: 'buy', ...overrides };
}

describe('tick-safe price units', () => {
  it('maps prices to integer ticks and back without drift', () => {
    expect(priceToTicks(100.126, 0.01)).toBe(10013);
    expect(ticksToPrice(10013, 0.01)).toBe(100.13);
    expect(ticksToPrice(priceToTicks(0.12345678, 1e-8), 1e-8)).toBe(0.12345678);
    expect(ticksToPrice(priceToTicks(100.3, 0.25), 0.25)).toBe(100.25);
  });

  it('rounds a tie up for nearest binning', () => {
    expect(roundToStepNearest(100.5, 1)).toBe(101);
    expect(roundToStepNearest(100.49, 1)).toBe(100);
    expect(roundToStepNearest(100.124, 0.01)).toBe(100.12);
  });

  it('floors sells and ceils buys for ladder binning', () => {
    expect(roundToStepSide(100.126, 'sell', 0.01)).toBe(100.12);
    expect(roundToStepSide(100.126, 'buy', 0.01)).toBe(100.13);
  });
});

describe('footprint', () => {
  const trades: TradePrint[] = [
    trade({ time: 0, price: 100.0, qty: 2, side: 'buy' }),
    trade({ time: 1, price: 100.0, qty: 3, side: 'sell' }),
    trade({ time: 2, price: 100.5, qty: 4, side: 'buy' }),
    trade({ time: 2, price: 101.0, qty: 1, side: 'sell' }),
    trade({ time: 60_001, price: 101.0, qty: 7, side: 'buy' }),
  ];
  const columns = buildFootprint(trades, { bucketMs: 60_000, step: 0.5 });

  it('splits one bucket by bucket start and keeps order', () => {
    expect(columns.map((c) => c.start)).toEqual([0, 60_000]);
    expect(columns[0].end).toBe(60_000);
  });

  it('sums buy/sell per price and derives delta', () => {
    const first = columns[0];
    expect(first.buy).toBe(6);
    expect(first.sell).toBe(4);
    expect(first.delta).toBe(2);
    const at100 = first.levels.find((l) => l.price === 100);
    expect(at100).toMatchObject({ buy: 2, sell: 3, buyCount: 1, sellCount: 1 });
  });

  it('picks the highest-volume level as POC and ties to the higher price', () => {
    // 100 total 5, 100.5 total 4, 101 total 1 -> POC 100.
    expect(columns[0].poc).toBe(100);
    const tie = buildFootprint(
      [
        trade({ time: 0, price: 100, qty: 2 }),
        trade({ time: 0, price: 101, qty: 2 }),
      ],
      { bucketMs: 60_000, step: 1 }
    );
    expect(tie[0].poc).toBe(101);
  });

  it('keeps the column price range and per-kind maxima', () => {
    expect(columns[0].low).toBe(100);
    expect(columns[0].high).toBe(101);
    expect(columns[0].maxCluster).toEqual({ bidAsk: 4, volumeProfile: 5, deltaProfile: 4 });
  });

  it('does not synthesise empty buckets', () => {
    const gap = buildFootprint(
      [trade({ time: 0 }), trade({ time: 180_000 })],
      { bucketMs: 60_000, step: 1 }
    );
    expect(gap.map((c) => c.start)).toEqual([0, 180_000]);
  });

  it('returns levels ascending regardless of print order', () => {
    const [column] = buildFootprint(
      [
        trade({ time: 0, price: 101, qty: 1 }),
        trade({ time: 0, price: 100, qty: 1 }),
      ],
      { bucketMs: 60_000, step: 1 }
    );
    expect(column.levels.map((l) => l.price)).toEqual([100, 101]);
  });

  it('bins by side when asked, which moves edge prints', () => {
    const prints = [
      trade({ time: 0, price: 100.6, qty: 1, side: 'sell' }),
      trade({ time: 0, price: 100.6, qty: 1, side: 'buy' }),
    ];
    const nearest = buildFootprint(prints, { bucketMs: 60_000, step: 1 });
    expect(nearest[0].levels.map((l) => l.price)).toEqual([101]);
    const side = buildFootprint(prints, { bucketMs: 60_000, step: 1, sideRounding: true });
    expect(side[0].levels.map((l) => l.price)).toEqual([100, 101]);
  });
});

describe('cluster scaling', () => {
  it('normalises to the visible max, the candle, or a blend', () => {
    expect(clusterScale(10, 4, { mode: 'visibleRange' })).toBe(10);
    expect(clusterScale(10, 4, { mode: 'datapoint' })).toBe(4);
    expect(clusterScale(10, 4, { mode: 'hybrid', weight: 0.5 })).toBe(7);
    expect(clusterScale(0, 0, { mode: 'visibleRange' })).toBe(1);
  });
});

describe('diagonal imbalance', () => {
  it('flags a sell cell that dwarfs the buy cell one tick above', () => {
    const [column] = buildFootprint(
      [
        trade({ time: 0, price: 100, qty: 30, side: 'sell' }),
        trade({ time: 0, price: 101, qty: 10, side: 'buy' }),
        trade({ time: 0, price: 99, qty: 1, side: 'sell' }),
      ],
      { bucketMs: 60_000, step: 1 }
    );
    const marks = footprintImbalances(column, { thresholdPercent: 200 });
    expect(marks).toContainEqual({ price: 100, side: 'sell', ratioPercent: 300 });
    // buy at 101 vs sell at 102 (absent) -> ignored because zeros are ignored
    expect(marks.some((m) => m.side === 'buy')).toBe(false);
  });

  it('never compares a cell with itself at the column edge', () => {
    const [column] = buildFootprint(
      [trade({ time: 0, price: 100, qty: 5, side: 'buy' }), trade({ time: 0, price: 100, qty: 5, side: 'sell' })],
      { bucketMs: 60_000, step: 1 }
    );
    // A lone level has no diagonal neighbour, so no imbalance at any threshold.
    expect(footprintImbalances(column, { thresholdPercent: 10 })).toEqual([]);
  });

  it('respects the threshold', () => {
    const [column] = buildFootprint(
      [
        trade({ time: 0, price: 100, qty: 2, side: 'sell' }),
        trade({ time: 0, price: 101, qty: 1, side: 'buy' }),
      ],
      { bucketMs: 60_000, step: 1 }
    );
    expect(footprintImbalances(column, { thresholdPercent: 200 })).toEqual([]);
    expect(footprintImbalances(column, { thresholdPercent: 150 })).toHaveLength(1);
  });
});

describe('volume profile', () => {
  const trades: TradePrint[] = [
    trade({ time: 0, price: 100, qty: 5 }),
    trade({ time: 0, price: 101, qty: 3, side: 'sell' }),
    trade({ time: 0, price: 102, qty: 1 }),
    trade({ time: 0, price: 103, qty: 1 }),
  ];

  it('aggregates rows and finds the POC', () => {
    const profile = volumeProfile(trades, { step: 1 });
    expect(profile.total).toBe(10);
    expect(profile.poc).toBe(100);
    expect(profile.levels.map((l) => l.price)).toEqual([100, 101, 102, 103]);
  });

  it('expands the value area from the POC to the larger adjacent pair', () => {
    const profile = volumeProfile(trades, { step: 1, valueAreaPercent: 70 });
    // 100 = 5 (50%). Above pair 101+102 = 4, below pair absent -> take above.
    // 9/10 = 90% >= 70% -> area 100..102.
    expect(profile.valueArea).toMatchObject({ val: 100, vah: 102, targetPercent: 70 });
    expect(profile.valueArea?.volume).toBe(9);
  });

  it('expands downward when the lower pair is larger, without recounting the POC row', () => {
    const profile = volumeProfile(
      [
        trade({ time: 0, price: 90, qty: 2 }),
        trade({ time: 0, price: 91, qty: 2 }),
        trade({ time: 0, price: 100, qty: 5 }),
        trade({ time: 0, price: 101, qty: 1 }),
      ],
      { step: 1, valueAreaPercent: 70 }
    );
    expect(profile.valueArea).toMatchObject({ val: 90, vah: 100, volume: 9 });
  });

  it('honours the time window', () => {
    const windowed = volumeProfile(
      [
        trade({ time: 1_000, price: 100, qty: 1 }),
        trade({ time: 2_000, price: 200, qty: 1 }),
      ],
      { step: 1, from: 1_500, to: 2_500 }
    );
    expect(windowed.levels.map((l) => l.price)).toEqual([200]);
  });

  it('returns an empty profile for no prints', () => {
    const empty = volumeProfile([], { step: 0.5 });
    expect(empty).toMatchObject({ levels: [], total: 0, poc: null, valueArea: null });
  });
});

describe('naked POC lifecycle', () => {
  it('fills a POC when a later profile trades through it, else keeps it naked', () => {
    const lines = trackNakedPocs([
      { start: 0, low: 99, high: 101, poc: 100 },
      { start: 1, low: 99.5, high: 102, poc: 101.5 }, // covers 100 -> filled
      { start: 2, low: 102, high: 104, poc: 103 }, // does not cover 101.5
    ]);
    expect(lines[0]).toMatchObject({ price: 100, from: 0, to: 1, status: 'filled' });
    expect(lines[1]).toMatchObject({ price: 101.5, to: null, status: 'naked' });
    expect(lines[2]).toMatchObject({ price: 103, status: 'naked' });
  });

  it('never fills a POC with its own profile', () => {
    const lines = trackNakedPocs([{ start: 0, low: 90, high: 110, poc: 100 }]);
    expect(lines).toEqual([{ price: 100, from: 0, to: null, status: 'naked' }]);
  });

  it('derives ranges straight from footprint columns', () => {
    const columns = buildFootprint([trade({ price: 100, qty: 2 })], {
      bucketMs: 60_000,
      step: 1,
    });
    expect(profileRanges(columns)[0]).toMatchObject({ low: 100, high: 100, poc: 100 });
  });
});
