import { describe, expect, it } from 'vitest';
import { popularSymbols, searchLocalCatalog } from './symbol-catalog';

describe('symbol catalog', () => {
  it('finds a crypto pair from a bare base and ranks it first', () => {
    const rows = searchLocalCatalog('BTC');
    expect(rows[0]).toMatchObject({ symbol: 'BTCUSDT', marketId: 'CRYPTO' });
  });

  it('finds equities by ticker and by name', () => {
    expect(searchLocalCatalog('AAPL')[0]).toMatchObject({ symbol: 'AAPL', marketId: 'US' });
    expect(searchLocalCatalog('apple')[0]).toMatchObject({ symbol: 'AAPL' });
    expect(searchLocalCatalog('nvidia')[0].symbol).toBe('NVDA');
  });

  it('does not answer an empty query', () => {
    expect(searchLocalCatalog('')).toEqual([]);
  });

  it('offers a popular starting list', () => {
    const rows = popularSymbols(6);
    expect(rows).toHaveLength(6);
    expect(rows.some((row) => row.marketId === 'CRYPTO')).toBe(true);
    expect(rows.some((row) => row.marketId === 'US')).toBe(true);
  });
});
