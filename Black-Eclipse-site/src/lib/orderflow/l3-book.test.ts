import { describe, expect, it } from 'vitest';
import {
  coinbaseProduct,
  normalizeCoinbaseL3Book,
  priceQueues,
  queueAtPrice,
  unavailableL3,
} from './l3-book';

describe('free L3 order-book connector', () => {
  it('resolves Coinbase products from chart symbols', () => {
    expect(coinbaseProduct('BTC')).toBe('BTC-USD');
    expect(coinbaseProduct('ETHUSDT')).toBe('ETH-USD');
    expect(coinbaseProduct('SOL-USDC')).toBe('SOL-USDC');
    expect(coinbaseProduct('')).toBe('');
  });

  it('normalises Coinbase level-3 books into per-order queues', () => {
    const snapshot = normalizeCoinbaseL3Book({
      sequence: 42,
      bids: [
        ['100', '1.5', 'b1'],
        ['100', '2', 'b2'],
        ['99.5', '3', 'b3'],
        ['bad', '1', 'x'],
      ],
      asks: [
        ['100.5', '1', 'a1'],
        ['101', '2', 'a2'],
      ],
    }, 'BTC-USD', 1234);
    expect(snapshot.available).toBe(true);
    expect(snapshot.source).toBe('coinbase-l3');
    expect(snapshot.ts).toBe(1234);
    expect(snapshot.sequence).toBe(42);
    expect(snapshot.bidOrders).toBe(3);
    expect(snapshot.askOrders).toBe(2);
    expect(snapshot.bidLevels).toBe(2);
    expect(snapshot.askLevels).toBe(2);
    expect(snapshot.bestBid).toBe(100);
    expect(snapshot.bestAsk).toBe(100.5);
    expect(snapshot.spread).toBeCloseTo(0.5, 9);
    expect(snapshot.bids[0]).toEqual({ price: 100, size: 1.5, orderId: 'b1' });
  });

  it('groups orders into price queues with FIFO order preserved', () => {
    const orders = [
      { price: 100, size: 1.5, orderId: 'b1' },
      { price: 100, size: 2, orderId: 'b2' },
      { price: 99.5, size: 3, orderId: 'b3' },
    ];
    const queues = priceQueues(orders, 'bid');
    expect(queues[0].price).toBe(100);
    expect(queues[0].size).toBe(3.5);
    expect(queues[0].orders.map((o) => o.orderId)).toEqual(['b1', 'b2']);
    expect(queueAtPrice(orders, 100).orders).toHaveLength(2);
    expect(queueAtPrice(orders, 100).size).toBe(3.5);
  });

  it('returns an honest unavailable snapshot', () => {
    const empty = normalizeCoinbaseL3Book({}, 'BTC-USD');
    expect(empty.available).toBe(false);
    expect(empty.reason).toBeTruthy();
    expect(unavailableL3('BTC-USD', 'down')).toMatchObject({ available: false, product: 'BTC-USD', reason: 'down' });
  });
});
