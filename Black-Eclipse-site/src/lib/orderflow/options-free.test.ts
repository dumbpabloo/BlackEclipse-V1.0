import { describe, expect, it } from 'vitest';
import {
  baseSymbol,
  normalizeCboeOptions,
  normalizeDeribitOptions,
  optionsSourceForSymbol,
  parseDeribitInstrument,
  parseOccOptionSymbol,
  unavailableOptions,
} from './options-free';

describe('free options connectors', () => {
  it('picks Deribit for crypto and CBOE for equities', () => {
    expect(optionsSourceForSymbol('BTCUSDT')).toBe('deribit');
    expect(optionsSourceForSymbol('eth')).toBe('deribit');
    expect(optionsSourceForSymbol('AAPL')).toBe('cboe');
    expect(baseSymbol('SOLUSDT')).toBe('SOL');
    expect(baseSymbol('BTC-USD')).toBe('BTC');
  });

  it('parses Deribit instruments and normalises chain + flow', () => {
    const parsed = parseDeribitInstrument('BTC-27DEC24-100000-C');
    expect(parsed).toMatchObject({ currency: 'BTC', strike: 100000, type: 'call', expiry: '2024-12-27' });
    expect(parseDeribitInstrument('bad')).toBeNull();

    const now = Date.UTC(2024, 11, 20);
    const book = [
      {
        instrument_name: 'BTC-27DEC24-100000-C',
        bid_price: 0.05, ask_price: 0.055, last_price: 0.052, mark_price: 0.053,
        mark_iv: 55.2, open_interest: 120, volume: 12, underlying_price: 95000,
      },
      {
        instrument_name: 'BTC-27DEC24-100000-P',
        bid_price: 0.04, ask_price: 0.045, mark_price: 0.042,
        mark_iv: 60, open_interest: 80, volume: 5, underlying_price: 95000,
      },
    ];
    const trades = {
      trades: [
        { instrument_name: 'BTC-27DEC24-100000-C', price: 0.051, amount: 3, direction: 'buy', timestamp: 1000, iv: 56 },
        { instrument_name: 'bad', price: 1, amount: 1, direction: 'sell', timestamp: 900 },
      ],
    };
    const payload = normalizeDeribitOptions({ bookSummary: book, trades, currency: 'BTC', now });
    expect(payload.available).toBe(true);
    expect(payload.source).toBe('deribit-public');
    expect(payload.spot).toBe(95000);
    expect(payload.chain).toHaveLength(2);
    expect(payload.chain[0]).toMatchObject({
      contract: 'BTC-27DEC24-100000-C', expiry: '2024-12-27', dte: 8, strike: 100000, type: 'call',
      iv: 0.552, openInterest: 120, volume: 12,
    });
    expect(payload.flow).toHaveLength(1);
    expect(payload.flow[0]).toMatchObject({
      contract: 'BTC-27DEC24-100000-C', type: 'call', strike: 100000, price: 0.051, qty: 3,
      side: 'buy', notional: 0.153, iv: 0.56,
    });
  });

  it('parses OCC symbols and normalises CBOE delayed chains', () => {
    const parsed = parseOccOptionSymbol('AAPL240621C00150000');
    expect(parsed).toMatchObject({ root: 'AAPL', strike: 150, type: 'call', expiry: '2024-06-21' });
    expect(parseOccOptionSymbol('short')).toBeNull();

    const payload = normalizeCboeOptions({
      data: {
        current_price: 210,
        options: [
          {
            option: 'AAPL240621C00150000', bid: 60, ask: 62, last_trade_price: 61, iv: 0.25,
            delta: 0.7, open_interest: 1000, volume: 50,
          },
          {
            option: 'AAPL240621P00150000', bid: 5, ask: 5.4, last_trade_price: 5.2, iv: 0.28,
            delta: -0.3, open_interest: 800, volume: 30,
          },
        ],
      },
    }, 'AAPL', Date.UTC(2024, 5, 1));
    expect(payload.available).toBe(true);
    expect(payload.source).toBe('cboe-delayed');
    expect(payload.chain).toHaveLength(2);
    expect(payload.chain[0]).toMatchObject({ contract: 'AAPL240621C00150000', type: 'call', strike: 150 });
    expect(payload.chain[0].mark).toBeCloseTo(61, 9);
    expect(payload.chain[1].type).toBe('put');
    expect(payload.flow).toEqual([]);
  });

  it('returns explicit unavailable payloads for empty data', () => {
    const empty = normalizeDeribitOptions({ bookSummary: [], currency: 'BTC' });
    expect(empty.available).toBe(false);
    expect(empty.reason).toBeTruthy();
    const unavailable = unavailableOptions('cboe-delayed', 'AAPL', 'down');
    expect(unavailable).toMatchObject({ available: false, source: 'cboe-delayed', reason: 'down', chain: [] });
  });
});
