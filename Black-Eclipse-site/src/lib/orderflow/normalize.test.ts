import { describe, expect, it } from 'vitest';
import {
  dedupeTrades,
  hasRecentTrades,
  normalizeBinanceAggTrade,
  normalizeBinanceDepth,
} from './normalize';

describe('orderflow normalization', () => {
  it('maps a Binance aggTrade and its taker side', () => {
    const takerBuy = normalizeBinanceAggTrade(
      { e: 'aggTrade', E: 1, T: 1700000000000, p: '100.50', q: '2', m: false, a: 42 },
      'btcusdt'
    );
    expect(takerBuy).toEqual({
      symbol: 'BTCUSDT',
      venue: 'binance',
      ts: 1700000000000,
      price: 100.5,
      qty: 2,
      side: 'buy',
      tradeId: '42',
    });
    // m=true means the BUYER was the maker, so the taker sold.
    expect(normalizeBinanceAggTrade({ p: '1', q: '1', T: 1, m: true }, 'x')?.side).toBe('sell');
  });

  it('drops malformed prints instead of storing zeros', () => {
    expect(normalizeBinanceAggTrade(null, 'X')).toBeNull();
    expect(normalizeBinanceAggTrade({ p: '0', q: '1', T: 1 }, 'X')).toBeNull();
    expect(normalizeBinanceAggTrade({ p: '1', q: 'nope', T: 1 }, 'X')).toBeNull();
    expect(normalizeBinanceAggTrade({ p: '1', q: '1' }, 'X')).toBeNull();
  });

  it('keeps the top depth levels and drops bad rows', () => {
    const depth = normalizeBinanceDepth(
      { bids: [['100', '2'], ['99.5', '3'], ['bad', '1']], asks: [['101', '1']] },
      'btcusdt',
      'binance',
      10
    );
    expect(depth?.bids).toEqual([[100, 2], [99.5, 3]]);
    expect(depth?.asks).toEqual([[101, 1]]);
    expect(depth?.symbol).toBe('BTCUSDT');
  });

  it('dedupes by venue trade id and respects the batch cap', () => {
    const base = { symbol: 'BTCUSDT', venue: 'binance', ts: 1, price: 100, qty: 1, side: 'buy' as const };
    const deduped = dedupeTrades([
      { ...base, tradeId: '1' },
      { ...base, tradeId: '1' },
      { ...base, tradeId: '2' },
    ]);
    expect(deduped).toHaveLength(2);
    expect(dedupeTrades([{}, {}] as never, 1)).toHaveLength(1);
  });

  it('only reports fresh stored trades as available', () => {
    const now = 1_700_000_000_000;
    expect(hasRecentTrades(now - 1000, now)).toBe(true);
    expect(hasRecentTrades(now - 60 * 60_000, now)).toBe(false);
    expect(hasRecentTrades(null, now)).toBe(false);
  });
});
