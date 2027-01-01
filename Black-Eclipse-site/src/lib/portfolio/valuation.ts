// Honest portfolio valuation status. A position with no live mark is shown as
// "Unpriced" and excluded from totals — it must never make the book look like
// it is worth $0 (or produce a fabricated -100% unrealized loss).

import type { PortfolioStats } from '@/hooks/use-portfolio-engine';

export interface ValuationSummary {
  /** True when every open holding is unpriced and there is no cash to value. */
  totalUnavailable: boolean;
  /** True when some (but not all, or cash exists) holdings are unpriced. */
  partial: boolean;
  unpricedCount: number;
  unpricedSymbols: string[];
}

type ValuationInput = Pick<PortfolioStats, 'holdings' | 'totalValue'> & {
  unpricedSymbols?: string[];
};

export function isHoldingPriced(h: { priced?: boolean; currentPrice?: number }): boolean {
  if (typeof h.priced === 'boolean') return h.priced;
  return typeof h.currentPrice === 'number' && Number.isFinite(h.currentPrice) && h.currentPrice > 0;
}

export function valuationSummary(stats: ValuationInput, cash = 0): ValuationSummary {
  const unpriced = stats.holdings.filter((h) => !isHoldingPriced(h));
  const symbols = unpriced.length > 0
    ? unpriced.map((h) => h.symbol)
    : (stats.unpricedSymbols ?? []);
  const unpricedCount = symbols.length;
  const totalUnavailable = stats.holdings.length > 0
    && unpriced.length === stats.holdings.length
    && Math.abs(cash) < 0.005;
  return {
    totalUnavailable,
    partial: unpricedCount > 0 && !totalUnavailable,
    unpricedCount,
    unpricedSymbols: symbols,
  };
}

export function valuationWarningText(summary: ValuationSummary): string | null {
  if (summary.unpricedCount === 0) return null;
  const names = summary.unpricedSymbols.join(', ');
  if (summary.totalUnavailable) return `Valuation unavailable — no live price for ${names}.`;
  return `Partial valuation — excludes ${summary.unpricedCount} unpriced holding${summary.unpricedCount === 1 ? '' : 's'}: ${names}.`;
}
