import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MetricGrid } from './metric-grid';

const metrics = {
  total_return: 38.77,
  cagr: 92.23,
  max_drawdown: -6.84,
  trade_count: 32,
  sharpe: 1.62,
  calmar: 13.48,
  win_rate: 62.5,
  profit_factor: 4.3,
  volatility: 18.2,
};

describe('MetricGrid', () => {
  it('renders the eight primary cards, captions and P&L subline', () => {
    const html = renderToStaticMarkup(<MetricGrid metrics={metrics} initialCapital={10000} />);
    for (const label of [
      'Total Return',
      'Ann. Return',
      'Max Drawdown',
      'Total Trades',
      'Sharpe Ratio',
      'Calmar Ratio',
      'Win Rate',
      'Profit Factor',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('+38.77%');
    expect(html).toContain('+$3,877');
    expect(html).toContain('peak-to-trough');
    expect(html).toContain('Ann. Return / |MaxDD|');
    expect(html).toContain('All metrics');
    expect(html).toContain('Volatility');
  });

  it('shows UNAVAILABLE for missing metrics and keeps definitions as hover hints', () => {
    const html = renderToStaticMarkup(
      <MetricGrid
        metrics={{ total_return: 5 }}
        definitions={{ total_return: { definition: 'total return definition', method: 'daily' } }}
      />,
    );
    expect(html).toContain('UNAVAILABLE');
    expect(html).toContain('title="total return definition (daily)"');
    expect(html).toContain('+5.00%');
  });

  it('does not invent a P&L subline when initial capital is absent (share card)', () => {
    const html = renderToStaticMarkup(<MetricGrid metrics={metrics} />);
    expect(html).toContain('Total Return');
    expect(html).not.toContain('+$');
  });
});
