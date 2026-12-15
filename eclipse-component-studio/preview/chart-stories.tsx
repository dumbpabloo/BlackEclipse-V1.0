import React from 'react';

type AnyComponent = React.ComponentType<Record<string, unknown>>;

/**
 * Every story here renders the REAL Eclipse chart component with synthetic
 * preview data. The fixture data is clearly labelled and exists only so chart
 * surfaces paint in the preview harness and gallery thumbnails; it is never
 * live, verified or saved data.
 */

const DATES = [
  '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05', '2026-09-08',
  '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12', '2026-09-15', '2026-09-16',
  '2026-09-17', '2026-09-18',
];
const VALUES = [12.4, 15.1, 13.8, 18.2, 17.4, 21.9, 20.3, 25.6, 23.8, 28.4, 27.1, 31.6, 30.2, 34.8];
const SECOND = [10.2, 11.8, 11.1, 13.4, 12.9, 15.2, 14.6, 17.8, 16.9, 19.6, 18.8, 21.4, 20.9, 23.7];

const EQUITY = DATES.map((date, i) => ({
  date,
  equity: Number((VALUES[i] / 10).toFixed(2)),
  drawdown: Number(Math.max(0, (Math.max(...VALUES.slice(0, i + 1).map((v) => v / 10)) - VALUES[i] / 10)).toFixed(2)),
}));

const DIMENSION_ROWS = [
  { key: 'NVDA', trades: 18, wins: 11, losses: 7, winRate: 0.61, netR: 4.8, netPnl: 4820, expectancy: 0.27, profitFactor: 1.9 },
  { key: 'AMD', trades: 12, wins: 6, losses: 6, winRate: 0.5, netR: 1.2, netPnl: 1210, expectancy: 0.1, profitFactor: 1.2 },
  { key: 'TSLA', trades: 15, wins: 5, losses: 10, winRate: 0.33, netR: -2.4, netPnl: -2410, expectancy: -0.16, profitFactor: 0.7 },
  { key: 'MSFT', trades: 9, wins: 6, losses: 3, winRate: 0.67, netR: 2.6, netPnl: 2630, expectancy: 0.29, profitFactor: 2.0 },
];

const DAILY_DAYS = DATES.map((date, i) => ({
  date,
  netR: [0.8, -0.4, 1.2, 0.6, -0.9, 1.4, 0.3, -0.2, 1.1, 0.9, -0.6, 1.7, 0.4, -0.3][i],
  netPnl: [820, -410, 1210, 610, -910, 1410, 310, -210, 1120, 920, -610, 1710, 410, -310][i],
}));

const ROLLING = DATES.slice(6).map((date, i) => ({
  date,
  winRate: [0.48, 0.52, 0.55, 0.57, 0.54, 0.58, 0.61, 0.63][i],
  expectancyR: [0.12, 0.16, 0.18, 0.21, 0.19, 0.22, 0.25, 0.27][i],
  netR: [1.2, 1.8, 2.1, 2.6, 2.4, 3.0, 3.4, 3.8][i],
}));

const BACKTEST_RESULT = {
  equityCurve: DATES.map((ts, index) => ({ index, ts, equity: 100 + index * 4.6 + Math.sin(index) * 3 })),
  drawdownCurve: DATES.map((ts, index) => ({ index, ts, drawdown: -Math.abs(Math.sin(index * 0.6)) * 4.2 })),
};

const PREVIEW_BARS = Array.from({ length: 48 }, (_, i) => {
  const open = Number((128 + Math.sin(i * 0.35) * 6 + i * 0.18).toFixed(2));
  const close = Number((open + Math.sin(i * 0.7) * 1.6 + 0.25).toFixed(2));
  const high = Number((Math.max(open, close) + 1.2).toFixed(2));
  const low = Number((Math.min(open, close) - 1.1).toFixed(2));
  return {
    date: new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10),
    time: Date.UTC(2026, 6, 1 + i),
    open,
    high,
    low,
    close,
    volume: 450_000 + Math.round(Math.abs(Math.sin(i * 0.5)) * 900_000),
  };
});

const PREVIEW_TRADES = Array.from({ length: 24 }, (_, i) => ({
  ts: Date.UTC(2026, 8, 18, 13, 30, 0) + i * 4_000,
  price: Number((128.4 + Math.sin(i * 0.45) * 0.8).toFixed(2)),
  qty: Number((12 + (i % 7) * 9).toFixed(2)),
  side: (i % 2 === 0 ? 'buy' : 'sell') as 'buy' | 'sell',
}));

