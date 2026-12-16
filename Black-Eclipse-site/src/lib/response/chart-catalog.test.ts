import { describe, expect, it } from 'vitest';
import { parseResponsePayload } from './contract';
import { chartBlockToSpec } from './chart-spec';
import { chartBlockWarning, chartSpecWarning, CHART_KINDS, CHART_MARKS } from './chart-capabilities';
import { CHART_EXAMPLES, PLOTLY_CHART_COUNT, PYTHON_CHART_KINDS, PYTHON_SCENE_MARKS, PYTHON_SIMPLE_KINDS } from './chart-catalog';
import { PLOTLY_CATALOG, presetChartSpec } from './plotly-catalog';
import { CHART_MARK_TYPES } from './contract';

describe('the 135-chart Plotly catalogue', () => {
  it('contains 135 unique recipes across the 12 Plotly groups', () => {
    expect(PLOTLY_CHART_COUNT).toBe(135);
    expect(PLOTLY_CATALOG).toHaveLength(135);
    expect(new Set(PLOTLY_CATALOG.map((entry) => entry.id)).size).toBe(135);
    expect(new Set(PLOTLY_CATALOG.map((entry) => entry.group)).size).toBe(12);
    expect(PLOTLY_CATALOG.map((entry) => entry.id)).toContain('pareto');
    expect(PLOTLY_CATALOG.map((entry) => entry.id)).toContain('volcano-plot');
    expect(PLOTLY_CATALOG.map((entry) => entry.id)).toContain('hertzsprung-russell');
  });

  it('keeps the TS chat catalogue aligned with the chart contract', () => {
    expect(PYTHON_SCENE_MARKS).toBe(CHART_MARK_TYPES);
    expect(PYTHON_CHART_KINDS.length).toBe(16);
    expect(PYTHON_SIMPLE_KINDS.length).toBe(14);
    for (const kind of ['line', 'area', 'bar', 'stackedBar', 'pie', 'donut', 'scatter', 'histogram', 'heatmap', 'candlestick', 'waterfall', 'radar', 'gauge', 'treemap']) {
      expect(CHART_KINDS.has(kind as never)).toBe(true);
    }
    expect(CHART_EXAMPLES.length).toBeGreaterThanOrEqual(20);
  });

  it('builds a drawable spec for every recipe and accepts every extended mark', () => {
    for (const entry of PLOTLY_CATALOG) {
      const spec = presetChartSpec(entry.id);
      expect(spec, entry.id).not.toBeNull();
      expect(chartSpecWarning(spec!), entry.id).toBeNull();
    }
    for (const mark of CHART_MARK_TYPES) {
      expect(CHART_MARKS.has(mark)).toBe(true);
    }
  });

  it('accepts a preset chart block from chat', () => {
    const parsed = parseResponsePayload({ blocks: [{ type: 'chart', chartType: 'preset', preset: 'pareto' }] });
    const block = parsed.blocks[0];
    expect(block?.type).toBe('chart');
    if (!block || block.type !== 'chart') return;
    expect(chartBlockWarning(block)).toBeNull();
    expect(chartBlockToSpec(block)?.spec.kind).toBe('scene');
  });

  it('renders every Python simple kind through the block mapper', () => {
    for (const kind of PYTHON_SIMPLE_KINDS) {
      const parsed = parseResponsePayload({
        blocks: [{
          type: 'chart',
          chartType: kind,
          categories: ['A', 'B'],
          series: [{
            name: 's',
            data: kind === 'candlestick'
              ? [[1, 2, 0.5, 1.5], [1.5, 2.2, 1.2, 1.8]]
              : kind === 'scatter'
                ? [[1, 2], [3, 4]]
                : [1, 2],
          }],
        }],
      });
      const block = parsed.blocks[0];
      expect(block?.type, kind).toBe('chart');
      if (!block || block.type !== 'chart') continue;
      const plan = chartBlockToSpec(block);
      expect(plan, kind).not.toBeNull();
      expect(chartSpecWarning(plan!.spec), kind).toBeNull();
    }
  });
});
