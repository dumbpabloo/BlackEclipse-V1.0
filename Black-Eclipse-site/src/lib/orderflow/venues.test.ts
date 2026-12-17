import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchVenueDepth, fetchVenueTrades, isOrderflowVenue, resolveVenueTarget,
} from './venues';

function jsonResponse(body: unknown, ok = true, status = ok ? 200 : 500) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  }));
}

afterEach(() => { vi.restoreAllMocks(); });

describe('orderflow venue symbol resolution', () => {
  it('defaults to Binance and maps explicit venues to native tickers', () => {
    expect(resolveVenueTarget('BTCUSDT')).toEqual({ venue: 'binance', ticker: 'BTCUSDT' });
    expect(resolveVenueTarget('BTC/USDT', 'bybit')).toEqual({ venue: 'bybit', ticker: 'BTCUSDT' });
    expect(resolveVenueTarget('ETH-USD', 'okx')).toEqual({ venue: 'okx', ticker: 'ETH-USDT' });
    expect(resolveVenueTarget('BTC', 'mexc')).toEqual({ venue: 'mexc', ticker: 'BTCUSDT' });
    expect(resolveVenueTarget('ETHUSDT', 'hyperliquid')).toEqual({ venue: 'hyperliquid', ticker: 'ETH' });
    expect(resolveVenueTarget('BTCUSDT', 'kraken')).toBeNull();
    expect(resolveVenueTarget('', 'binance')).toBeNull();
    expect(isOrderflowVenue('bybit')).toBe(true);
    expect(isOrderflowVenue('kraken')).toBe(false);
  });
});

describe('orderflow venue REST adapters', () => {
  it('maps Bybit recent trades and orderbook', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('recent-trade')) {
        return jsonResponse({ retCode: 0, result: { list: [
          { execId: '1', price: '100.5', size: '2', side: 'Buy', time: '1700000000000' },
          { execId: '2', price: '100', size: '1', side: 'Sell', time: '1700000001000' },
        ] } });
      }
      return jsonResponse({ retCode: 0, result: { ts: 1700000002000, b: [['100', '5']], a: [['101', '4']] } });
    });
    const trades = await fetchVenueTrades('bybit', 'BTCUSDT', 50);
    expect(trades).toEqual([
      { ts: 1_700_000_000_000, price: 100.5, qty: 2, side: 'buy', tradeId: '1', venue: 'bybit' },
      { ts: 1_700_000_001_000, price: 100, qty: 1, side: 'sell', tradeId: '2', venue: 'bybit' },
    ]);
    const depth = await fetchVenueDepth('bybit', 'BTCUSDT', 50);
    expect(depth).toEqual({
      available: true, ts: 1_700_000_002_000, venue: 'bybit',
      bids: [{ price: 100, qty: 5 }], asks: [{ price: 101, qty: 4 }],
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.bybit.com/v5/market/recent-trade');
  });

  it('maps OKX trades and books and refuses non-zero codes', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/trades')) {
        return jsonResponse({ code: '0', data: [{ tradeId: 't1', px: '200', sz: '3', side: 'buy', ts: '1700000000000' }] });
      }
      return jsonResponse({ code: '0', data: [{ ts: '1700000001000', bids: [['199', '2', '0', '1']], asks: [['201', '4', '0', '1']] }] });
    });
    const trades = await fetchVenueTrades('okx', 'BTC-USDT', 100);
    expect(trades[0]).toMatchObject({ ts: 1_700_000_000_000, price: 200, qty: 3, side: 'buy', venue: 'okx' });
    const depth = await fetchVenueDepth('okx', 'BTC-USDT', 50);
    expect(depth.bids[0]).toEqual({ price: 199, qty: 2 });
    expect(depth.asks[0]).toEqual({ price: 201, qty: 4 });

    vi.spyOn(globalThis, 'fetch').mockImplementation(() => jsonResponse({ code: '51001', msg: 'bad instrument' }));
    await expect(fetchVenueTrades('okx', 'NOPE-USDT', 50)).rejects.toThrow(/bad instrument/);
  });

  it('maps Hyperliquid l2Book and recentTrades POST payloads', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { type?: string };
      if (body.type === 'recentTrades') {
        return jsonResponse([
          { coin: 'BTC', side: 'B', px: '50000', sz: '0.5', time: 1_700_000_000_000, hash: '0x1', tid: '7' },
          { coin: 'BTC', side: 'A', px: '49999', sz: '0.25', time: 1_700_000_001_000, hash: '0x2', tid: '8' },
        ]);
      }
      return jsonResponse({
        coin: 'BTC', time: 1_700_000_002_000,
        levels: [
          [{ px: '49999', sz: '2', n: 1 }],
          [{ px: '50000', sz: '3', n: 2 }],
        ],
      });
    });
    const trades = await fetchVenueTrades('hyperliquid', 'BTC', 50);
    expect(trades[0]).toMatchObject({ ts: 1_700_000_000_000, price: 50000, qty: 0.5, side: 'buy', venue: 'hyperliquid' });
    expect(trades[1]).toMatchObject({ side: 'sell', tradeId: '8' });
    const depth = await fetchVenueDepth('hyperliquid', 'BTC', 50);
    expect(depth).toEqual({
      available: true, ts: 1_700_000_002_000, venue: 'hyperliquid',
      bids: [{ price: 49999, qty: 2 }], asks: [{ price: 50000, qty: 3 }],
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain('api.hyperliquid.xyz/info');
  });

  it('maps MEXC and Binance-shaped responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
      if (String(url).includes('/trades')) {
        return jsonResponse([{ id: 9, time: 1_700_000_000_000, price: '10', qty: '2', isBuyerMaker: true }]);
      }
      return jsonResponse({ bids: [['9.9', '3']], asks: [['10.1', '4']] });
    });
    const trades = await fetchVenueTrades('mexc', 'BTCUSDT', 100);
    expect(trades[0]).toMatchObject({ side: 'sell', price: 10, qty: 2, venue: 'mexc' });
    const depth = await fetchVenueDepth('mexc', 'BTCUSDT', 100);
    expect(depth.bids[0].price).toBe(9.9);
  });
});
