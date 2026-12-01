import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { OrderflowPanel, type OrderflowPanelProps } from './charts-orderflow';

const trades = [
  { ts: Date.parse('2026-11-30T15:30:00Z'), price: 100, qty: 5, side: 'buy' as const },
  { ts: Date.parse('2026-11-30T15:31:00Z'), price: 100.5, qty: 3, side: 'sell' as const },
  { ts: Date.parse('2026-11-30T15:32:00Z'), price: 101, qty: 2, side: 'buy' as const },
];

function render(overrides: Partial<OrderflowPanelProps> = {}): string {
  return renderToStaticMarkup(
    <OrderflowPanel
      symbol="AAPL"
      timeframe="1m"
      trades={trades}
      depth={null}
      tab="tape"
      capability={{ trades: true, depth: false }}
      onTab={() => {}}
      onClose={() => {}}
      onOpenStudies={() => {}}
      {...overrides}
    />,
  );
}

describe('orderflow panel', () => {
  it('renders the flow summary and tape rows from prints', () => {
    const html = render();
    expect(html).toContain('AAPL');
    expect(html).toContain('3 prints');
    expect(html).toContain('100.50');
    expect(html).toContain('Tape');
  });

  it('renders a price ladder when the ladder tab is active', () => {
    const html = render({ tab: 'ladder' });
    expect(html).toContain('taker volume');
    expect(html).toContain('101.00');
  });

  it('states that the depth heatmap needs stored snapshots', () => {
    const html = render({ tab: 'depth' });
    expect(html).toContain('needs stored book snapshots');
  });

  it('renders the values panel with POC and value area', () => {
    const html = render({ tab: 'values' });
    expect(html).toContain('POC');
    expect(html).toContain('VAH');
    expect(html).toContain('VAL');
  });

  it('waits honestly for liquidations', () => {
    const html = render({ tab: 'liq' });
    expect(html).toContain('Waiting for the next liquidation');
  });

  it('lists a real liquidation event', () => {
    const html = render({
      tab: 'liq',
      liquidations: [{
        id: 'BTCUSDT-1', ts: Date.parse('2026-11-30T15:30:00Z'), symbol: 'BTCUSDT',
        side: 'long', price: 58000, qty: 0.5, notional: 29000,
      }],
    });
    expect(html).toContain('LONG');
    expect(html).toContain('$29.0k');
  });

  it('is honest when the venue has no prints', () => {
    const html = render({ capability: { trades: false, depth: false }, trades: [] });
    expect(html).toContain('No stored prints');
    expect(html).not.toContain('3 prints');
  });
});
