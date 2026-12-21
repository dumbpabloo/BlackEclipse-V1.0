import { describe, expect, it } from 'vitest';
import type { ChartPaneLayout, PriceBar } from '@/lib/chart/types';
import type { RenderInput } from './renderer';
import { drawChart } from './renderer';
import './builtins';
import { getLayer, listLayers, registerLayer, unregisterLayer } from './registry';
import { canvasTheme } from './theme';

function stubContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => {} };
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'measureText') return () => ({ width: 12 });
      if (prop === 'createLinearGradient') return () => gradient;
      return () => {};
    },
    set() { return true; },
  }) as unknown as CanvasRenderingContext2D;
}

function bars(): PriceBar[] {
  return Array.from({ length: 20 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    time: Date.UTC(2026, 0, 1) + i * 60_000,
    open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10,
  }));
}

function render(panes: ChartPaneLayout[], overrides: Record<string, unknown> = {}) {
  return drawChart(stubContext(), {
    width: 900, height: 500, bars: bars(), chartType: 'candlestick',
    symbol: 'BTCUSDT', timeframe: '1m', indicators: [], results: new Map(),
    panes, spacing: 12, offset: 0, crosshair: null, livePrice: null,
    theme: canvasTheme(), compact: false, ...overrides,
  } as unknown as RenderInput);
}

describe('registered canvas layer/pane stack', () => {
  it('registers the built-in orderflow layers and panes', () => {
    const ids = listLayers().map((layer) => layer.id);
    for (const id of [
      'builtin.footprint', 'builtin.profile', 'builtin.bubbles', 'builtin.liquidations',
      'builtin.tool-overlays', 'builtin.tool-pane', 'builtin.tpo', 'builtin.depth-heatmap',
      'builtin.orderbook-3d', 'builtin.monitor',
    ]) {
      expect(ids).toContain(id);
      expect(getLayer(id)?.title).toBeTruthy();
    }
  });

  it('invokes a registered main-over layer through the generic stack', () => {
    let calls = 0;
    registerLayer({
      id: 'test.overlay', title: 'Test overlay', placement: 'main-over', order: 999,
      enabled: () => true,
      render: () => { calls += 1; },
    });
    try {
      render([{ id: 'main', type: 'main', height: 1 }]);
      expect(calls).toBe(1);
    } finally {
      unregisterLayer('test.overlay');
    }
  });

  it('renders a registered surface pane and computes its domain via the registry', () => {
    const result = render(
      [
        { id: 'main', type: 'main', height: 0.6 },
        { id: 'pane-tpo', type: 'surface', surface: 'builtin.tpo', height: 0.4 },
      ],
      {
        surfaces: {
          tpo: {
            levels: [
              { price: 102, count: 2, buy: 1, sell: 1 },
              { price: 100, count: 5, buy: 3, sell: 2 },
            ],
            poc: 100, valueLow: 100, valueHigh: 102, periods: 3,
          },
        },
      }
    );
    const tpoPane = result.panes.find((pane) => pane.surface === 'builtin.tpo');
    expect(tpoPane).toBeTruthy();
    expect(tpoPane!.domain.min).toBeLessThan(100);
    expect(tpoPane!.domain.max).toBeGreaterThan(102);
  });

  it('supports adding a custom pane surface with only a registration', () => {
    let drawn = 0;
    registerLayer({
      id: 'builtin.test-surface', title: 'Test surface', placement: 'pane', order: 999,
      matchesPane: (pane) => pane.type === 'surface' && pane.surface === 'builtin.test-surface',
      domain: () => ({ min: 0, max: 10 }),
      render: () => { drawn += 1; },
    });
    try {
      const result = render([
        { id: 'main', type: 'main', height: 0.5 },
        { id: 'pane-test', type: 'surface', surface: 'builtin.test-surface', height: 0.5 },
      ]);
      expect(drawn).toBe(1);
      expect(result.panes.find((pane) => pane.id === 'pane-test')?.domain).toMatchObject({ min: 0, max: 10 });
    } finally {
      unregisterLayer('builtin.test-surface');
    }
  });

  it('renders the 3D order-book and Monitor surfaces when data is present', () => {
    const result = render(
      [
        { id: 'main', type: 'main', height: 0.6 },
        { id: 'pane-book3d', type: 'surface', surface: 'builtin.orderbook-3d', height: 0.2 },
        { id: 'pane-monitor', type: 'surface', surface: 'builtin.monitor', height: 0.2 },
      ],
      {
        surfaces: {
          depthMap: {
            from: 0, to: 120_000, res: 60_000, columns: 2, rows: 2, lo: 99, hi: 101,
            stepsPerRow: 1, tickSteps: 1, priceScale: 1, knownUntil: 120_000, reference: 5,
            known: [true, true], shares: [[5, 0], [0, 3]],
          },
          profile: {
            levels: [
              { price: 99, buy: 2, sell: 1, total: 3 },
              { price: 101, buy: 1, sell: 2, total: 3 },
            ],
            poc: 99, derived: false,
          },
          bubbles: [{ ts: 30_000, price: 100, qty: 5, side: 'buy' }],
        },
      }
    );
    const book = result.panes.find((pane) => pane.surface === 'builtin.orderbook-3d');
    expect(book?.domain).toMatchObject({ min: 99, max: 101 });
    const monitor = result.panes.find((pane) => pane.surface === 'builtin.monitor');
    expect(monitor).toBeTruthy();
  });

  it('renders depth heatmap and bubbles surfaces when data is present', () => {
    const result = render(
      [{ id: 'main', type: 'main', height: 0.7 }, { id: 'pane-depth', type: 'surface', surface: 'builtin.depth-heatmap', height: 0.3 }],
      {
        surfaces: {
          depthMap: {
            from: 0, to: 120_000, res: 60_000, columns: 2, rows: 2, lo: 99, hi: 101,
            stepsPerRow: 1, tickSteps: 1, priceScale: 1, knownUntil: 120_000, reference: 5,
            known: [true, true], shares: [[5, 0], [0, 3]],
          },
          bubbles: [
            { ts: Date.UTC(2026, 0, 1) + 30_000, price: 100, qty: 5, side: 'buy' },
          ],
        },
      }
    );
    const depth = result.panes.find((pane) => pane.surface === 'builtin.depth-heatmap');
    expect(depth?.domain).toMatchObject({ min: 99, max: 101 });
  });
});
