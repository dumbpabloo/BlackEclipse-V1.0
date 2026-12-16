/**
 * The rest of Eclipse's Python chart surface.
 *
 * - QUANT_CHART_DEFINITIONS mirrors python/harness/quant/visuals.py FIGURE_CATALOG
 *   (the 12 computed quant figures the Python Quant Figure Kit builds).
 * - PYTHON_CHART_KIND_DEFINITIONS mirrors the Python chart engine's simple kinds
 *   (python/harness/charts/spec.py ChartKind), rendered as Python scene previews.
 *
 * Every entry uses a labelled synthetic preview fixture — never live model,
 * backtest or market data.
 */

import type { MlChartDefinition, MlChartPanel } from './ml-charts';

const BLUE = '#3b82f6';
const AMBER = '#f59e0b';
const VIOLET = '#8b5cf6';
const TEAL = '#14b8a6';
const ROSE = '#f43f5e';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEARS = ['2022', '2023', '2024', '2025'];
const DAILY_LABELS = Array.from({ length: 24 }, (_, i) => `D${i + 1}`);
const EQUITY = Array.from({ length: 24 }, (_, i) => Number((100 + i * 2.4 + Math.sin(i * 0.5) * 2.2).toFixed(2)));
const DRAWDOWN = EQUITY.map((value, i) => {
  const peak = Math.max(...EQUITY.slice(0, i + 1));
  return Number((((value - peak) / peak) * 100).toFixed(2));
});

const MONTHLY_MATRIX = [
  [2.1, -1.4, 3.2, 0.8, -2.1, 1.7, 2.9, -0.6, 1.2, 2.4, -1.1, 3.3],
  [1.4, 2.2, -0.8, 1.9, 0.5, -1.6, 2.4, 1.1, -0.4, 1.8, 2.6, 0.9],
  [-0.6, 1.8, 2.1, -1.2, 2.7, 0.4, -0.9, 1.5, 2.2, 0.7, -1.4, 2.8],
  [1.2, 0.6, -0.3, 1.7, 2.4, -1.1, 0.8, 1.9, 0.5, -0.7, 1.4, 2.1],
];

function scenarioId(name: string): string {
  return `quant/charts/${name}`;
}

function kindScenarioId(kind: string): string {
  return `python/charts/${kind}`;
}

