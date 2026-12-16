import { describe, expect, it } from 'vitest';
import type { ComponentSummary } from '../shared/types';
import { buildImportStatement, buildLibrary, buildMlChartEntries, buildPythonChartEntries, cvaBadge, filterLibrary, groupLibrary, propBadge } from '../src/library';

function component(partial: Partial<ComponentSummary> & Pick<ComponentSummary, 'name' | 'file'>): ComponentSummary {
  return {
    line: 1,
    exports: [partial.name],
    kind: 'primitive',
    usageCount: 10,
    hasCva: false,
    slots: [],
    editableTargets: 1,
    client: true,
    props: [],
    propsInferred: false,
    description: `${partial.name} description`,
    cvaGroups: [],
    ...partial,
  };
}

const components: ComponentSummary[] = [
  component({ name: 'Button', file: 'src/components/ui/button.tsx', hasCva: true, cvaGroups: [{ name: 'variant', values: 6 }, { name: 'size', values: 8 }], usageCount: 420, description: 'Actions with variants' }),
  component({ name: 'Label', file: 'src/components/ui/label.tsx', usageCount: 77 }),
  component({ name: 'HomeCard', file: 'src/components/screens/dashboard/home-primitives.tsx', kind: 'screen', usageCount: 35, propsInferred: true, props: [{ name: 'children', optional: false, hint: 'node' }] }),
  component({ name: 'TabBar', file: 'src/components/ui/tab-bar.tsx', usageCount: 50, propsInferred: true, props: [{ name: 'items', optional: false, hint: 'array' }] }),
  component({ name: 'Label', file: 'src/components/ui/label.tsx' }), // duplicate export, must collapse
  component({ name: 'StatTile', file: 'src/components/screens/dashboard/home-primitives.tsx', kind: 'screen', usageCount: 101, propsInferred: true, props: [{ name: 'label', optional: false, hint: 'string' }] }),
];

