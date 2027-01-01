// ── Backtest stat-card definitions ──────────────────────────────────────────
// Pure mapping from the runtime's metric values to the display card model:
// label, signed/neutral value text, caption, tone and availability. Kept out
// of the component so the formatting rules can be unit-tested without a DOM.
//
// Only metrics the backtest engine actually returns are shown. Alpha/Beta and
// a Buy & hold benchmark need benchmark-aware engine support first; missing
// metrics render UNAVAILABLE, never a simulated value.

import { formatMetric } from './backtest-client';

export type MetricTone = 'positive' | 'negative' | 'neutral';
export type MetricTonePolicy = 'directional' | 'neutral';

export interface MetricCardSpec {
  key: string;
  label: string;
  caption?: string;
  tone?: MetricTonePolicy;
  /** Display the magnitude without a sign (e.g. max drawdown 6.84%). */
  magnitude?: boolean;
}

/** The 4 × 2 primary grid. */
export const PRIMARY_METRIC_CARDS: MetricCardSpec[] = [
  { key: 'total_return', label: 'Total Return', tone: 'directional' },
  { key: 'cagr', label: 'Ann. Return', caption: 'annualized', tone: 'directional' },
  { key: 'max_drawdown', label: 'Max Drawdown', caption: 'peak-to-trough', magnitude: true },
  { key: 'trade_count', label: 'Total Trades', caption: 'completed trades' },
  { key: 'sharpe', label: 'Sharpe Ratio', caption: 'risk-adj. return', tone: 'directional' },
  { key: 'calmar', label: 'Calmar Ratio', caption: 'Ann. Return / |MaxDD|', tone: 'directional' },
  { key: 'win_rate', label: 'Win Rate', caption: 'winning trades' },
  { key: 'profit_factor', label: 'Profit Factor', caption: 'gross profit / gross loss', tone: 'directional' },
];

/** Remaining default metrics, shown in the collapsed "All metrics" section. */
export const EXTRA_METRIC_CARDS: MetricCardSpec[] = [
  { key: 'volatility', label: 'Volatility', caption: 'annualized' },
  { key: 'sortino', label: 'Sortino Ratio', caption: 'downside risk-adj. return', tone: 'directional' },
  { key: 'expectancy', label: 'Expectancy', caption: 'mean net P&L per trade', tone: 'directional' },
  { key: 'avg_gross_exposure', label: 'Avg Exposure', caption: 'mean gross exposure' },
];

export interface ResolvedMetricCard {
  key: string;
  label: string;
  valueText: string;
  sub?: string;
  tone: MetricTone;
  unavailable: boolean;
}

/** `+$3,877` / `-$1,204` — the P&L behind the total-return percentage. */
export function formatPnlCaption(pnl: number): string {
  const rounded = Math.round(pnl);
  const amount = Math.abs(rounded).toLocaleString('en-US');
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
  return `${sign}$${amount}`;
}

export function resolveMetricCard(
  spec: MetricCardSpec,
  metrics: Record<string, number | null | undefined>,
  initialCapital?: number | null,
): ResolvedMetricCard {
  const raw = metrics[spec.key];
  const available = typeof raw === 'number' && Number.isFinite(raw);
  if (!available) {
    return {
      key: spec.key,
      label: spec.label,
      valueText: 'UNAVAILABLE',
      sub: spec.caption,
      tone: 'neutral',
      unavailable: true,
    };
  }

  const value = raw as number;
  let valueText: string;
  if (spec.magnitude) {
    valueText = formatMetric(spec.key, Math.abs(value));
  } else if (spec.tone === 'directional') {
    const formatted = formatMetric(spec.key, value);
    // Signed plus is for percent returns; ratios (Sharpe, Calmar, Profit
    // Factor) keep their plain numeric form and only carry the tone colour.
    valueText = value > 0 && formatted.endsWith('%') ? `+${formatted}` : formatted;
  } else {
    valueText = formatMetric(spec.key, value);
  }

  let sub = spec.caption;
  if (
    spec.key === 'total_return' &&
    typeof initialCapital === 'number' &&
    Number.isFinite(initialCapital) &&
    initialCapital > 0
  ) {
    sub = formatPnlCaption((initialCapital * value) / 100);
  }

  const tone: MetricTone =
    spec.tone === 'directional'
      ? value > 0
        ? 'positive'
        : value < 0
          ? 'negative'
          : 'neutral'
      : 'neutral';

  return {
    key: spec.key,
    label: spec.label,
    valueText,
    sub,
    tone,
    unavailable: false,
  };
}