export const QUANT_CHART_DEFINITIONS: MlChartDefinition[] = [
  {
    figure: 'equity',
    scenarioId: scenarioId('equity'),
    title: 'Equity curve',
    task: 'quant',
    description: 'Computed equity curve from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Equity curve',
        xLabel: 'bar',
        yLabel: 'equity',
        marks: [{ type: 'area', name: 'Equity', x: DAILY_LABELS, y: EQUITY, color: BLUE }],
      },
    ],
  },
  {
    figure: 'underwater',
    scenarioId: scenarioId('underwater'),
    title: 'Drawdown (underwater)',
    task: 'quant',
    description: 'Peak-to-trough drawdown in per cent from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Drawdown (underwater)',
        xLabel: 'bar',
        yLabel: 'drawdown %',
        marks: [{ type: 'area', name: 'Drawdown', x: DAILY_LABELS, y: DRAWDOWN, color: ROSE }],
      },
    ],
  },
  {
    figure: 'monthly_returns',
    scenarioId: scenarioId('monthly_returns'),
    title: 'Monthly returns',
    task: 'quant',
    description: 'Month-by-month return heatmap from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Monthly returns',
        xLabel: 'month',
        yLabel: 'year',
        marks: [
          {
            type: 'heatmap',
            name: 'Return %',
            matrix: MONTHLY_MATRIX,
            rowLabels: YEARS,
            colLabels: MONTHS,
          },
        ],
      },
    ],
  },
  {
    figure: 'exposure',
    scenarioId: scenarioId('exposure'),
    title: 'Exposure',
    task: 'quant',
    description: 'Gross and net exposure over the backtest from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Exposure',
        xLabel: 'bar',
        yLabel: 'exposure',
        marks: [
          { type: 'line', name: 'Gross', x: DAILY_LABELS, y: EQUITY.map((v) => Number((v * 0.95).toFixed(2))), color: BLUE, width: 2 },
          { type: 'line', name: 'Net', x: DAILY_LABELS, y: EQUITY.map((v, i) => Number((Math.sin(i * 0.4) * 35 + 48).toFixed(2))), color: AMBER, width: 2 },
        ],
      },
    ],
  },
  {
    figure: 'trade_distribution',
    scenarioId: scenarioId('trade_distribution'),
    title: 'Trade P&L distribution',
    task: 'quant',
    description: 'Distribution of completed-trade net P&L from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Trade P&L distribution',
        xLabel: 'net P&L',
        yLabel: 'count',
        marks: [
          {
            type: 'histogram',
            name: 'Trades',
            values: [-820, -610, -520, -410, -330, -210, -160, -90, -40, 60, 120, 180, 240, 310, 380, 450, 520, 610, 720, 840, 960, 1120, 1290, 1480],
            bins: 8,
            color: TEAL,
          },
          { type: 'rule', name: '0', y: [0], color: AMBER, style: 'dashed' },
        ],
      },
    ],
  },
  {
    figure: 'trade_scatter',
    scenarioId: scenarioId('trade_scatter'),
    title: 'Trades: P&L vs holding time',
    task: 'quant',
    description: 'Every completed trade plotted as P&L against holding time.',
    panels: [
      {
        title: 'Trades: P&L vs holding time',
        xLabel: 'holding bars',
        yLabel: 'net P&L',
        marks: [
          {
            type: 'scatter',
            name: 'Trades',
            x: [2, 3, 4, 5, 6, 8, 9, 10, 12, 14, 15, 17, 19, 21, 24, 27, 30],
            y: [-220, 90, 310, -140, 420, 180, -80, 360, 540, -190, 610, 240, 720, -120, 480, 830, 360],
            color: BLUE,
          },
          { type: 'rule', name: '0', y: [0], color: AMBER, style: 'dashed' },
        ],
      },
    ],
  },
  {
    figure: 'rolling_risk',
    scenarioId: scenarioId('rolling_risk'),
    title: 'Rolling risk',
    task: 'quant',
    description: 'Rolling volatility and Sharpe ratio from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Rolling risk',
        xLabel: 'bar',
        yLabel: 'annualised',
        marks: [
          { type: 'line', name: 'Volatility', x: DAILY_LABELS, y: EQUITY.map((_, i) => Number((14 + Math.sin(i * 0.6) * 2.8).toFixed(2))), color: VIOLET, width: 2 },
          { type: 'line', name: 'Sharpe', x: DAILY_LABELS, y: EQUITY.map((_, i) => Number((1.2 + Math.cos(i * 0.45) * 0.35).toFixed(2))), color: TEAL, width: 2 },
        ],
      },
    ],
  },
  {
    figure: 'cost_waterfall',
    scenarioId: scenarioId('cost_waterfall'),
    title: 'Execution costs',
    task: 'quant',
    description: 'Commission, slippage, spread, impact and total execution cost waterfall.',
    panels: [
      {
        title: 'Execution costs',
        xLabel: 'cost',
        yLabel: 'account currency',
        marks: [
          {
            type: 'waterfall',
            name: 'Costs',
            x: ['Commission', 'Slippage', 'Spread', 'Impact', 'Total'],
            y: [-120, -180, -90, -210, -600],
            color: ROSE,
          },
        ],
      },
    ],
  },
  {
    figure: 'montecarlo',
    scenarioId: scenarioId('montecarlo'),
    title: 'Monte-Carlo return distribution',
    task: 'quant',
    description: 'Resampled path return distribution from the Python Quant Figure Kit.',
    panels: [
      {
        title: 'Monte-Carlo return distribution',
        xLabel: 'return %',
        yLabel: 'paths',
        marks: [
          {
            type: 'histogram',
            name: 'Paths',
            values: [-18, -14, -11, -9, -7, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 7, 9, 11, 14, 17, 21],
            bins: 9,
            color: TEAL,
          },
          { type: 'rule', name: 'median', y: [2.4], color: AMBER, style: 'dashed' },
        ],
      },
    ],
  },
  {
    figure: 'regime_attribution',
    scenarioId: scenarioId('regime_attribution'),
    title: 'Realised P&L by market regime',
    task: 'quant',
    description: 'Trend-by-volatility regime attribution of realised P&L.',
    panels: [
      {
        title: 'Realised P&L by market regime',
        xLabel: 'regime',
        yLabel: 'net P&L',
        marks: [
          {
            type: 'bar',
            name: 'Net P&L',
            x: ['Trend ↑ / Low vol', 'Trend ↑ / High vol', 'Range / Low vol', 'Range / High vol', 'Trend ↓ / High vol'],
            y: [1820, 640, 310, -420, -980],
            color: BLUE,
          },
        ],
      },
    ],
  },
  {
    figure: 'parameter_surface',
    scenarioId: scenarioId('parameter_surface'),
    title: 'Parameter sensitivity surface (3D)',
    task: 'quant',
    description: 'Optimization score across the parameter grid (3D surface).',
    panels: [
      {
        title: 'Parameter sensitivity surface (3D)',
        xLabel: 'param A',
        yLabel: 'param B',
        marks: [
          {
            type: 'surface',
            name: 'Score',
            matrix: [
              [0.31, 0.42, 0.55, 0.44, 0.3],
              [0.4, 0.58, 0.72, 0.61, 0.42],
              [0.52, 0.74, 0.89, 0.76, 0.55],
              [0.38, 0.56, 0.7, 0.6, 0.44],
              [0.29, 0.4, 0.52, 0.46, 0.32],
            ],
            color: BLUE,
          },
        ],
      },
    ],
  },
  {
    figure: 'walkforward',
    scenarioId: scenarioId('walkforward'),
    title: 'Walk-forward: in-sample vs out-of-sample',
    task: 'quant',
    description: 'In-sample and out-of-sample objective by walk-forward window.',
    panels: [
      {
        title: 'Walk-forward: in-sample vs out-of-sample',
        xLabel: 'window',
        yLabel: 'objective',
        marks: [
          { type: 'line', name: 'In-sample', x: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'], y: [0.72, 0.78, 0.81, 0.76, 0.8, 0.84], color: BLUE, width: 2 },
          { type: 'line', name: 'Out-of-sample', x: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'], y: [0.51, 0.56, 0.62, 0.58, 0.63, 0.66], color: AMBER, width: 2 },
        ],
      },
    ],
  },
];

const CANDLES = [
  [128.4, 130.8, 127.2, 130.1],
  [130.1, 132.2, 129.4, 131.6],
  [131.6, 133.1, 130.2, 130.8],
  [130.8, 134.4, 130.5, 133.8],
  [133.8, 135.2, 132.6, 134.1],
  [134.1, 136.6, 133.2, 135.9],
  [135.9, 137.2, 134.4, 134.8],
  [134.8, 138.1, 134.6, 137.4],
];

function kind(
  kindName: string,
  title: string,
  description: string,
  marks: MlChartPanel['marks'],
  panel: Partial<MlChartPanel> = {},
): MlChartDefinition {
  return {
    figure: kindName,
    scenarioId: kindScenarioId(kindName),
    title,
    task: 'chart-kind',
    description,
    panels: [{ title, marks, ...panel }],
  };
}

export const PYTHON_CHART_KIND_DEFINITIONS: MlChartDefinition[] = [
  kind('line', 'Line chart', 'Python chart engine line kind.', [
    { type: 'line', name: 'Line', x: DAILY_LABELS, y: EQUITY, color: BLUE, width: 2 },
  ], { xLabel: 'bar', yLabel: 'value' }),
  kind('area', 'Area chart', 'Python chart engine area kind.', [
    { type: 'area', name: 'Area', x: DAILY_LABELS, y: EQUITY, color: BLUE, width: 2 },
  ], { xLabel: 'bar', yLabel: 'value' }),
  kind('bar', 'Bar chart', 'Python chart engine bar kind.', [
    { type: 'bar', name: 'Bar', x: MONTHS.slice(0, 8), y: [12, 18, 15, 24, 21, 30, 27, 36], color: BLUE },
  ], { xLabel: 'month', yLabel: 'value' }),
  kind('stackedBar', 'Stacked bar chart', 'Python chart engine stacked bar kind.', [
    { type: 'bar', name: 'Segment A', x: MONTHS.slice(0, 6), y: [12, 18, 15, 20, 17, 24], color: BLUE, stack: 'total' },
    { type: 'bar', name: 'Segment B', x: MONTHS.slice(0, 6), y: [8, 10, 12, 9, 14, 11], color: VIOLET, stack: 'total' },
  ], { xLabel: 'month', yLabel: 'value' }),
  kind('pie', 'Pie chart', 'Python chart engine pie kind.', [
    { type: 'pie', name: 'Allocation', labels: ['Technology', 'Financials', 'Healthcare', 'Energy', 'Other'], values: [38, 22, 16, 12, 12] },
  ]),
  kind('donut', 'Donut chart', 'Python chart engine donut kind.', [
    { type: 'donut', name: 'Allocation', labels: ['Technology', 'Financials', 'Healthcare', 'Energy', 'Other'], values: [38, 22, 16, 12, 12] },
  ]),
  kind('scatter', 'Scatter chart', 'Python chart engine scatter kind.', [
    { type: 'scatter', name: 'Points', x: [12, 26, 34, 41, 48, 56, 63, 72, 81, 88], y: [-1.2, 0.4, 1.1, -0.5, 2.2, 1.6, 2.9, 2.1, 3.8, 3.2], color: VIOLET },
  ], { xLabel: 'x', yLabel: 'y' }),
  kind('histogram', 'Histogram', 'Python chart engine histogram kind.', [
    { type: 'histogram', name: 'Values', values: [-2.2, -1.8, -1.5, -1.1, -0.8, -0.4, -0.2, 0.1, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.6], bins: 7, color: TEAL },
  ], { xLabel: 'value', yLabel: 'count' }),
  kind('heatmap', 'Heatmap', 'Python chart engine heatmap kind.', [
    { type: 'heatmap', name: 'Matrix', matrix: [[1, 0.6, -0.2], [0.6, 1, 0.4], [-0.2, 0.4, 1]], rowLabels: ['A', 'B', 'C'], colLabels: ['A', 'B', 'C'] },
  ], { xLabel: 'col', yLabel: 'row' }),
  kind('candlestick', 'Candlestick chart', 'Python chart engine candlestick kind.', [
    { type: 'candlestick', name: 'NVDA', x: DAILY_LABELS.slice(0, 8), y: CANDLES, color: BLUE },
  ], { xLabel: 'bar', yLabel: 'price' }),
  kind('waterfall', 'Waterfall chart', 'Python chart engine waterfall kind.', [
    { type: 'waterfall', name: 'Waterfall', x: ['Start', 'Revenue', 'Costs', 'Tax', 'Net'], y: [100, 42, -24, -9, 109], color: BLUE },
  ], { xLabel: 'step', yLabel: 'value' }),
  kind('radar', 'Radar chart', 'Python chart engine radar kind.', [
    { type: 'radar', name: 'Profile', labels: ['Momentum', 'Value', 'Quality', 'Low vol', 'Growth', 'Liquidity'], y: [0.78, 0.52, 0.66, 0.44, 0.83, 0.71], color: BLUE },
  ]),
  kind('gauge', 'Gauge chart', 'Python chart engine gauge kind.', [
    { type: 'gauge', name: 'Confidence', value: 0.72, max: 1, color: TEAL },
  ]),
  kind('treemap', 'Treemap chart', 'Python chart engine treemap kind.', [
    { type: 'treemap', name: 'Sectors', labels: ['Technology', 'Software', 'Semis', 'Financials', 'Banks', 'Healthcare', 'Energy'], parents: ['', 'Technology', 'Technology', '', 'Financials', '', ''], values: [38, 20, 18, 22, 22, 16, 12], color: BLUE },
  ]),
];

function markScenarioId(name: string): string {
  return `python/marks/${name}`;
}

function markDef(
  markName: string,
  title: string,
  description: string,
  marks: MlChartPanel['marks'],
  panel: Partial<MlChartPanel> = {},
): MlChartDefinition {
  return {
    figure: markName,
    scenarioId: markScenarioId(markName),
    title,
    task: 'scene-mark',
    description,
    panels: [{ title, marks, ...panel }],
  };
}

export const PYTHON_SCENE_MARK_DEFINITIONS: MlChartDefinition[] = [
  markDef('line', 'Line mark', 'Python scene line mark.', [
    { type: 'line', name: 'Line', x: DAILY_LABELS, y: EQUITY, color: BLUE, width: 2 },
  ], { xLabel: 'bar', yLabel: 'value' }),
  markDef('area', 'Area mark', 'Python scene area mark.', [
    { type: 'area', name: 'Area', x: DAILY_LABELS, y: EQUITY, color: BLUE, width: 2 },
  ], { xLabel: 'bar', yLabel: 'value' }),
  markDef('bar', 'Bar mark', 'Python scene bar mark.', [
    { type: 'bar', name: 'Bar', x: MONTHS.slice(0, 8), y: [12, 18, 15, 24, 21, 30, 27, 36], color: BLUE },
  ], { xLabel: 'month', yLabel: 'value' }),
  markDef('scatter', 'Scatter mark', 'Python scene scatter mark.', [
    { type: 'scatter', name: 'Points', x: [12, 26, 34, 41, 48, 56, 63, 72, 81, 88], y: [-1.2, 0.4, 1.1, -0.5, 2.2, 1.6, 2.9, 2.1, 3.8, 3.2], color: VIOLET },
  ], { xLabel: 'x', yLabel: 'y' }),
  markDef('band', 'Band mark', 'Python scene confidence band mark.', [
    { type: 'band', name: 'Band', x: MONTHS.slice(0, 6), lower: [8, 10, 9, 12, 11, 14], upper: [16, 20, 18, 24, 22, 28], color: TEAL },
    { type: 'line', name: 'Mean', x: MONTHS.slice(0, 6), y: [12, 15, 14, 18, 17, 21], color: BLUE, width: 2 },
  ], { xLabel: 'month', yLabel: 'value' }),
  markDef('rule', 'Rule mark', 'Python scene reference-line mark.', [
    { type: 'bar', name: 'Value', x: MONTHS.slice(0, 6), y: [12, 18, 15, 24, 21, 30], color: BLUE },
    { type: 'rule', name: 'target', y: [20], label: 'target', color: AMBER, style: 'dashed' },
  ], { xLabel: 'month', yLabel: 'value' }),
  markDef('label', 'Label mark', 'Python scene text-label mark.', [
    { type: 'line', name: 'Line', x: MONTHS.slice(0, 6), y: [12, 18, 15, 24, 21, 30], color: BLUE },
    { type: 'label', x: [4], y: [24], label: 'peak', color: AMBER },
  ], { xLabel: 'month', yLabel: 'value' }),
  markDef('box', 'Box mark', 'Python scene box-plot mark.', [
    { type: 'box', name: 'Calm', values: [0.31, 0.33, 0.35, 0.37, 0.4, 0.41, 0.44], color: BLUE },
    { type: 'box', name: 'Stress', values: [0.24, 0.26, 0.28, 0.3, 0.32, 0.33, 0.34], color: ROSE },
  ], { yLabel: 'score' }),
  markDef('violin', 'Violin mark', 'Python scene violin-plot mark.', [
    { type: 'violin', name: 'Calm', values: [0.31, 0.33, 0.35, 0.37, 0.4, 0.41, 0.44], color: BLUE },
    { type: 'violin', name: 'Stress', values: [0.24, 0.26, 0.28, 0.3, 0.32, 0.33, 0.34], color: ROSE },
  ], { yLabel: 'score' }),
  markDef('histogram', 'Histogram mark', 'Python scene histogram mark.', [
    { type: 'histogram', name: 'Values', values: [-2.2, -1.8, -1.5, -1.1, -0.8, -0.4, -0.2, 0.1, 0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.6], bins: 7, color: TEAL },
  ], { xLabel: 'value', yLabel: 'count' }),
  markDef('errorbar', 'Error bar mark', 'Python scene error-bar mark.', [
    { type: 'errorbar', name: 'Estimate', x: MONTHS.slice(0, 6), y: [12, 18, 15, 24, 21, 30], lower: [10, 15, 13, 20, 18, 26], upper: [14, 21, 17, 28, 24, 34], color: BLUE },
  ], { xLabel: 'month', yLabel: 'value' }),
  markDef('heatmap', 'Heatmap mark', 'Python scene heatmap mark.', [
    { type: 'heatmap', name: 'Matrix', matrix: [[1, 0.6, -0.2], [0.6, 1, 0.4], [-0.2, 0.4, 1]], rowLabels: ['A', 'B', 'C'], colLabels: ['A', 'B', 'C'] },
  ], { xLabel: 'col', yLabel: 'row' }),
  markDef('pie', 'Pie mark', 'Python scene pie mark.', [
    { type: 'pie', name: 'Allocation', labels: ['Technology', 'Financials', 'Healthcare', 'Energy', 'Other'], values: [38, 22, 16, 12, 12] },
  ]),
  markDef('donut', 'Donut mark', 'Python scene donut mark.', [
    { type: 'donut', name: 'Allocation', labels: ['Technology', 'Financials', 'Healthcare', 'Energy', 'Other'], values: [38, 22, 16, 12, 12] },
  ]),
  markDef('candlestick', 'Candlestick mark', 'Python scene candlestick mark.', [
    { type: 'candlestick', name: 'NVDA', x: DAILY_LABELS.slice(0, 8), matrix: CANDLES, color: BLUE },
  ], { xLabel: 'bar', yLabel: 'price' }),
  markDef('waterfall', 'Waterfall mark', 'Python scene waterfall mark.', [
    { type: 'waterfall', name: 'Waterfall', x: ['Start', 'Revenue', 'Costs', 'Tax', 'Net'], y: [100, 42, -24, -9, 109], color: BLUE },
  ], { xLabel: 'step', yLabel: 'value' }),
  markDef('ridge', 'Ridge mark', 'Python scene ridgeline mark.', [
    { type: 'ridge', name: 'Jan', x: [1, 2, 3, 4, 5], y: [1, 2, 3, 2, 1], width: 0, color: BLUE },
    { type: 'ridge', name: 'Feb', x: [1, 2, 3, 4, 5], y: [1, 2.5, 3.5, 2, 1], width: 4, color: TEAL },
  ], { xLabel: 'value', yLabel: 'group' }),
  markDef('stem', 'Stem mark', 'Python scene stem mark.', [
    { type: 'stem', name: 'Values', x: MONTHS.slice(0, 8), y: [12, 18, 15, 24, 21, 30, 27, 36], color: BLUE },
  ], { xLabel: 'month', yLabel: 'value' }),
  markDef('treemap', 'Treemap mark', 'Python scene treemap mark.', [
    { type: 'treemap', name: 'Sectors', labels: ['Technology', 'Software', 'Semis', 'Financials', 'Banks', 'Healthcare', 'Energy'], parents: ['', 'Technology', 'Technology', '', 'Financials', '', ''], values: [38, 20, 18, 22, 22, 16, 12], colors: [BLUE, TEAL, VIOLET, AMBER, ROSE, BLUE, TEAL] },
  ]),
  markDef('sunburst', 'Sunburst mark', 'Python scene sunburst mark.', [
    { type: 'sunburst', name: 'Energy', labels: ['Fossil', 'Nuclear', 'Renewables', 'Coal', 'Gas', 'Solar', 'Wind'], parents: ['', '', '', 'Fossil', 'Fossil', 'Renewables', 'Renewables'], values: [60, 15, 25, 25, 35, 12, 13], colors: [BLUE, VIOLET, TEAL, AMBER, ROSE, BLUE, TEAL] },
  ]),
  markDef('funnel', 'Funnel mark', 'Python scene funnel mark.', [
    { type: 'funnel', name: 'Pipeline', labels: ['Leads', 'Qualified', 'Proposal', 'Won'], values: [120, 84, 52, 31], color: BLUE },
  ]),
  markDef('sankey', 'Sankey mark', 'Python scene sankey mark.', [
    { type: 'sankey', name: 'Flows', labels: ['Source', 'A', 'B', 'Sink'], sources: [0, 0, 1, 2], targets: [1, 2, 3, 3], weights: [10, 6, 8, 4], color: BLUE },
  ]),
  markDef('scatter3d', '3D scatter mark', 'Python scene 3D scatter mark.', [
    { type: 'scatter3d', name: 'Points', x: [1, 2, 3, 4, 5, 6], y: [2, 4, 3, 6, 5, 7], z: [3, 6, 4, 8, 7, 9], color: BLUE },
  ]),
  markDef('surface', 'Surface mark', 'Python scene 3D surface mark.', [
    { type: 'surface', name: 'Score', matrix: [[0.31, 0.42, 0.55, 0.44, 0.3], [0.4, 0.58, 0.72, 0.61, 0.42], [0.52, 0.74, 0.89, 0.76, 0.55], [0.38, 0.56, 0.7, 0.6, 0.44], [0.29, 0.4, 0.52, 0.46, 0.32]], x: [0, 1, 2, 3, 4], y: [0, 1, 2, 3, 4], color: BLUE },
  ]),
  markDef('regression', 'Regression mark', 'Python scene least-squares regression mark.', [
    { type: 'regression', name: 'Observations', x: [12, 26, 34, 41, 48, 56, 63, 72, 81, 88], y: [1.2, 2.4, 3.1, 4.5, 5.2, 6.6, 7.9, 8.1, 10.8, 11.2], color: BLUE },
  ], { xLabel: 'x', yLabel: 'y' }),
];

export const PYTHON_CHART_GROUPS = {
  quant: 'Quant Charts',
  kinds: 'Python Chart Types',
  marks: 'Python Scene Marks',
} as const;

const quantByScenario = new Map(QUANT_CHART_DEFINITIONS.map((d) => [d.scenarioId, d]));
const kindByScenario = new Map(PYTHON_CHART_KIND_DEFINITIONS.map((d) => [d.scenarioId, d]));
const markByScenario = new Map(PYTHON_SCENE_MARK_DEFINITIONS.map((d) => [d.scenarioId, d]));

export const PYTHON_CHART_DEFINITION_BY_SCENARIO = new Map<string, MlChartDefinition>([
  ...quantByScenario.entries(),
  ...kindByScenario.entries(),
  ...markByScenario.entries(),
]);

void AMBER;
