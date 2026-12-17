import { describe, expect, it } from 'vitest';
import {
  createPaperAccount,
  executePaperOrder,
  loadPaperAccount,
  paperEquity,
  paperPositionPnl,
  PAPER_STORAGE_KEY,
  resetPaperAccount,
  savePaperAccount,
} from './paper-account';

function memoryStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => { data[key] = value; },
  };
}

describe('paper trading account', () => {
  it('fills buys, tracks average price and rejects insufficient cash', () => {
    let account = createPaperAccount(10_000);
    const first = executePaperOrder(account, { symbol: 'BTCUSDT', side: 'buy', qty: 1, price: 1000, ts: 1 });
    expect(first.error).toBeUndefined();
    account = first.account;
    expect(account.cash).toBe(9000);
    expect(account.positions.BTCUSDT).toMatchObject({ qty: 1, avgPrice: 1000 });
    const second = executePaperOrder(account, { symbol: 'BTCUSDT', side: 'buy', qty: 1, price: 2000, ts: 2 });
    account = second.account;
    expect(account.cash).toBe(7000);
    expect(account.positions.BTCUSDT.qty).toBe(2);
    expect(account.positions.BTCUSDT.avgPrice).toBeCloseTo(1500, 9);
    const tooBig = executePaperOrder(account, { symbol: 'ETHUSDT', side: 'buy', qty: 100, price: 1000 });
    expect(tooBig.error).toContain('Insufficient paper cash');
    expect(tooBig.account).toBe(account);
  });

  it('fills sells against an existing position and rejects selling nothing', () => {
    let account = createPaperAccount(10_000);
    const noPos = executePaperOrder(account, { symbol: 'AAPL', side: 'sell', qty: 1, price: 200 });
    expect(noPos.error).toContain('No paper position');
    account = executePaperOrder(account, { symbol: 'AAPL', side: 'buy', qty: 2, price: 200 }).account;
    const sold = executePaperOrder(account, { symbol: 'AAPL', side: 'sell', qty: 1, price: 220, ts: 10 });
    expect(sold.error).toBeUndefined();
    account = sold.account;
    expect(account.cash).toBe(10_000 - 400 + 220);
    expect(account.positions.AAPL).toMatchObject({ qty: 1, avgPrice: 200 });
    const close = executePaperOrder(account, { symbol: 'AAPL', side: 'sell', qty: 1, price: 230 });
    expect(close.account.positions.AAPL).toBeUndefined();
    expect(close.account.orders[0].side).toBe('sell');
  });

  it('rejects invalid orders and computes equity and PnL', () => {
    const account = createPaperAccount(5_000);
    expect(executePaperOrder(account, { symbol: 'BTC', side: 'buy', qty: 0, price: 100 }).error).toBeTruthy();
    expect(executePaperOrder(account, { symbol: 'BTC', side: 'buy', qty: 1, price: 0 }).error).toBeTruthy();
    const withPos = executePaperOrder(account, { symbol: 'BTCUSDT', side: 'buy', qty: 2, price: 100 }).account;
    expect(paperEquity(withPos, { BTCUSDT: 120 })).toBeCloseTo(5_000 + 40, 9);
    expect(paperEquity(withPos)).toBeCloseTo(5_000, 9);
    expect(paperPositionPnl(withPos, 'BTCUSDT', 120)).toEqual({ qty: 2, avgPrice: 100, pnl: 40 });
    expect(paperPositionPnl(withPos, 'BTCUSDT', null).pnl).toBeNull();
    expect(paperPositionPnl(withPos, 'ETHUSDT', 10).qty).toBe(0);
  });

  it('persists to storage and tolerates corrupt payloads', () => {
    const storage = memoryStorage();
    const account = executePaperOrder(createPaperAccount(), { symbol: 'BTCUSDT', side: 'buy', qty: 1, price: 100 }).account;
    savePaperAccount(account, storage);
    expect(storage.data[PAPER_STORAGE_KEY]).toBeTruthy();
    expect(loadPaperAccount(storage)).toEqual(account);
    const corrupt = memoryStorage({ [PAPER_STORAGE_KEY]: '{bad json' });
    expect(loadPaperAccount(corrupt)).toEqual(createPaperAccount());
    const reset = resetPaperAccount(storage);
    expect(reset.cash).toBe(100_000);
    expect(loadPaperAccount(storage)).toEqual(reset);
  });
});
