import { describe, expect, it } from 'vitest';
import {
  barsFromKlines,
  binanceInterval,
  binanceLimit,
  binanceSymbol,
  fetchBinanceKlines,
} from './binance-klines';

describe('binanceSymbol', () => {
  it('maps bases and quote forms to a USDT pair', () => {
    expect(binanceSymbol('BTC')).toBe('BTCUSDT');
    expect(binanceSymbol('btc-usd')).toBe('BTCUSDT');
    expect(binanceSymbol('ETHUSDT')).toBe('ETHUSDT');
    expect(binanceSymbol('SOLUSDC')).toBe('SOLUSDT');
  });

  it('returns null for equities', () => {
    expect(binanceSymbol('AAPL')).toBeNull();
    expect(binanceSymbol('MSFT')).toBeNull();
    expect(binanceSymbol('')).toBeNull();
  });
});

describe('binanceInterval', () => {
  it('maps chart intervals', () => {
    expect(binanceInterval('1m')).toBe('1m');
    expect(binanceInterval('1H')).toBe('1h');
    expect(binanceInterval('60m')).toBe('1h');
    expect(binanceInterval('1D')).toBe('1d');
    expect(binanceInterval('1W')).toBe('1w');
    expect(binanceInterval('1s')).toBe('1s');
    expect(binanceInterval('2m')).toBeNull();
    expect(binanceInterval('nope')).toBeNull();
  });
});

describe('binanceLimit', () => {
  it('caps at Binance 1000 and scales with the range', () => {
    expect(binanceLimit('1d', '1m')).toBe(1000);
    expect(binanceLimit('1d', '5m')).toBe(290);
    expect(binanceLimit('3mo', '1d')).toBe(92);
  });
});

describe('barsFromKlines', () => {
  it('parses OHLCV arrays and drops bad rows', () => {
    const bars = barsFromKlines([
      [1700000000000, '100', '110', '90', '105', '1234.5'],
      ['bad', 1, 2, 3, 4, 5],
      [1700000060000, 105, 112, 101, 111, 900],
    ]);
    expect(bars).toHaveLength(2);
    expect(bars[1]).toMatchObject({ open: 105, high: 112, low: 101, close: 111, volume: 900 });
    expect(bars[0].time).toBe(1700000000000);
    expect(Number.isFinite(Date.parse(bars[0].date))).toBe(true);
  });
});

describe('fetchBinanceKlines', () => {
  it('requests klines and returns a ticker', async () => {
    let seen = '';
    const fetcher = (async (url: string) => {
      seen = String(url);
      return {
        ok: true,
        json: async () => [
          [1700000000000, 1, 2, 0.5, 1.5, 10],
          [1700000060000, 1.5, 2.5, 1, 2, 12],
        ],
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const result = await fetchBinanceKlines('BTC', '1d', '1m', fetcher);
    expect(result?.ticker).toBe('BTCUSDT');
    expect(result?.bars).toHaveLength(2);
    expect(seen).toContain('symbol=BTCUSDT');
    expect(seen).toContain('interval=1m');
  });

  it('returns null for a non-crypto symbol without fetching', async () => {
    const result = await fetchBinanceKlines('AAPL', '1d', '1m');
    expect(result).toBeNull();
  });
});
