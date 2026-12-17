import { afterEach, describe, expect, it } from 'vitest';
import {
  bufferVenueDepth,
  bufferVenueTrades,
  createStreamPersistBuffer,
  drainStreamPersistBuffer,
  streamPersistenceEnabled,
} from './stream-persist';
import type { VenueDepth, VenueTrade } from './venues';

function trade(overrides: Partial<VenueTrade> = {}): VenueTrade {
  return {
    ts: 1_700_000_000_000,
    price: 100,
    qty: 2,
    side: 'buy',
    tradeId: 't1',
    venue: 'bybit',
    ...overrides,
  };
}

function depth(overrides: Partial<VenueDepth> = {}): VenueDepth {
  return {
    available: true,
    ts: 1_700_000_000_000,
    venue: 'bybit',
    bids: [{ price: 99.5, qty: 3 }, { price: 99, qty: 0 }],
    asks: [{ price: 100.5, qty: 4 }],
    ...overrides,
  };
}

describe('live venue stream persistence buffer', () => {
  afterEach(() => { delete process.env.ORDERFLOW_STREAM_PERSIST; });

  it('normalizes venue trades and dedupes across calls', () => {
    const buffer = createStreamPersistBuffer();
    expect(bufferVenueTrades(buffer, [trade(), trade()], 'btcusdt')).toBe(1);
    expect(bufferVenueTrades(buffer, [trade()], 'BTCUSDT')).toBe(0);
    expect(bufferVenueTrades(buffer, [trade({ tradeId: 't2', side: 'sell', price: 101 })], 'BTCUSDT')).toBe(1);
    const drained = drainStreamPersistBuffer(buffer);
    expect(drained.trades).toHaveLength(2);
    expect(drained.trades[0]).toMatchObject({ symbol: 'BTCUSDT', venue: 'bybit', tradeId: 't1', side: 'buy' });
    expect(drained.trades[1].side).toBe('sell');
    expect(drainStreamPersistBuffer(buffer).trades).toHaveLength(0);
  });

  it('normalizes depth snapshots to tuple levels and throttles duplicates', () => {
    const buffer = createStreamPersistBuffer();
    expect(bufferVenueDepth(buffer, depth(), 'BTCUSDT')).toBe(true);
    expect(bufferVenueDepth(buffer, depth(), 'BTCUSDT')).toBe(false);
    expect(bufferVenueDepth(buffer, null, 'BTCUSDT')).toBe(false);
    const drained = drainStreamPersistBuffer(buffer);
    expect(drained.depth).toHaveLength(1);
    expect(drained.depth[0].bids).toEqual([[99.5, 3], [99, 0]]);
    expect(drained.depth[0].asks).toEqual([[100.5, 4]]);
  });

  it('is enabled by default and can be switched off with ORDERFLOW_STREAM_PERSIST=0', () => {
    delete process.env.ORDERFLOW_STREAM_PERSIST;
    expect(streamPersistenceEnabled()).toBe(true);
    process.env.ORDERFLOW_STREAM_PERSIST = '0';
    expect(streamPersistenceEnabled()).toBe(false);
  });
});
