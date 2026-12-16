// The ONE list of what the chat chart renderer can actually draw.
//
// A chat chart is authored as a Plotly figure by the Python engine, with the
// matplotlib PNG as the instant fallback. A block may pass the wire contract
// and still ask for something the renderer cannot draw, so validation and the
// UI share THIS list instead of guessing.

import type { ChartMark, ChartSpec } from '@/lib/harness/charts';
import { CHART_MARK_TYPES, type ChartBlock } from './contract';
import { chartBlockToSpec } from './chart-spec';

export const CHART_KINDS = new Set<ChartSpec['kind']>([
  'line', 'area', 'bar', 'stackedBar', 'pie', 'donut', 'scatter', 'histogram',
  'heatmap', 'candlestick', 'waterfall', 'radar', 'gauge', 'treemap', 'scene',
]);

export const PYTHON_SIMPLE_KINDS = [
  'line', 'area', 'bar', 'stackedBar', 'pie', 'donut', 'scatter', 'histogram',
  'heatmap', 'candlestick', 'waterfall', 'radar', 'gauge', 'treemap',
] as const;

// Derived from the contract's own vocabulary so the two can never drift.
export const CHART_MARKS = new Set<string>(CHART_MARK_TYPES);

/** The marks that need a third dimension, and therefore three vectors/a grid. */
const MARK_TYPES_3D = new Set(['scatter3d', 'surface']);

/**
 * Why a spec cannot be drawn, or `null` when it can.
 *
 * This is deliberately about DRAWABILITY, not schema validity: an empty series
 * is valid JSON and a valid block, but it is not a chart.
 */
export function chartSpecWarning(spec: ChartSpec): string | null {
  if (!CHART_KINDS.has(spec.kind)) return `the renderer cannot draw a ${spec.kind} chart`;
  if (spec.panels && spec.panels.length > 0) {
    for (const [panelIndex, panel] of spec.panels.entries()) {
      if (!panel.marks || panel.marks.length === 0) {
        return `panel ${panelIndex + 1} has no marks`;
      }
      for (const mark of panel.marks) {
        if (!CHART_MARKS.has(mark.type)) {
          return `the renderer cannot draw a "${mark.type}" mark (panel ${panelIndex + 1}); a mark's primitive is its \`type\``;
        }
        if (MARK_TYPES_3D.has(mark.type)) {
          const missing = missing3dData(mark);
          if (missing) return `${missing} (panel ${panelIndex + 1})`;
        }
        if (mark.type === 'regression') {
          const missing = missingRegressionData(mark);
          if (missing) return `${missing} (panel ${panelIndex + 1})`;
        }
        const coreMissing = missingCoreMarkData(mark);
        if (coreMissing) return `${coreMissing} (panel ${panelIndex + 1})`;
        const extendedMissing = missingExtendedMarkData(mark);
        if (extendedMissing) return `${extendedMissing} (panel ${panelIndex + 1})`;
      }
    }
    return null;
  }
  if (spec.kind === 'pie' || spec.kind === 'donut') {
    return (spec.values?.length ?? 0) > 0 ? null : 'a pie chart needs at least one value';
  }
  if (spec.kind === 'radar' || spec.kind === 'gauge') {
    return (spec.values?.length ?? 0) > 0 || spec.value !== undefined ? null : 'the chart has no values';
  }
  if (spec.kind === 'treemap') {
    return (spec.tiles?.length ?? 0) > 0 ? null : 'a treemap needs at least one tile';
  }
  if (spec.kind === 'candlestick') {
    return (spec.candles?.length ?? 0) > 0 ? null : 'a candlestick needs OHLC points';
  }
  if (spec.kind === 'scatter') {
    return (spec.points?.length ?? 0) > 0 ? null : 'a scatter needs at least one point';
  }
  if (spec.kind === 'heatmap') {
    return (spec.matrix?.length ?? 0) > 0 ? null : 'a heatmap needs a matrix';
  }
  if ((spec.series?.length ?? 0) === 0) return `a ${spec.kind} chart needs at least one series`;
  return null;
}

