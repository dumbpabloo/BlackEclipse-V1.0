import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartsHeader } from './charts-header';
import { defaultChartsLayout } from '@/lib/charts/layout';

function render(overrides: Partial<Parameters<typeof ChartsHeader>[0]> = {}): string {
  const layout = defaultChartsLayout();
  return renderToStaticMarkup(
    <ChartsHeader
      layout={layout}
      price={212.34}
      changePercent={1.23}
      currency="$"
      leftOpen
      rightOpen
      onPickSymbol={() => {}}
      onTimeframe={() => {}}
      onChartType={() => {}}
      onToggleIndicator={() => {}}
      onTemplate={() => {}}
      onReset={() => {}}
      onToggleLeft={() => {}}
      onToggleRight={() => {}}
      onLive={() => {}}
      onZoomIn={() => {}}
      onZoomOut={() => {}}
      isLive
      {...overrides}
    />,
  );
}

describe('ChartsHeader', () => {
  it('renders the instrument, quote, timeframes and menu triggers', () => {
    const html = render();
    expect(html).toContain('AAPL');
    expect(html).toContain('212.34');
    expect(html).toContain('+1.23%');
    expect(html).toContain('1D');
    expect(html).toContain('Candles');
    expect(html).toContain('Indicators');
    expect(html).toContain('Templates');
  });

  it('falls back honestly when there is no quote', () => {
    const html = render({ price: null, changePercent: 0 });
    expect(html).toContain('—');
  });

  it('shows the active indicator count', () => {
    const layout = defaultChartsLayout({
      indicators: [{ id: 'ema', settings: { period: 50 } }, { id: 'rsi', settings: {} }],
    });
    const html = render({ layout });
    expect(html).toContain('Indicators (2)');
  });
});
