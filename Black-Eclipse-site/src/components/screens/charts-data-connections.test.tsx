import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartsDataConnectionsPanel, FREE_DATA_CONNECTIONS, summarizeConnectionResponse } from './charts-data-connections';

describe('free data connections settings panel', () => {
  it('lists all no-key charts/orderflow connections', () => {
    const ids = FREE_DATA_CONNECTIONS.map((c) => c.id);
    for (const id of ['binance', 'bybit', 'okx', 'mexc', 'hyperliquid', 'deribit-options', 'cboe-options', 'coinbase-l3', 'binance-bars', 'yahoo-bars']) {
      expect(ids).toContain(id);
    }
    expect(FREE_DATA_CONNECTIONS.every((c) => c.endpoint.startsWith('/api/'))).toBe(true);
  });

  it('summarizes live, options, L3 and bars payloads honestly', () => {
    const live = FREE_DATA_CONNECTIONS.find((c) => c.id === 'binance')!;
    expect(summarizeConnectionResponse(live, { available: true, trades: [1, 2, 3], depth: { available: true }, venue: 'binance' }))
      .toEqual({ ok: true, message: '3 prints · depth ok · binance' });
    expect(summarizeConnectionResponse(live, { available: false, reason: 'blocked' }))
      .toEqual({ ok: false, message: 'blocked' });

    const options = FREE_DATA_CONNECTIONS.find((c) => c.id === 'deribit-options')!;
    expect(summarizeConnectionResponse(options, { available: true, chain: [1, 2], flow: [1], source: 'deribit-public' }))
      .toEqual({ ok: true, message: '2 contracts · 1 flow prints · deribit-public' });
    expect(summarizeConnectionResponse(options, { available: false, reason: 'down' }))
      .toEqual({ ok: false, message: 'down' });

    const l3 = FREE_DATA_CONNECTIONS.find((c) => c.id === 'coinbase-l3')!;
    expect(summarizeConnectionResponse(l3, { available: true, bidOrders: 5, askOrders: 7, product: 'BTC-USD' }))
      .toEqual({ ok: true, message: '12 orders · 5 bids / 7 asks · BTC-USD' });

    const bars = FREE_DATA_CONNECTIONS.find((c) => c.id === 'yahoo-bars')!;
    expect(summarizeConnectionResponse(bars, { series: [1, 2, 3, 4], source: 'yfinance', interval: '15m' }))
      .toEqual({ ok: true, message: '4 bars · yfinance · 15m' });
    expect(summarizeConnectionResponse(bars, { series: [], source: 'none' }).ok).toBe(false);
  });

  it('renders the panel with all connection rows and a Test all button', () => {
    const html = renderToStaticMarkup(<ChartsDataConnectionsPanel />);
    expect(html).toContain('data-free-data-connections');
    expect(html).toContain('Test all');
    for (const def of FREE_DATA_CONNECTIONS) {
      expect(html).toContain(`data-connection-id="${def.id}"`);
      expect(html).toContain(def.label);
    }
  });
});