function ChartFrame({ kind, children, className = '' }: { kind: 'plotly' | 'python' | 'echarts' | 'canvas' | 'svg'; children: React.ReactNode; className?: string }) {
  const fixedHeight = className.split(/\s+/).some((token) => /^h-\[/.test(token));
  return (
    <div data-ecs-chart-preview={kind} className={`w-full max-w-[520px] ${fixedHeight ? 'ecs-chart-fill' : ''} ${className}`}>
      {children}
    </div>
  );
}

function chartFixture(componentName: string, file: string): { kind: 'plotly' | 'python' | 'echarts' | 'canvas' | 'svg'; props: Record<string, unknown>; wrap?: string } | null {
  const base = file.split('/').pop() ?? file;

  if (file === 'src/components/charts/eclipse-chart.tsx' && componentName === 'EclipseChart') {
    return {
      kind: 'echarts',
      props: {
        title: 'Preview fixture · price trend',
        subtitle: 'Synthetic demo data · not live',
        chartType: 'area',
        categories: DATES.map((d) => d.slice(5)),
        series: [{ name: 'Fixture', data: VALUES }, { name: 'Comparison', data: SECOND }],
        height: 220,
        source: 'ECS preview fixture',
      },
    };
  }
  if (file === 'src/components/charts/plotly-chart.tsx' && componentName === 'PlotlyChart') {
    return {
      kind: 'plotly',
      props: {
        height: 240,
        alt: 'Preview fixture chart',
        preserveColors: true,
        figure: {
          data: [
            { type: 'scatter', mode: 'lines+markers', name: 'Fixture', x: DATES.map((d) => d.slice(5)), y: VALUES, line: { color: '#38bdf8', width: 3 }, marker: { color: '#38bdf8', size: 5 } },
            { type: 'bar', name: 'Volume', x: DATES.map((d) => d.slice(5)), y: SECOND, marker: { color: 'rgba(167,139,250,0.55)' }, yaxis: 'y2' },
          ],
          layout: {
            title: { text: 'Preview fixture · Plotly figure', font: { color: '#f1f5f9', size: 14 } },
            paper_bgcolor: 'rgba(0,0,0,0)',
            plot_bgcolor: 'rgba(0,0,0,0)',
            font: { color: '#cbd5e1', size: 10 },
            margin: { l: 42, r: 42, t: 40, b: 30 },
            xaxis: { type: 'category', gridcolor: 'rgba(255,255,255,0.06)' },
            yaxis: { gridcolor: 'rgba(255,255,255,0.06)' },
            yaxis2: { overlaying: 'y', side: 'right', showgrid: false },
            showlegend: false,
          },
        },
      },
    };
  }
  if (file === 'src/components/charts/python-chart.tsx' && componentName === 'PythonChart') {
    return {
      kind: 'python',
      props: {
        title: 'Preview fixture · computed chart',
        hint: 'PREVIEW',
        height: 230,
        spec: {
          kind: 'line',
          title: 'Preview fixture',
          categories: DATES.map((d) => d.slice(5)),
          series: [{ name: 'Fixture', data: VALUES }],
        },
      },
    };
  }
  if (file === 'src/components/response/response-chart.tsx' && componentName === 'ResponseChart') {
    return {
      kind: 'plotly',
      props: {
        focusable: false,
        height: 250,
        block: {
          type: 'chart',
          id: 'ecs-preview-chart',
          chartType: 'line',
          title: 'Preview fixture · chat chart',
          description: 'Synthetic demo series rendered by the real ResponseChart component.',
          categories: DATES.map((d) => d.slice(5)),
          series: [{ name: 'Fixture', data: VALUES }],
        },
      },
    };
  }
  if (file === 'src/components/response/financial-chart.tsx' && componentName === 'ResponseFinancialChart') {
    return {
      kind: 'echarts',
      props: {
        height: 280,
        block: { type: 'financial_chart', symbol: 'NVDA', market: 'US', timeframe: '1D', chartType: 'candlestick', title: 'Preview fixture' },
      },
    };
  }
  if (file === 'src/components/journal/charts/echarts-container.tsx' && componentName === 'EChartsContainer') {
    return {
      kind: 'echarts',
      props: {
        title: 'Preview fixture · ECharts container',
        hint: 'PREVIEW',
        height: 220,
        option: {
          backgroundColor: 'transparent',
          grid: { left: 40, right: 14, top: 18, bottom: 28 },
          tooltip: { trigger: 'axis' },
          xAxis: { type: 'category', data: DATES.map((d) => d.slice(5)), axisLabel: { color: '#94a3b8', fontSize: 10 } },
          yAxis: { type: 'value', axisLabel: { color: '#94a3b8', fontSize: 10 }, splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } } },
          series: [{ type: 'line', name: 'Fixture', data: VALUES, smooth: true, showSymbol: false, lineStyle: { color: '#38bdf8', width: 2.5 }, areaStyle: { color: 'rgba(56,189,248,0.16)' } }],
        },
      },
    };
  }
  if (file === 'src/components/journal/charts/index.tsx') {
    if (componentName === 'EquityCurveChart') return { kind: 'echarts', props: { equity: EQUITY, height: 210, title: 'Preview fixture · equity curve' } };
    if (componentName === 'DimensionBarChart') return { kind: 'echarts', props: { rows: DIMENSION_ROWS, title: 'Preview fixture · net R by symbol', height: 210 } };
    if (componentName === 'RDistributionChart') return { kind: 'echarts', props: { rValues: [-1.2, -0.6, -0.4, 0.2, 0.5, 0.8, 1.1, 1.4, 1.9, 2.2, 2.8], height: 200, title: 'Preview fixture · R distribution' } };
    if (componentName === 'WinLossChart') return { kind: 'echarts', props: { wins: 24, losses: 15, breakevens: 3, height: 200, title: 'Preview fixture · win / loss' } };
    if (componentName === 'DrawdownChart') return { kind: 'echarts', props: { equity: EQUITY, height: 200, title: 'Preview fixture · drawdown' } };
    if (componentName === 'DailyPerformanceChart') return { kind: 'echarts', props: { days: DAILY_DAYS, height: 200, title: 'Preview fixture · daily performance' } };
    if (componentName === 'ScatterChart') return {
      kind: 'echarts',
      props: {
        points: VALUES.map((v, i) => ({ x: 10 + i * 2.4, y: Number(((v - 20) / 6).toFixed(2)), label: `P${i + 1}` })),
        xLabel: 'MFE (R)',
        yLabel: 'Outcome (R)',
        title: 'Preview fixture · scatter',
        height: 210,
      },
    };
    if (componentName === 'RollingMetricsChart') return { kind: 'echarts', props: { rolling: ROLLING, height: 210, title: 'Preview fixture · rolling metrics' } };
  }
  if (file === 'src/components/journal/trade-replay.tsx' && componentName === 'TradeReplayChart') {
    return {
      kind: 'echarts',
      props: {
        height: 250,
        series: PREVIEW_BARS.slice(-18).map((bar) => ({ date: bar.date, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume })),
        trade: {
          symbol: 'NVDA', direction: 'LONG', entry: 129.1, exit: 133.4, stopLoss: 126.8, takeProfit: 134.2,
          entryTime: '2026-07-12', exitTime: '2026-07-17', rMultiple: 1.87, hasR: true, mfe: 2.1, mae: -0.4,
        },
      },
    };
  }
  if (file === 'src/components/screens/backtest/shared/charts.tsx') {
    if (componentName === 'EquityChart') return { kind: 'echarts', props: { result: BACKTEST_RESULT, height: 210 } };
    if (componentName === 'DrawdownChart') return { kind: 'echarts', props: { result: BACKTEST_RESULT, height: 190 } };
  }
  if (file === 'src/components/chart/canvas-chart.tsx' && componentName === 'CanvasChart') {
    return {
      kind: 'canvas',
      wrap: 'h-[300px]',
      props: {
        symbol: 'NVDA', timeframe: '1D', market: 'US', currency: 'USD', chartType: 'candlestick',
        indicators: [], bars: PREVIEW_BARS, showProfile: false, className: 'h-full w-full',
      },
    };
  }
  if (file === 'src/components/chart/chart-widget.tsx' && componentName === 'ChartWidget') {
    return { kind: 'echarts', wrap: 'h-[300px]', props: { symbol: 'NVDA', market: 'US', className: 'h-full w-full' } };
  }
  if (file === 'src/components/screens/charts/charts-pane.tsx' && componentName === 'ChartPane') {
    return {
      kind: 'canvas',
      wrap: 'h-[280px]',
      props: { symbol: 'NVDA', market: 'US', currency: 'USD', timeframe: '1D', chartType: 'candlestick', indicators: [], primary: true, showProfile: false },
    };
  }
  if (file === 'src/components/screens/charts/charts-options.tsx' && componentName === 'ChartsOptionsPanel') {
    return {
      kind: 'svg',
      wrap: 'max-w-[660px]',
      props: { symbol: 'NVDA', spot: 134.8, currency: 'USD', bars: PREVIEW_BARS },
    };
  }
  if (file === 'src/components/screens/charts/charts-dom.tsx') {
    if (componentName === 'DomPanel') return { kind: 'svg', wrap: 'h-[340px]', props: { symbol: 'NVDA', timeframe: '1D', trades: PREVIEW_TRADES, depth: null, onStudies: () => undefined } };
    if (componentName === 'TapePanel') return { kind: 'svg', wrap: 'h-[340px]', props: { symbol: 'NVDA', trades: PREVIEW_TRADES } };
  }
  if (file === 'src/components/screens/charts/charts-orderflow.tsx' && componentName === 'OrderflowPanel') {
    return { kind: 'svg', wrap: 'h-[360px]', props: { symbol: 'NVDA', timeframe: '1D', trades: PREVIEW_TRADES, depth: null, tab: 'tape', capability: { trades: true, depth: false }, onTab: () => undefined, onClose: () => undefined, onOpenStudies: () => undefined } };
  }
  if (file === 'src/components/screens/stock-detail/charts/intelligence-panel.tsx' && componentName === 'StockIntelligencePanel') {
    return { kind: 'echarts', props: { symbol: 'NVDA', market: 'US', enabled: true } };
  }
  if (file === 'src/components/screens/fundamentals/panel.tsx' && componentName === 'ValuationHistoryChart') {
    return {
      kind: 'echarts',
      props: {
        data: {
          quote: { price: 134.8, sharesOutstanding: 12_400_000_000, enterpriseValue: 1_420_000_000_000 },
          periods: [
            { endDate: '2022-12-31', eps: 3.2, revenue: 26_900_000_000, ebitda: 8_200_000_000 },
            { endDate: '2023-12-31', eps: 4.1, revenue: 32_400_000_000, ebitda: 11_100_000_000 },
            { endDate: '2024-12-31', eps: 5.4, revenue: 41_800_000_000, ebitda: 16_300_000_000 },
            { endDate: '2025-12-31', eps: 6.8, revenue: 54_200_000_000, ebitda: 22_700_000_000 },
          ],
        },
      },
    };
  }
  if (file === 'src/components/screens/dashboard/home-primitives.tsx') {
    const spark = VALUES.map((v) => Number((v / 2).toFixed(2)));
    if (componentName === 'AreaSpark') return { kind: 'svg', wrap: 'h-16 w-44 max-w-[180px]', props: { values: spark, stroke: '#38bdf8' } };
    if (componentName === 'DualSpark') return { kind: 'svg', wrap: 'h-16 w-48 max-w-[200px]', props: { portfolio: spark, benchmark: SECOND.map((v) => Number((v / 2).toFixed(2))) } };
    if (componentName === 'SectorDonut') return { kind: 'svg', props: { slices: [{ name: 'Technology', weightPct: 38 }, { name: 'Financials', weightPct: 22 }, { name: 'Healthcare', weightPct: 16 }, { name: 'Energy', weightPct: 12 }, { name: 'Other', weightPct: 12 }] } };
    if (componentName === 'HealthRing') return { kind: 'svg', props: { score: 72 } };
    if (componentName === 'SplitBar') return { kind: 'svg', wrap: 'w-56', props: { segments: [{ name: 'Wins', value: 58, color: '#34d399' }, { name: 'Losses', value: 34, color: '#fb7185' }, { name: 'Flat', value: 8, color: '#94a3b8' }] } };
    if (componentName === 'WeightBar') return { kind: 'svg', wrap: 'w-56', props: { value: 62, color: '#38bdf8' } };
    if (componentName === 'DivergingBarRow') return { kind: 'svg', wrap: 'w-64 max-w-[256px]', props: { label: 'NVDA', meta: '18 trades', value: 4.8, maxAbs: 6, valueLabel: '+4.8R' } };
    if (componentName === 'ComponentMeter') return { kind: 'svg', wrap: 'w-64 max-w-[256px]', props: { label: 'Momentum', score: 0.42, detail: 'Preview fixture', available: true } };
  }
  // Keep the unused variable referenced for accidental renames.
  void base;
  return null;
}

export function isChartStory(componentName: string, file: string): boolean {
  return chartFixture(componentName, file) !== null;
}

export function renderChartStory(
  componentName: string,
  file: string,
  Component: AnyComponent,
): React.ReactNode | null {
  const fixture = chartFixture(componentName, file);
  if (!fixture) return null;
  return (
    <ChartFrame kind={fixture.kind} className={fixture.wrap ?? ''}>
      <Component {...fixture.props} />
    </ChartFrame>
  );
}
