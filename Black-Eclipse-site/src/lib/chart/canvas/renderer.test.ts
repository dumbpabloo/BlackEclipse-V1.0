import { describe, expect, it } from 'vitest';
import type { IndicatorResult, PriceBar } from '@/lib/chart/types';
import type { FootprintFeed } from './footprint';
import { drawChart } from './renderer';
import { canvasTheme } from './theme';

/** A recording 2D context with just enough surface for the renderer. */
function stubContext(): { ctx: CanvasRenderingContext2D; calls: string[] } {
  const calls: string[] = [];
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'measureText') return () => ({ width: 12 });
        if (prop === 'createLinearGradient') return () => gradient;
        return (..._args: unknown[]) => {
          calls.push(String(prop));
        };
      },
      set() {
        return true;
      },
    }
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

function bars(count = 120): PriceBar[] {
  const out: PriceBar[] = [];
  let close = 100;
  for (let i = 0; i < count; i++) {
    const open = close;
    close = open + Math.sin(i / 5) * 0.8 + (i % 7 === 0 ? -0.4 : 0.33);
    out.push({
      date: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
      time: Date.UTC(2026, 0, 1) + i * 86_400_000,
      open,
      high: Math.max(open, close) + 0.6,
      low: Math.min(open, close) - 0.6,
      close,
      volume: 1000 + i * 10,
    });
  }
  return out;
}

const rsi: IndicatorResult = {
  pane: 'separate',
  paneHeight: 0.2,
  series: [
    {
      id: 'rsi',
      label: 'RSI 14',
      kind: 'line',
      data: Array.from({ length: 120 }, (_, i) => 30 + (i % 40)),
    },
  ],
};

const ema: IndicatorResult = {
  pane: 'overlay',
  series: [
    {
      id: 'ema',
      label: 'EMA 50',
      kind: 'line',
      data: Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 8)),
      color: '#38bdf8',
    },
  ],
};

const panes = [
  { id: 'main', type: 'main' as const, height: 0.66 },
  { id: 'volume', type: 'volume' as const, height: 0.14 },
  { id: 'ind-rsi', type: 'indicator' as const, indicatorId: 'rsi', height: 0.2 },
];

function render(overrides: Partial<Parameters<typeof drawChart>[1]> = {}) {
  const { ctx, calls } = stubContext();
  const result = drawChart(ctx, {
    width: 1000,
    height: 600,
    bars: bars(),
    chartType: 'candlestick',
    symbol: 'AAPL',
    timeframe: '1D',
    indicators: [{ id: 'ema' }, { id: 'rsi' }],
    results: new Map([
      ['ema', ema],
      ['rsi', rsi],
    ]),
    panes,
    spacing: 8,
    offset: 0,
    crosshair: { x: 520, y: 220, index: 95 },
    livePrice: 101.2,
    theme: canvasTheme(),
    compact: false,
    drawings: [
      {
        id: 'd1',
        type: 'horizontal',
        visible: true,
        locked: false,
        style: { color: '#fbbf24', width: 1 },
        createdAt: 1,
        updatedAt: 1,
        price: 101,
      },
      {
        id: 'd2',
        type: 'rectangle',
        visible: true,
        locked: false,
        style: { color: '#38bdf8', width: 1 },
        createdAt: 1,
        updatedAt: 1,
        start: { time: Date.UTC(2026, 0, 5), price: 99 },
        end: { time: Date.UTC(2026, 0, 20), price: 104 },
      },
    ],
    selectedId: 'd1',
    draft: {
      id: 'draft',
      type: 'trendline',
      visible: true,
      locked: false,
      style: { color: '#38bdf8', width: 1 },
      createdAt: 1,
      updatedAt: 1,
      start: { time: Date.UTC(2026, 0, 10), price: 98 },
      end: { time: Date.UTC(2026, 0, 30), price: 106 },
    },
    ...overrides,
  });
  return { result, calls };
}

