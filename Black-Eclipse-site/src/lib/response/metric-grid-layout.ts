// ── Adaptive metric-grid planner ──────────────────────────────────────────────
// Pure layout policy for MetricGridBlock. Every metric is an equal-sized card;
// nothing is hidden and no card stretches across extra columns. The column
// count adapts to the measured panel width and demotes when content would
// otherwise be squeezed, so the grid flexes automatically.

import type { Metric } from './contract';

export type MetricGridLayout = 'auto' | 'grid' | 'list';
export type MetricCardRole = 'hero' | 'secondary' | 'supporting';

export interface MetricCardPlan {
  index: number;
  metric: Metric;
  role: MetricCardRole;
  span: number;
}

export interface MetricGridPlan {
  mode: MetricGridLayout;
  columns: number;
  hero: MetricCardPlan | null;
  secondary: MetricCardPlan | null;
  supporting: MetricCardPlan[];
}

export interface MetricGridPlanInput {
  metrics: Metric[];
  panelWidth?: number;
  compact?: boolean;
  layout?: MetricGridLayout;
  columns?: number;
}

export const DEFAULT_METRIC_PANEL_WIDTH = 640;
const GRID_GAP = 12;
const PANEL_PADDING = 28;
const TARGET_CARD_WIDTH = 150;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function valueText(metric: Metric): string {
  const raw =
    typeof metric.value === 'number'
      ? metric.value.toLocaleString()
      : typeof metric.value === 'string'
        ? metric.value
        : '';
  return `${metric.prefix ?? ''}${raw}${metric.unit ? ` ${metric.unit}` : ''}`;
}

/** Rough minimum card width (px) this metric needs to read without wrapping. */
export function metricMinWidth(metric: Metric): number {
  const valueW = valueText(metric).length * 8 + 28;
  // Short labels can ellipsis cleanly; only genuinely long labels force width.
  const labelW = metric.label.length > 26 ? Math.min(metric.label.length * 5.2 + 40, 300) : 0;
  const seriesW = Array.isArray(metric.series) && metric.series.length >= 2 ? 72 : 0;
  const hintW = metric.hint
    ? Math.min(metric.hint.length * 5.6 + seriesW, 240) + 28
    : seriesW + 28;
  return Math.max(132, valueW, labelW, hintW);
}

export function autoColumnCount(panelWidth: number): number {
  const w = Number.isFinite(panelWidth) && panelWidth > 0 ? panelWidth : DEFAULT_METRIC_PANEL_WIDTH;
  const inner = Math.max(0, w - PANEL_PADDING);
  const fit = Math.floor((inner + GRID_GAP) / (TARGET_CARD_WIDTH + GRID_GAP));
  return clamp(fit, 1, 4);
}

/** Drop column count until the widest card has enough room for its content. */
function resolveColumnCount(width: number, metrics: Metric[], columnsMax: number): number {
  if (metrics.length === 0) return Math.max(1, columnsMax);
  const bodyWidth = Math.max(0, width - PANEL_PADDING);
  const needed = metrics.reduce((max, metric) => Math.max(max, metricMinWidth(metric)), 0);
  for (let columns = Math.max(1, columnsMax); columns > 1; columns -= 1) {
    const perCol = (bodyWidth - GRID_GAP * (columns - 1)) / columns;
    if (perCol >= needed) return columns;
  }
  return 1;
}

export function planMetricGrid(input: MetricGridPlanInput): MetricGridPlan {
  const metrics = Array.isArray(input.metrics) ? input.metrics : [];
  const width =
    Number.isFinite(input.panelWidth) && (input.panelWidth ?? 0) > 0
      ? (input.panelWidth as number)
      : DEFAULT_METRIC_PANEL_WIDTH;
  const mode: MetricGridLayout =
    input.layout === 'grid' || input.layout === 'list' ? input.layout : 'auto';
  const columnHint =
    typeof input.columns === 'number' && Number.isFinite(input.columns)
      ? clamp(Math.round(input.columns), 1, 6)
      : null;

  const columns =
    mode === 'list'
      ? 1
      : resolveColumnCount(width, metrics, columnHint ?? autoColumnCount(width));

  const supporting = metrics.map<MetricCardPlan>((metric, index) => ({
    index,
    metric,
    role: 'supporting',
    span: 1,
  }));

  return { mode, columns, hero: null, secondary: null, supporting };
}
