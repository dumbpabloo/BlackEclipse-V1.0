// Built-in Chart Tool examples. The same examples are served by the Python
// runtime (`python/harness/chart_tools/examples.py`); these copies let the
// browser render them before/without the runtime and keep the closed
// declarative vocabulary discoverable in the editor.

import type { ChartToolExample } from './types';

export const CHART_TOOL_EXAMPLES: ChartToolExample[] = [
  {
    slug: 'cvd',
    name: 'CVD',
    description: 'Cumulative volume delta from stored or live trade prints, with a rolling signal line.',
    category: 'orderflow',
    manifest: {
      id: 'cvd',
      name: 'CVD',
      version: '1.0.0',
      kind: 'pane',
      description: 'Cumulative volume delta with a rolling mean signal.',
      params: {
        signalPeriod: { type: 'int', default: 10, min: 2, max: 200, label: 'Signal period' },
      },
      dataNeeds: ['bars', 'trades'],
      capabilities: ['trades'],
      render: { mode: 'declarative', paneHeight: 0.22 },
      settingsSchema: { showSignal: true, showHistogram: true },
      limits: { timeoutMs: 2000, maxPoints: 5000, maxCells: 20000 },
    },
    source: {
      compute: {
        cvd: 'cumsum(delta)',
        signal: 'rolling_mean(cvd, signalPeriod)',
      },
      draw: [
        { t: 'histogram', values: 'delta', upColor: '#22c55e', downColor: '#ef4444', label: 'Delta', showIf: 'showHistogram' },
        { t: 'line', values: 'cvd', color: '#a78bfa', width: 2, label: 'CVD' },
        { t: 'line', values: 'signal', color: '#f59e0b', width: 1, dashed: true, label: 'Signal', showIf: 'showSignal' },
        { t: 'readout', values: 'cvd', label: 'CVD', format: 'number' },
      ],
    },
  },
  {
    slug: 'volume-bubbles',
    name: 'Volume bubbles',
    description: 'Plot large trade prints on the price pane; circle size scales with notional.',
    category: 'orderflow',
    manifest: {
      id: 'volume-bubbles',
      name: 'Volume bubbles',
      version: '1.0.0',
      kind: 'overlay',
      description: 'Large prints at their trade time and price.',
      params: {
        minNotional: { type: 'float', default: 100000, min: 0, max: 1e12, label: 'Min notional' },
      },
      dataNeeds: ['bars', 'trades'],
      capabilities: ['trades'],
      render: { mode: 'declarative' },
      settingsSchema: {},
      limits: { timeoutMs: 2000, maxPoints: 400, maxCells: 2000 },
    },
    source: {
      compute: {},
      draw: [
        { t: 'markers', source: 'trades', minNotional: 'minNotional', sideBy: 'side', maxPoints: 300, label: 'Big prints' },
      ],
    },
  },
  {
    slug: 'orderflow-delta-bars',
    name: 'Delta bars',
    description: 'Buy versus sell trade volume per bar as paired bars in an auxiliary pane.',
    category: 'orderflow',
    manifest: {
      id: 'orderflow-delta-bars',
      name: 'Delta bars',
      version: '1.0.0',
      kind: 'pane',
      description: 'Buy and sell traded volume per bar.',
      params: {},
      dataNeeds: ['bars', 'trades'],
      capabilities: ['trades'],
      render: { mode: 'declarative', paneHeight: 0.2 },
      settingsSchema: {},
      limits: { timeoutMs: 2000, maxPoints: 5000, maxCells: 20000 },
    },
    source: {
      compute: {},
      draw: [
        { t: 'bars', values: 'buy', color: '#22c55e', label: 'Buy' },
        { t: 'bars', values: 'sell', color: '#ef4444', label: 'Sell', negative: true },
      ],
    },
  },
];

export function exampleAsRecord(example: ChartToolExample) {
  return {
    slug: example.slug,
    version: example.manifest.version,
    manifest: example.manifest,
    source: example.source,
    status: 'active' as const,
    scope: 'builtin',
  };
}