describe('canvas renderer', () => {
  it('draws candles, volume, indicators, axes and the crosshair without throwing', () => {
    const { result, calls } = render();
    expect(result.layout.panes).toHaveLength(3);
    expect(result.panes).toHaveLength(3);
    expect(result.panes[0]).toMatchObject({ id: 'main', type: 'main' });
    expect(result.hoveredIndex).toBe(95);
    for (const op of ['stroke', 'fill', 'fillRect', 'fillText', 'clearRect', 'setLineDash']) {
      expect(calls, op).toContain(op);
    }
  });

  it('draws the line and area chart types', () => {
    expect(render({ chartType: 'line' }).calls).toContain('stroke');
    expect(render({ chartType: 'area' }).calls).toContain('fill');
  });

  it('renders an empty series without throwing', () => {
    const { result } = render({ bars: [], livePrice: null, crosshair: null });
    expect(result.layout.panes).toHaveLength(3);
    expect(result.hoveredIndex).toBeNull();
  });

  it('reports the hovered index for the React legend only inside the series', () => {
    expect(render({ crosshair: { x: 500, y: 200, index: -1 } }).result.hoveredIndex).toBeNull();
    expect(render({ crosshair: null }).result.hoveredIndex).toBeNull();
  });

  it('draws stored footprint clusters when supplied', () => {
    const feed = {
      symbol: 'AAPL',
      timeframe: '1d',
      bucketMs: 86_400_000,
      step: 1,
      trades: 6,
      derived: false,
      columns: [
        {
          start: Date.UTC(2026, 0, 10),
          end: Date.UTC(2026, 0, 11),
          buy: 6,
          sell: 3,
          delta: 3,
          poc: 100,
          high: 102,
          low: 99,
          levels: [
            { price: 99, buy: 1, sell: 2, buyCount: 1, sellCount: 1 },
            { price: 100, buy: 4, sell: 1, buyCount: 2, sellCount: 1 },
            { price: 101, buy: 1, sell: 0, buyCount: 1, sellCount: 0 },
          ],
        },
      ],
    };
    const { result, calls } = render({ showFootprint: true, footprint: feed });
    expect(result.layout.panes).toHaveLength(3);
    expect(calls.filter((call) => call === 'fillRect').length).toBeGreaterThan(0);
  });

  it('draws orderflow candles with delta colouring and automatic footprint', () => {
    const feed = {
      symbol: 'AAPL', timeframe: '1d', bucketMs: 86_400_000, step: 1, trades: 6, derived: false,
      columns: [{
        start: Date.UTC(2026, 0, 10), end: Date.UTC(2026, 0, 11),
        buy: 4, sell: 8, delta: -4, poc: 100, high: 102, low: 99,
        levels: [
          { price: 100, buy: 2, sell: 4, buyCount: 1, sellCount: 1 },
          { price: 101, buy: 2, sell: 4, buyCount: 1, sellCount: 1 },
        ],
      }],
    };
    const { result, calls } = render({ chartType: 'orderflow', footprint: feed, showFootprint: false });
    expect(result.layout.panes).toHaveLength(3);
    expect(calls.filter((call) => call === 'fillRect').length).toBeGreaterThan(0);
    expect(calls.filter((call) => call === 'strokeRect').length).toBeGreaterThan(0);
  });

  it('only draws footprint numbers when the column clears the legibility gate', () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 0, 1);
    const feed: FootprintFeed = {
      symbol: 'AAPL',
      timeframe: '1d',
      bucketMs: day,
      step: 1,
      trades: 4,
      derived: false,
      columns: [
        {
          start,
          end: start + 120 * day,
          buy: 400,
          sell: 250,
          delta: 150,
          poc: 100,
          high: 106,
          low: 94,
          levels: [
            { price: 96, buy: 120, sell: 40, buyCount: 3, sellCount: 1 },
            { price: 100, buy: 200, sell: 150, buyCount: 4, sellCount: 3 },
            { price: 105, buy: 80, sell: 60, buyCount: 2, sellCount: 2 },
          ],
        },
      ],
    };
    const textCount = (calls: string[]) => calls.filter((call) => call === 'fillText').length;

    const wide = render({ showFootprint: true, footprint: feed, spacing: 34 });
    const narrow = render({ showFootprint: true, footprint: feed, spacing: 6 });
    const baseline = render({ showFootprint: false, footprint: feed, spacing: 34 });

    // Wide columns print cell values (plus the legend echo); narrow columns do not.
    expect(textCount(wide.calls)).toBeGreaterThan(textCount(narrow.calls));
    expect(textCount(wide.calls)).toBeGreaterThan(textCount(baseline.calls));
  });

  it('renders the stacked and delta footprint modes without throwing', () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 0, 1);
    const feed: FootprintFeed = {
      symbol: 'AAPL',
      timeframe: '1d',
      bucketMs: day,
      step: 1,
      trades: 4,
      derived: false,
      columns: [
        {
          start,
          end: start + 120 * day,
          buy: 400,
          sell: 250,
          delta: 150,
          poc: 100,
          high: 106,
          low: 94,
          levels: [{ price: 100, buy: 200, sell: 150, buyCount: 4, sellCount: 3 }],
        },
      ],
    };
    for (const mode of ['stacked', 'delta'] as const) {
      const { calls } = render({
        showFootprint: true,
        footprint: feed,
        spacing: 30,
        footprintOptions: { mode },
      });
      expect(calls.filter((call) => call === 'fillRect').length).toBeGreaterThan(0);
    }
  });
});
