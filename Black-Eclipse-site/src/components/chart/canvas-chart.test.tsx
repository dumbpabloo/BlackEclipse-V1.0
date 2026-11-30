import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CanvasChart } from './canvas-chart';

const props = {
  symbol: 'AAPL',
  timeframe: '1D',
  chartType: 'candlestick' as const,
  indicators: [],
  bars: [],
};

describe('CanvasChart host', () => {
  it('renders a canvas with an accessible label', () => {
    const html = renderToStaticMarkup(<CanvasChart {...props} loading />);
    expect(html).toContain('<canvas');
    expect(html).toContain('AAPL 1D chart');
    expect(html).toContain('Loading AAPL');
  });

  it('renders an honest empty state when a symbol has no series', () => {
    const html = renderToStaticMarkup(<CanvasChart {...props} error="no series" />);
    expect(html).toContain('No price data');
    expect(html).toContain('no series');
  });

  it('does not render the empty state while loading', () => {
    const html = renderToStaticMarkup(<CanvasChart {...props} loading />);
    expect(html).not.toContain('No price data');
  });
});
