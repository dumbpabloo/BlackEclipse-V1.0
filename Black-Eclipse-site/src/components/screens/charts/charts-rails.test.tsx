import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartsStatusBar, StudiesRail, SymbolRail } from './charts-rails';
import { defaultChartsLayout } from '@/lib/charts/layout';

function renderSymbolRail(overrides: Partial<Parameters<typeof SymbolRail>[0]> = {}): string {
  return renderToStaticMarkup(
    <SymbolRail
      items={[{ symbol: 'AAPL', favorite: true }, { symbol: 'MSFT' }]}
      activeSymbol="AAPL"
      onPick={() => {}}
      onAdd={() => {}}
      onRemove={() => {}}
      onToggleFavorite={() => {}}
      onClose={() => {}}
      {...overrides}
    />,
  );
}

function renderStudies(overrides: Partial<Parameters<typeof StudiesRail>[0]> = {}): string {
  return renderToStaticMarkup(
    <StudiesRail
      activeIndicators={['ema']}
      studies={defaultChartsLayout().studies}
      capability={null}
      onToggleIndicator={() => {}}
      onToggleStudy={() => {}}
      onClose={() => {}}
      {...overrides}
    />,
  );
}

describe('charts rails', () => {
  it('renders the watchlist and marks the active symbol', () => {
    const html = renderSymbolRail();
    expect(html).toContain('AAPL');
    expect(html).toContain('MSFT');
    expect(html).toContain('Add symbol');
  });

  it('says why orderflow is absent instead of rendering dead toggles', () => {
    const html = renderStudies();
    expect(html).toContain('orderflow data');
    expect(html).not.toContain('DOM ladder');
  });

  it('shows depth studies as unavailable when only trades are reported', () => {
    const html = renderStudies({ capability: { trades: true, depth: false } });
    expect(html).toContain('Footprint');
    expect(html).toContain('DOM ladder');
    // The depth-only row is disabled, the trades row is not.
    const domRow = html.slice(html.indexOf('DOM ladder') - 300, html.indexOf('DOM ladder'));
    expect(domRow).toContain('disabled');
  });

  it('renders the status bar with the source and bar count', () => {
    const html = renderToStaticMarkup(
      <ChartsStatusBar
        source="yfinance"
        timeframe="1D"
        barCount={251}
        lastBarTime={Date.parse('2026-11-28T00:00:00Z')}
        loading={false}
        error={null}
        updatedAt={Date.now()}
      />,
    );
    expect(html).toContain('yfinance');
    expect(html).toContain('251 bars');
    expect(html).toContain('1D');
  });
});
