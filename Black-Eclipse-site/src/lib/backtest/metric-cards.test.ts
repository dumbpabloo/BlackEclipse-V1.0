import { describe, expect, it } from 'vitest';
import { PRIMARY_METRIC_CARDS, formatPnlCaption, resolveMetricCard } from './metric-cards';

function spec(key: string) {
  const found = PRIMARY_METRIC_CARDS.find((card) => card.key === key);
  if (!found) throw new Error(`missing spec ${key}`);
  return found;
}

const metrics = {
  total_return: 38.77,
  cagr: 92.23,
  max_drawdown: -6.84,
  trade_count: 32,
  sharpe: 1.62,
  calmar: 13.48,
  win_rate: 62.5,
  profit_factor: 4.3,
};

describe('resolveMetricCard', () => {
  it('formats the eight primary cards with label, value, caption and tone', () => {
    expect(resolveMetricCard(spec('total_return'), metrics, 10000)).toMatchObject({
      label: 'Total Return',
      valueText: '+38.77%',
      sub: '+$3,877',
      tone: 'positive',
      unavailable: false,
    });
    expect(resolveMetricCard(spec('cagr'), metrics)).toMatchObject({
      label: 'Ann. Return',
      valueText: '+92.23%',
      sub: 'annualized',
      tone: 'positive',
    });
    expect(resolveMetricCard(spec('max_drawdown'), metrics)).toMatchObject({
      valueText: '6.84%',
      sub: 'peak-to-trough',
      tone: 'neutral',
    });
    expect(resolveMetricCard(spec('trade_count'), metrics)).toMatchObject({
      valueText: '32',
      sub: 'completed trades',
      tone: 'neutral',
    });
    expect(resolveMetricCard(spec('sharpe'), metrics)).toMatchObject({
      valueText: '1.62',
      sub: 'risk-adj. return',
      tone: 'positive',
    });
    expect(resolveMetricCard(spec('calmar'), metrics)).toMatchObject({
      valueText: '13.48',
      sub: 'Ann. Return / |MaxDD|',
      tone: 'positive',
    });
    expect(resolveMetricCard(spec('win_rate'), metrics)).toMatchObject({
      valueText: '62.50%',
      sub: 'winning trades',
      tone: 'neutral',
    });
    expect(resolveMetricCard(spec('profit_factor'), metrics)).toMatchObject({
      valueText: '4.30',
      tone: 'positive',
    });
  });

  it('marks negative directional metrics negative and keeps ratios unsigned', () => {
    const losing = { total_return: -12.5, sharpe: -0.8, profit_factor: -1.2 };
    expect(resolveMetricCard(spec('total_return'), losing, 10000)).toMatchObject({
      valueText: '-12.50%',
      sub: '-$1,250',
      tone: 'negative',
    });
    expect(resolveMetricCard(spec('sharpe'), losing)).toMatchObject({
      valueText: '-0.80',
      tone: 'negative',
    });
    expect(resolveMetricCard(spec('profit_factor'), losing)).toMatchObject({
      valueText: '-1.20',
      tone: 'negative',
    });
  });

  it('renders UNAVAILABLE when the runtime does not return a metric', () => {
    const card = resolveMetricCard(spec('sharpe'), { sharpe: null });
    expect(card).toMatchObject({
      valueText: 'UNAVAILABLE',
      tone: 'neutral',
      unavailable: true,
    });
    expect(resolveMetricCard(spec('total_return'), {}).valueText).toBe('UNAVAILABLE');
    expect(resolveMetricCard(spec('trade_count'), { trade_count: Number.NaN }).unavailable).toBe(true);
  });

  it('omits the P&L caption without a usable initial capital', () => {
    const onlyReturn = { total_return: 10 };
    expect(resolveMetricCard(spec('total_return'), onlyReturn).sub).toBeUndefined();
    expect(resolveMetricCard(spec('total_return'), onlyReturn, 0).sub).toBeUndefined();
    expect(resolveMetricCard(spec('total_return'), onlyReturn, Number.NaN).sub).toBeUndefined();
    expect(resolveMetricCard(spec('total_return'), onlyReturn, 10000).sub).toBe('+$1,000');
  });
});

describe('formatPnlCaption', () => {
  it('formats signed dollar captions with thousands separators', () => {
    expect(formatPnlCaption(3877)).toBe('+$3,877');
    expect(formatPnlCaption(-1204)).toBe('-$1,204');
    expect(formatPnlCaption(0)).toBe('$0');
  });
});