describe('library helpers', () => {
  it('dedupes by file::name and groups into the UI-system sections', () => {
    const all = buildLibrary(components);
    expect(all).toHaveLength(5 + buildMlChartEntries().length + buildPythonChartEntries().length);
    expect(buildMlChartEntries()).toHaveLength(15);
    expect(buildPythonChartEntries()).toHaveLength(12 + 14 + 25 + 135);
    expect(all.every((entry) => entry.key.includes('::'))).toBe(true);
    const groups = groupLibrary(all);
    expect(groups.map(([name]) => name)).toEqual([
      'UI primitives',
      'Dashboard & cards',
      'Machine Learning Charts',
      'Quant Charts',
      'Python Chart Types',
      'Python Scene Marks',
      'Plotly Chart Types',
    ]);
    expect(groups.find(([name]) => name === 'UI primitives')?.[1].map((e) => e.name).sort()).toEqual(['Button', 'Label', 'TabBar']);
  });

  it('searches with exact name first, then prefix, then substring', () => {
    const all = buildLibrary(components);
    const result = filterLibrary(all, { query: 'label', section: 'All', source: 'all', sort: 'name' });
    expect(result[0].name).toBe('Label');
    const buttons = filterLibrary(all, { query: 'but', section: 'All', source: 'all', sort: 'name' }).filter((e) => !e.mlFigure);
    expect(buttons.map((e) => e.name)).toEqual(['Button']);
  });

  it('filters by section and source contract', () => {
    const all = buildLibrary(components);
    expect(filterLibrary(all, { query: '', section: 'UI primitives', source: 'all', sort: 'name' }).map((e) => e.name)).toEqual(['Button', 'Label', 'TabBar']);
    expect(filterLibrary(all, { query: '', section: 'All', source: 'cva', sort: 'name' }).map((e) => e.name)).toEqual(['Button']);
    expect(filterLibrary(all, { query: '', section: 'All', source: 'inferred', sort: 'name' }).map((e) => e.name).sort()).toEqual(['HomeCard', 'StatTile', 'TabBar']);
    expect(filterLibrary(all, { query: '', section: 'All', source: 'open', sort: 'name' }).map((e) => e.name)).toEqual(['Button', 'Label']);
  });

  it('sorts by usage, name or category', () => {
    const all = buildLibrary(components);
    expect(filterLibrary(all, { query: '', section: 'All', source: 'all', sort: 'popular' })[0].name).toBe('Button');
    expect(filterLibrary(all, { query: '', section: 'All', source: 'all', sort: 'name' }).filter((e) => !e.mlFigure).map((e) => e.name)).toEqual(['Button', 'HomeCard', 'Label', 'StatTile', 'TabBar']);
    const byCategory = filterLibrary(all, { query: '', section: 'All', source: 'all', sort: 'category' }).filter((e) => !e.mlFigure);
    expect(byCategory[byCategory.length - 1].name).toBe('StatTile');
  });

  it('lists every Python chart under its Python filters without mixing component contracts', () => {
    const all = buildLibrary(components);
    const ml = filterLibrary(all, { query: '', section: 'Machine Learning Charts', source: 'all', sort: 'name' });
    expect(ml).toHaveLength(15);
    expect(ml.every((entry) => entry.mlFigure && entry.mlScenarioId?.startsWith('ml/charts/'))).toBe(true);
    expect(ml.map((entry) => entry.mlFigure).sort()).toEqual([
      'box_plot',
      'calibration',
      'confusion_matrix',
      'feature_importance',
      'fold_metrics',
      'learning_curve',
      'lift_gain',
      'pr_curve',
      'predicted_vs_actual',
      'qq_plot',
      'residual_distribution',
      'residuals',
      'roc',
      'target_distribution',
      'threshold_sweep',
    ]);
    const quant = filterLibrary(all, { query: '', section: 'Quant Charts', source: 'all', sort: 'name' });
    expect(quant).toHaveLength(12);
    expect(quant.every((entry) => entry.file === 'python/harness/quant/visuals.py' && entry.mlScenarioId?.startsWith('quant/charts/'))).toBe(true);
    const kinds = filterLibrary(all, { query: '', section: 'Python Chart Types', source: 'all', sort: 'name' });
    expect(kinds).toHaveLength(14);
    expect(kinds.map((entry) => entry.mlFigure).sort()).toEqual([
      'area', 'bar', 'candlestick', 'donut', 'gauge', 'heatmap', 'histogram',
      'line', 'pie', 'radar', 'scatter', 'stackedBar', 'treemap', 'waterfall',
    ]);
    const marks = filterLibrary(all, { query: '', section: 'Python Scene Marks', source: 'all', sort: 'name' });
    expect(marks).toHaveLength(25);
    expect(marks.every((entry) => entry.file === 'python/harness/charts/scene.py' && entry.mlScenarioId?.startsWith('python/marks/'))).toBe(true);
    expect(marks.map((entry) => entry.mlFigure).sort()).toEqual([
      'area', 'band', 'bar', 'box', 'candlestick', 'donut', 'errorbar', 'funnel',
      'heatmap', 'histogram', 'label', 'line', 'pie', 'regression', 'ridge', 'rule',
      'sankey', 'scatter', 'scatter3d', 'stem', 'sunburst', 'surface', 'treemap',
      'violin', 'waterfall',
    ]);
    const plotly = filterLibrary(all, { query: '', section: 'Plotly Chart Types', source: 'all', sort: 'name' });
    expect(plotly).toHaveLength(135);
    expect(plotly.every((entry) => entry.file === 'python/harness/charts/plotly_catalog.py' && entry.mlScenarioId?.startsWith('plotly/charts/'))).toBe(true);
    // Total Python chart cards: 15 ML + 12 Quant + 14 kinds + 25 marks + 135 Plotly recipes.
    expect(ml.length + quant.length + kinds.length + marks.length + plotly.length).toBe(201);
    // Component contract filters do not mix the synthetic Python cards into component results.
    expect(filterLibrary(all, { query: '', section: 'Machine Learning Charts', source: 'open', sort: 'name' })).toHaveLength(0);
    expect(filterLibrary(all, { query: '', section: 'Charts', source: 'all', sort: 'name' }).every((entry) => !entry.mlFigure)).toBe(true);
  });

  it('gives chart renderers their own Charts filter, separate from tables/screens', () => {
    const chartComponents: ComponentSummary[] = [
      component({ name: 'EclipseChart', file: 'src/components/charts/eclipse-chart.tsx', kind: 'other' }),
      component({ name: 'PlotlyChart', file: 'src/components/charts/plotly-chart.tsx', kind: 'other' }),
      component({ name: 'ResponseChart', file: 'src/components/response/response-chart.tsx', kind: 'other' }),
      component({ name: 'EquityCurveChart', file: 'src/components/journal/charts/index.tsx', kind: 'other' }),
      component({ name: 'CanvasChart', file: 'src/components/chart/canvas-chart.tsx', kind: 'other' }),
      component({ name: 'AreaSpark', file: 'src/components/screens/dashboard/home-primitives.tsx', kind: 'screen' }),
      component({ name: 'HomeCard', file: 'src/components/screens/dashboard/home-primitives.tsx', kind: 'screen' }),
      component({ name: 'DataTableBlock', file: 'src/components/response/data-table-block.tsx', kind: 'other' }),
      component({ name: 'ChartsScreen', file: 'src/components/screens/charts/charts-screen.tsx', kind: 'screen' }),
    ];
    const all = buildLibrary(chartComponents);
    expect(filterLibrary(all, { query: '', section: 'Charts', source: 'all', sort: 'name' }).map((e) => e.name).sort()).toEqual([
      'AreaSpark',
      'CanvasChart',
      'EclipseChart',
      'EquityCurveChart',
      'PlotlyChart',
      'ResponseChart',
    ]);
    expect(all.find((e) => e.name === 'HomeCard')?.group).toBe('Dashboard & cards');
    expect(all.find((e) => e.name === 'ChartsScreen')?.group).toBe('Charts & data');
  });

  it('builds truthful cva/prop badges and import lines', () => {
    const button = components[0];
    expect(cvaBadge(button)).toBe('cva 6×8');
    expect(propBadge(button)).toBeNull();
    expect(propBadge(components[2])).toBe('auto props');
    expect(buildImportStatement(button)).toBe('import { Button } from "@/components/ui/button"');
    expect(buildImportStatement(components[2])).toBe('import { HomeCard } from "@/components/screens/dashboard/home-primitives"');
  });
});
