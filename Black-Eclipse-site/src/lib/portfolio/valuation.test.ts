import { describe, expect, it } from 'vitest';
import type { PortfolioStats } from '@/hooks/use-portfolio-engine';
import { isHoldingPriced, valuationSummary, valuationWarningText } from './valuation';

function holding(symbol: string, priced: boolean): PortfolioStats['holdings'][number] {
  return {
    symbol,
    name: symbol,
    currency: 'USD',
    currentPrice: priced ? 10 : 0,
    fxToUsd: 1,
    quantity: 1,
    avgCost: 8,
    value: priced ? 10 : 0,
    valueUsd: priced ? 10 : 0,
    unrealizedPnL: priced ? 2 : 0,
    unrealizedPnLUsd: priced ? 2 : 0,
    allocation: priced ? 100 : 0,
    realizedPnL: 0,
    realizedPnLUsd: 0,
    dividendIncome: 0,
    dividendIncomeUsd: 0,
    dayPct: 0,
    fxMissing: false,
    priced,
  };
}

function stats(holdings: PortfolioStats['holdings']): PortfolioStats {
  return {
    totalValue: holdings.filter((h) => h.priced).reduce((s, h) => s + h.valueUsd, 0),
    costBasis: 0,
    unrealizedPnL: 0,
    realizedPnL: 0,
    dividendsUsd: 0,
    roiPercent: 0,
    dailyChangeValue: 0,
    dailyChangePercent: 0,
    base: 'USD',
    unpricedCount: holdings.filter((h) => !h.priced).length,
    unpricedSymbols: holdings.filter((h) => !h.priced).map((h) => h.symbol),
    holdings,
  };
}

describe('portfolio valuation summary', () => {
  it('is OK when every holding is priced', () => {
    const v = valuationSummary(stats([holding('AAPL', true)]), 0);
    expect(v.totalUnavailable).toBe(false);
    expect(v.partial).toBe(false);
    expect(valuationWarningText(v)).toBeNull();
  });

  it('is UNAVAILABLE when every holding is unpriced and there is no cash', () => {
    const v = valuationSummary(stats([holding('FAKECO', false)]), 0);
    expect(v.totalUnavailable).toBe(true);
    expect(v.partial).toBe(false);
    expect(valuationWarningText(v)).toContain('Valuation unavailable');
    expect(valuationWarningText(v)).toContain('FAKECO');
  });

  it('is PARTIAL when some holdings are priced or cash exists', () => {
    const some = valuationSummary(stats([holding('AAPL', true), holding('FAKECO', false)]), 0);
    expect(some.totalUnavailable).toBe(false);
    expect(some.partial).toBe(true);
    expect(valuationWarningText(some)).toContain('excludes 1 unpriced holding');

    const withCash = valuationSummary(stats([holding('FAKECO', false)]), 500);
    expect(withCash.totalUnavailable).toBe(false);
    expect(withCash.partial).toBe(true);
  });

  it('falls back to currentPrice for legacy holdings without a priced flag', () => {
    expect(isHoldingPriced({ currentPrice: 12 })).toBe(true);
    expect(isHoldingPriced({ currentPrice: 0 })).toBe(false);
  });
});
