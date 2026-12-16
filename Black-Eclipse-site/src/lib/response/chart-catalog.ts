// The chat-visible Python chart catalogue. The Python engine's
// `harness/charts/catalog.py` + `plotly_catalog.py` remain authoritative; this
// mirror is tested against the TS contract so the UI cannot drift from it.
import { CHART_MARK_TYPES } from './contract';
import { PLOTLY_CATALOG } from './plotly-catalog';

export const PYTHON_SIMPLE_KINDS = [
  'line', 'area', 'bar', 'stackedBar', 'pie', 'donut', 'scatter', 'histogram',
  'heatmap', 'candlestick', 'waterfall', 'radar', 'gauge', 'treemap',
] as const;

export const PYTHON_CHART_KINDS = [...PYTHON_SIMPLE_KINDS, 'scene', 'regression'] as const;

export const PYTHON_SCENE_MARKS = CHART_MARK_TYPES;

export interface ChartExample {
  label: string;
  kind: string;
  mark?: string;
  prompt: string;
}

export const CHART_EXAMPLES: ChartExample[] = [
  { label: 'Line', kind: 'line', prompt: 'Show a line chart of the series over time.' },
  { label: 'Area', kind: 'area', prompt: 'Show an area chart of cumulative return.' },
  { label: 'Bar', kind: 'bar', prompt: 'Compare revenue by segment in a bar chart.' },
  { label: 'Stacked bar', kind: 'stackedBar', prompt: 'Show a stacked bar chart of the mix by period.' },
  { label: 'Candlestick', kind: 'candlestick', prompt: 'Draw a candlestick chart of the daily OHLC bars.' },
  { label: 'Scatter', kind: 'scatter', prompt: 'Plot return against volatility as a scatter chart.' },
  { label: 'Histogram', kind: 'histogram', prompt: 'Show a histogram of daily returns.' },
  { label: 'Heatmap', kind: 'heatmap', prompt: 'Show a heatmap of correlations.' },
  { label: 'Pie / donut', kind: 'pie', prompt: 'Show a donut chart of the allocation.' },
  { label: 'Waterfall', kind: 'waterfall', prompt: 'Show a waterfall chart of the P&L bridge.' },
  { label: 'Radar', kind: 'radar', prompt: 'Show a radar chart of factor exposures.' },
  { label: 'Gauge', kind: 'gauge', prompt: 'Show a gauge of the confidence reading.' },
  { label: 'Treemap', kind: 'treemap', prompt: 'Show a treemap of sector weights.' },
  { label: 'Box', kind: 'scene', mark: 'box', prompt: 'Show a box plot of returns by fold.' },
  { label: 'Violin', kind: 'scene', mark: 'violin', prompt: 'Show a violin plot of the distribution.' },
  { label: 'Regression', kind: 'regression', prompt: 'Fit a regression line to these points and show R².' },
  { label: 'Funnel', kind: 'scene', mark: 'funnel', prompt: 'Show a funnel chart of the pipeline stages.' },
  { label: 'Sankey', kind: 'scene', mark: 'sankey', prompt: 'Show a sankey diagram of the flows.' },
  { label: 'Sunburst', kind: 'scene', mark: 'sunburst', prompt: 'Show a sunburst of the hierarchy.' },
  { label: '3D surface', kind: 'scene', mark: 'surface', prompt: 'Show a 3D surface of the parameter sweep.' },
  { label: '3D scatter', kind: 'scene', mark: 'scatter3d', prompt: 'Show a 3D scatter of the points.' },
];

export const PLOTLY_CHART_GROUPS = Array.from(new Set(PLOTLY_CATALOG.map((entry) => entry.group)));
export const PLOTLY_CHART_COUNT = PLOTLY_CATALOG.length;
