import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PaneSplitters } from './pane-splitters';

const panes = [
  { id: 'main', type: 'main' as const, height: 0.6 },
  { id: 'volume', type: 'volume' as const, height: 0.14 },
  { id: 'ind-rsi', type: 'indicator' as const, indicatorId: 'rsi', height: 0.26 },
];

describe('PaneSplitters', () => {
  it('renders one separator per auxiliary pane', () => {
    const html = renderToStaticMarkup(<PaneSplitters panes={panes} onResize={() => {}} />);
    expect(html.match(/role="separator"/g)).toHaveLength(2);
    expect(html).toContain('Resize volume pane');
    expect(html).toContain('Resize indicator pane');
  });

  it('renders nothing for a single pane', () => {
    const html = renderToStaticMarkup(<PaneSplitters panes={[panes[0]]} onResize={() => {}} />);
    expect(html).toBe('');
  });

  it('positions the first handle inside the plot band', () => {
    const html = renderToStaticMarkup(<PaneSplitters panes={panes} onResize={() => {}} />);
    // 3% top margin + 91% band * 60% main pane ≈ 57.6%.
    expect(html).toContain('top:57.6%');
  });
});