/** Missing data reasons for the simple 25 marks (named, never an empty chart). */
function missingCoreMarkData(mark: ChartMark): string | null {
  const type = String(mark.type);
  const m = mark as unknown as Record<string, unknown>;
  const values = (m.values ?? m.y ?? m.data) as unknown;
  const labels = (m.labels ?? []) as unknown[];
  if (['line', 'area', 'bar', 'scatter', 'ridge', 'stem', 'waterfall', 'label', 'density', 'ecdf'].includes(type)) {
    if (!hasNumeric(values)) return `a ${type} mark needs numeric values`;
    return null;
  }
  if (type === 'band') {
    if (!hasNumeric(m.lower) || !hasNumeric(m.upper)) return 'a band mark needs lower and upper edges';
    return null;
  }
  if (type === 'rule') {
    if (!hasNumeric(m.y)) return 'a rule mark needs a numeric y value';
    return null;
  }
  if (['box', 'violin', 'histogram'].includes(type)) {
    if (!hasNumeric(m.values ?? m.y ?? m.data)) return `a ${type} mark needs values`;
    return null;
  }
  if (type === 'errorbar') {
    if (!hasNumeric(m.y) || !hasNumeric(m.lower) || !hasNumeric(m.upper)) return 'an errorbar mark needs y, lower and upper';
    return null;
  }
  if (type === 'heatmap') {
    if (!Array.isArray(m.matrix) || (m.matrix as unknown[]).length === 0) return 'a heatmap mark needs a matrix';
    return null;
  }
  if (type === 'pie' || type === 'donut') {
    if (!hasNumeric(m.values ?? m.y ?? m.data)) return `a ${type} mark needs values`;
    return null;
  }
  if (type === 'candlestick') {
    if (!Array.isArray(m.matrix) || (m.matrix as unknown[]).length === 0) return 'a candlestick mark needs OHLC matrix rows';
    return null;
  }
  if (['treemap', 'sunburst'].includes(type)) {
    if (!labels.length || !hasNumeric(m.values ?? m.y ?? m.data)) return `a ${type} mark needs labels and values`;
    return null;
  }
  if (type === 'funnel') {
    if (!hasNumeric(m.values ?? m.y ?? m.data)) return 'a funnel mark needs values';
    return null;
  }
  if (type === 'sankey') {
    if (!labels.length || !((m.sources as unknown[])?.length) || !((m.targets as unknown[])?.length) || !((m.weights as unknown[])?.length)) {
      return 'a sankey mark needs labels, sources, targets and weights';
    }
    return null;
  }
  return null;
}

/** The missing part of a 3D mark's data, or `null` when it can be drawn. */
function missing3dData(mark: ChartMark): string | null {
  // A named source is fetched before the figure is drawn; it cannot be
  // judged here.
  if (mark.dataSource) return null;
  if (mark.type === 'scatter3d') {
    if (!mark.x?.length) return 'a scatter3d mark needs `x`';
    if (!mark.y?.length) return 'a scatter3d mark needs `y`';
    if (!mark.z?.length) return 'a scatter3d mark needs `z`';
    return null;
  }
  if (mark.type === 'surface') {
    const matrix = mark.matrix?.filter((row) => Array.isArray(row) && row.length > 0) ?? [];
    if (matrix.length >= 2 && Math.max(...matrix.map((row) => row.length)) >= 2) return null;
    if ((mark.z?.length ?? 0) >= 4) return null;
    return 'a surface mark needs a grid: `matrix`, or `x`/`y` plus a flat `z`';
  }
  return null;
}

/**
 * The missing part of a regression mark, or `null` when it can be fitted.
 *
 * A regression is arithmetic over NUMBERS: two points, a variation in x and a
 * variation in y. A label axis has no slope, so a mark carrying only labels is
 * refused by name instead of being drawn as an empty cloud with no fit.
 */
function missingRegressionData(mark: ChartMark): string | null {
  if (mark.dataSource) return null;
  const values = (mark.y ?? mark.data ?? []) as Array<unknown>;
  const xs = (mark.x ?? []) as Array<unknown>;
  const points: Array<[number, number]> = [];
  values.forEach((value, index) => {
    // A pair IS a point: the engine splits it into x and y itself.
    const pair = Array.isArray(value) && value.length >= 2 ? value : null;
    const y = pair
      ? pair[1]
      : typeof value === 'number' && Number.isFinite(value)
        ? value
        : null;
    const x = pair ? pair[0] : xs[index];
    if (typeof y !== 'number' || !Number.isFinite(y)) return;
    if (typeof x !== 'number' || !Number.isFinite(x)) return;
    points.push([x, y]);
  });
  if (points.length < 2) {
    return 'a regression mark needs at least two numeric [x, y] points (set `x` and `y`, or send pairs)';
  }
  if (points.every(([x]) => x === points[0][0])) {
    return 'a regression mark needs variation in x (every point has the same x)';
  }
  if (points.every(([, y]) => y === points[0][1])) {
    return 'a regression mark needs variation in y (every point has the same y)';
  }
  return null;
}

function hasNumeric(list: unknown): boolean {
  if (!Array.isArray(list)) return false;
  return list.some((value) => (typeof value === 'number' && Number.isFinite(value))
    || (Array.isArray(value) && value.some((v) => typeof v === 'number' && Number.isFinite(v))));
}

