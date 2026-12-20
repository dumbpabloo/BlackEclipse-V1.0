import { describe, expect, it, vi } from 'vitest';
import { drawToolOutput } from './tool-renderer';
import { expandModelBundle } from '@/lib/chart/tools/usePythonModels';
import { canvasTheme } from './theme';
import type { ModelBundleOutput, ToolRenderOutput } from '@/lib/chart/tools/types';

function makeMockCtx() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    setLineDash: vi.fn(),
    measureText: vi.fn(() => ({ width: 28 })),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;
}

describe('drawToolOutput quant primitives', () => {
  const bars = [
    { date: '2026-01-01', time: 1000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { date: '2026-01-02', time: 2000, open: 11, high: 13, low: 10, close: 12, volume: 120 },
    { date: '2026-01-03', time: 3000, open: 12, high: 14, low: 11, close: 11.5, volume: 90 },
  ];

  it('renders band, regime, arrow markers, heatmap, and gauge without throwing', () => {
    const ctx = makeMockCtx();
    const output: ToolRenderOutput = {
      instanceId: 'm1:overlay',
      toolId: 'kalman-trend-bands',
      title: 'Kalman',
      placement: 'overlay',
      readout: [{ label: 'Z', value: '1.2' }],
      display: [
        { t: 'regime', states: [0, 0, 1], palette: { '0': '#22c55e', '1': '#ef4444' }, opacity: 0.1 },
        { t: 'band', upper: [12, 13, 14], lower: [9, 10, 10.5], fill: 'rgba(96,165,250,0.14)', upperColor: '#60a5fa', lowerColor: '#60a5fa' },
        {
          t: 'markers',
          points: [
            { time: 1000, price: 11, side: 'up', shape: 'arrowUp', position: 'belowBar', label: 'LONG' },
            { time: 2000, price: 12, side: 'down', shape: 'arrowDown', position: 'aboveBar', label: 'SHORT' },
            { time: 3000, price: 11.5, side: 'neutral', shape: 'diamond', position: 'inBar' },
          ],
        },
        { t: 'heatmap', data: [[1, 2], [3, 4]] },
        { t: 'gauge', value: 72, min: 0, max: 100, label: 'Vol Pct', format: '%' },
      ],
    };

    drawToolOutput(
      ctx,
      { bars, spacing: 10, theme: canvasTheme(), width: 600 },
      { rect: { x: 0, y: 0, width: 600, height: 300 }, domain: { min: 8, max: 15 } },
      output,
      0,
      2,
      (i) => 50 + i * 20,
      (v) => 300 - (v - 8) * 30,
    );

    expect(ctx.fillRect).toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalled();
    expect(ctx.fillText).toHaveBeenCalled();
    expect(ctx.arc).toHaveBeenCalled();
  });
});

describe('expandModelBundle', () => {
  it('expands overlay, panes, and monitor into ToolRenderOutput[]', () => {
    const bundle: ModelBundleOutput = {
      ok: true,
      instanceId: 'inst-1',
      toolId: 'zscore-mean-reversion',
      title: 'Z-Score',
      version: '1.0.0',
      overlay: { instanceId: 'inst-1:overlay', toolId: 'z', title: 'Overlay', placement: 'overlay', display: [], readout: [] },
      panes: [
        { instanceId: 'inst-1:pane:0', toolId: 'z', title: 'Z', placement: 'pane', display: [], readout: [] },
        { instanceId: 'inst-1:pane:1', toolId: 'z', title: 'Equity', placement: 'pane', display: [], readout: [] },
      ],
      monitor: { instanceId: 'inst-1:monitor', toolId: 'z', title: 'Monitor', placement: 'dock', display: [], readout: [] },
      diagnostics: {
        computeMs: 12,
        barCount: 100,
        warnings: [],
        provenance: { symbol: 'BTCUSDT', timeframe: '1H', source: 'chart', freshness: 'live', isEvidence: false },
      },
    };
    const out = expandModelBundle(bundle);
    expect(out).toHaveLength(4);
    expect(out.map((o) => o.placement)).toEqual(['overlay', 'pane', 'pane', 'dock']);
  });
});
