import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DomPanel, TapePanel } from './charts-dom';

const trades = [
  { ts: Date.parse('2026-11-30T15:30:00Z'), price: 100, qty: 5, side: 'buy' as const },
  { ts: Date.parse('2026-11-30T15:30:02Z'), price: 99.5, qty: 3, side: 'sell' as const },
  { ts: Date.parse('2026-11-30T15:30:04Z'), price: 100.5, qty: 9, side: 'buy' as const },
];

describe('DOM panel', () => {
  it('renders the ladder columns, prices and footer stats', () => {
    const html = renderToStaticMarkup(
      <DomPanel symbol="BTCUSDT" timeframe="1m" trades={trades} depth={null} onStudies={() => {}} />,
    );
    expect(html).toContain('BTCUSDT');
    expect(html).toContain('Price');
    expect(html).toContain('100.50');
    expect(html).toContain('no book');
    expect(html).toContain('Spread');
    expect(html).toContain('DEMO PAPER');
    expect(html).toContain('Paper Buy');
  });

  it('says when there are no prints instead of inventing rows', () => {
    const html = renderToStaticMarkup(
      <DomPanel symbol="AAPL" timeframe="1D" trades={[]} depth={null} onStudies={() => {}} />,
    );
    expect(html).toContain('No prints for this market');
  });
});

describe('tape panel', () => {
  it('renders newest prints with time, price and size', () => {
    const html = renderToStaticMarkup(<TapePanel symbol="BTCUSDT" trades={trades} />);
    expect(html).toContain('tape');
    expect(html).toContain('100.50');
    expect(html).toContain('3 prints');
  });

  it('waits honestly when the tape is empty', () => {
    const html = renderToStaticMarkup(<TapePanel symbol="BTCUSDT" trades={[]} />);
    expect(html).toContain('Waiting for the next print');
  });
});