/** Missing-data reasons for the extended Plotly primitives (generous but honest). */
function missingExtendedMarkData(mark: ChartMark): string | null {
  const type = String(mark.type);
  const m = mark as unknown as Record<string, unknown>;
  const values = (m.values ?? m.y ?? m.data) as unknown;
  const labels = (m.labels ?? []) as unknown[];
  const matrix = (m.matrix ?? []) as unknown[];
  if (['icicle', 'funnelarea'].includes(type)) {
    if (!labels.length || !hasNumeric(values)) return `a ${type} mark needs labels and values`;
    return null;
  }
  if (type === 'venn') {
    if (!labels.length || !hasNumeric(values)) return 'a venn mark needs labels and values';
    return null;
  }
  if (['density', 'ecdf', 'streamgraph', 'carpet', 'densitymap', 'gantt', 'kpi'].includes(type)) {
    if (!hasNumeric(values) && !((m.x as unknown[])?.length)) return `a ${type} mark needs values`;
    return null;
  }
  if (['histogram2d', 'hexbin'].includes(type)) {
    if (matrix.length || hasNumeric(m.x) || hasNumeric(m.y)) return null;
    return `a ${type} mark needs x/y observations or a matrix`;
  }
  if (['contour', 'image', 'isosurface', 'volume', 'splom', 'parcoords', 'ternary', 'mesh3d'].includes(type)) {
    if (matrix.length || hasNumeric(m.z)) return null;
    return `a ${type} mark needs matrix or z data`;
  }
  if (type === 'choropleth') {
    if (!labels.length || !(hasNumeric(values) || matrix.length)) return 'a choropleth mark needs labels and values';
    return null;
  }
  if (type === 'scattergeo') {
    if (!hasNumeric(m.x) || !hasNumeric(m.y)) return 'a scattergeo mark needs x and y coordinates';
    return null;
  }
  if (type === 'quiver') {
    if (!hasNumeric(m.x) || !hasNumeric(m.y) || !hasNumeric(m.lower) || !hasNumeric(m.upper)) {
      return 'a quiver mark needs x, y, lower and upper';
    }
    return null;
  }
  if (type === 'barpolar') {
    if (!hasNumeric(values)) return 'a barpolar mark needs values';
    return null;
  }
  if (type === 'parcats') {
    if (!labels.length && !matrix.length) return 'a parcats mark needs labels or matrix';
    return null;
  }
  if (['chord', 'network'].includes(type)) {
    if (!labels.length || !((m.sources as unknown[])?.length) || !((m.targets as unknown[])?.length)) {
      return `a ${type} mark needs labels, sources and targets`;
    }
    return null;
  }
  return null;
}

/**
 * The drawability check for a raw block, before any data is fetched.
 *
 * A block that NAMES its series is accepted here: the browser resolves it. A
 * scene mark with a named source is accepted for the same reason. Everything
 * else is checked against the same spec the renderer will draw.
 */
export function chartBlockWarning(block: ChartBlock): string | null {
  // A named market source or a computed quant figure is resolved before the
  // mapped spec exists, so the raw block is accepted here; the resolved spec is
  // checked by `chartSpecWarning` once the data arrives.
  if (block.dataSource || block.quant || block.ml) return null;
  if (block.preset) {
    const plan = chartBlockToSpec(block);
    if (!plan) return `unknown Plotly chart preset "${block.preset}"`;
    return chartSpecWarning(plan.spec);
  }
  if (block.panels && block.panels.length > 0) {
    if (block.panels.every((panel) => panel.marks.length === 0)) return 'the chart has no marks to draw';
    for (const [panelIndex, panel] of block.panels.entries()) {
      for (const mark of panel.marks) {
        // The contract PRESERVES an unsupported primitive (or `(missing)`).
        // Name it instead of letting a fallback hide the mistake.
        const markType = mark.type as string;
        if (markType === '(missing)') {
          return `a mark in panel ${panelIndex + 1} has no \`type\`; set it to one of: ${[...CHART_MARKS].join(', ')}`;
        }
        if (!CHART_MARKS.has(markType)) {
          return `the renderer cannot draw a "${markType}" mark (panel ${panelIndex + 1}); a mark's primitive is its \`type\`, one of: ${[...CHART_MARKS].join(', ')}`;
        }
      }
    }
    const plan = chartBlockToSpec(block);
    return plan ? chartSpecWarning(plan.spec) : 'the chart has no drawable data (series, panels or a dataSource is required)';
  }
  const plan = chartBlockToSpec(block);
  if (!plan) return 'the chart has no drawable data (series, panels or a dataSource is required)';
  return chartSpecWarning(plan.spec);
}
