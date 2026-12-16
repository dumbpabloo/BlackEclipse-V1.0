import type { ComponentSummary } from '../shared/types';
import { ML_CHART_DEFINITIONS, ML_CHART_GROUP, type MlChartDefinition } from '../shared/ml-charts';
import {
  PYTHON_CHART_GROUPS,
  PYTHON_CHART_KIND_DEFINITIONS,
  PYTHON_SCENE_MARK_DEFINITIONS,
  QUANT_CHART_DEFINITIONS,
} from '../shared/python-charts';
import { PLOTLY_CHART_DEFINITIONS } from '../shared/plotly-charts';
import type { LibrarySort, LibrarySource } from './types';

export const GROUP_ORDER = [
  'UI primitives',
  'Layout & chrome',
  'Dashboard & cards',
  'Charts',
  'Machine Learning Charts',
  'Quant Charts',
  'Python Chart Types',
  'Python Scene Marks',
  'Plotly Chart Types',
  'Charts & data',
  'Chat, bots & responses',
  'Other screens',
  'Other components',
];
export const GROUP_CHIP: Record<string, string> = {
  'UI primitives': 'Primitives',
  'Layout & chrome': 'Layout',
  'Dashboard & cards': 'Dashboard',
  Charts: 'Charts',
  'Machine Learning Charts': 'Machine Learning Charts',
  'Quant Charts': 'Quant Charts',
  'Python Chart Types': 'Python Chart Types',
  'Python Scene Marks': 'Python Scene Marks',
  'Plotly Chart Types': 'Plotly Chart Types',
  'Charts & data': 'Charts & tables',
  'Chat, bots & responses': 'Chat & bots',
  'Other screens': 'Screens',
  'Other components': 'Other',
};

/**
 * Chart-rendering components get their own "Charts" section instead of being
 * mixed with tables and full screens. Includes the ECharts/Plotly chat chart
 * surfaces (`EclipseChart`, `PlotlyChart`, `PythonChart`, `ResponseChart`,
 * `ResponseFinancialChart`), the journal/backtest charts, the terminal canvas
 * chart family and the dashboard spark/donut primitives.
 */
const CHART_PRIMITIVES = new Set([
  'AreaSpark',
  'DualSpark',
  'SectorDonut',
  'HealthRing',
  'SplitBar',
  'WeightBar',
  'DivergingBarRow',
  'ComponentMeter',
]);

export function isChartComponent(component: Pick<ComponentSummary, 'file'> & { name?: string }): boolean {
  const file = component.file;
  const name = component.name ?? '';
  if (/^src\/components\/charts\/(eclipse-chart|plotly-chart|python-chart)\.tsx$/.test(file)) return true;
  if (/^src\/components\/chart\/(canvas-chart|chart-widget)\.tsx$/.test(file)) return true;
  if (/^src\/components\/journal\/charts\//.test(file)) return true;
  if (/^src\/components\/journal\/trade-replay\.tsx$/.test(file)) return true;
  if (/^src\/components\/response\/(response-chart|financial-chart)\.tsx$/.test(file)) return true;
  if (/^src\/components\/screens\/backtest\/shared\/charts\.tsx$/.test(file)) return true;
  if (/^src\/components\/screens\/charts\/charts-(pane|options|orderflow)\.tsx$/.test(file)) return true;
  if (file === 'src/components/screens/stock-detail/charts/intelligence-panel.tsx') return true;
  if (file === 'src/components/screens/fundamentals/panel.tsx' && name === 'ValuationHistoryChart') return true;
  if (file === 'src/components/screens/dashboard/home-primitives.tsx' && CHART_PRIMITIVES.has(name)) return true;
  return false;
}

export function componentGroup(component: Pick<ComponentSummary, 'file'> & { name?: string }): string {
  const file = component.file;
  if (file.startsWith('src/components/ui/')) return 'UI primitives';
  if (/^src\/components\/(layout|workbench|workspace|terminal)\//.test(file) || /^src\/components\/screens\/workbench\//.test(file)) return 'Layout & chrome';
  if (isChartComponent(component)) return 'Charts';
  if (/^src\/components\/(screens\/dashboard|dashboard)\//.test(file)) return 'Dashboard & cards';
  if (/^src\/components\/(charts?|screens\/(charts|tables|order-flow))\//.test(file)) return 'Charts & data';
  if (/^src\/components\/(chat|bots|response|providers|artifacts|skills)\//.test(file) || /^src\/components\/screens\/(chat|bots|skills)\//.test(file)) return 'Chat, bots & responses';
  if (file.startsWith('src/components/screens/')) return 'Other screens';
  return 'Other components';
}

export function componentKey(component: Pick<ComponentSummary, 'file' | 'name'>): string {
  return `${component.file}::${component.name}`;
}

export function kindLabel(kind: ComponentSummary['kind']): string {
  if (kind === 'primitive') return 'Primitive';
  if (kind === 'screen') return 'Screen';
  if (kind === 'layout') return 'Layout';
  return 'Component';
}

export function cvaBadge(component: Pick<ComponentSummary, 'cvaGroups'>): string | null {
  if (!component.cvaGroups || component.cvaGroups.length === 0) return null;
  return `cva ${component.cvaGroups.map((group) => group.values).join('×')}`;
}

export function propBadge(component: Pick<ComponentSummary, 'props' | 'propsInferred'>): string | null {
  if (component.propsInferred && component.props.length > 0) return 'auto props';
  return null;
}

export function buildImportStatement(component: Pick<ComponentSummary, 'file' | 'name'>): string {
  const spec = `@/${component.file.replace(/^src\//, '').replace(/\.(tsx|ts|jsx|js)$/, '')}`;
  return `import { ${component.name} } from "${spec}"`;
}

export function sourceMatches(component: Pick<ComponentSummary, 'hasCva' | 'propsInferred' | 'props'> & { mlFigure?: string }, source: LibrarySource): boolean {
  if (source === 'all') return true;
  if (component.mlFigure) return false;
  if (source === 'cva') return component.hasCva;
  if (source === 'inferred') return component.propsInferred && component.props.length > 0;
  if (source === 'open') return !component.propsInferred;
  return true;
}

export interface LibraryFilter {
  query: string;
  section: string;
  source: LibrarySource;
  sort: LibrarySort;
}

export type LibraryEntry = ComponentSummary & { group: string; key: string };

function pythonChartEntries(definitions: MlChartDefinition[], group: string, filePrefix: string, keyPrefix: string): LibraryEntry[] {
  return definitions.map((definition) => ({
    key: `${keyPrefix}::${definition.figure}`,
    name: definition.title,
    file: filePrefix,
    line: 1,
    exports: [definition.figure],
    kind: 'other' as const,
    usageCount: 0,
    hasCva: false,
    slots: [],
    editableTargets: 0,
    client: false,
    props: [],
    propsInferred: false,
    description: definition.description,
    cvaGroups: [],
    mlFigure: definition.figure,
    mlScenarioId: definition.scenarioId,
    group,
  }));
}

/** Synthetic library cards for every Python ML Figure Kit chart (figures.py FIGURE_CATALOG + ML scene chart types). */
export function buildMlChartEntries(): LibraryEntry[] {
  return pythonChartEntries(ML_CHART_DEFINITIONS, ML_CHART_GROUP, 'python/harness/ml/figures.py', 'ml');
}

/** Synthetic library cards for the Python Quant Figure Kit and Python chart engine kinds. */
export function buildPythonChartEntries(): LibraryEntry[] {
  return [
    ...pythonChartEntries(QUANT_CHART_DEFINITIONS, PYTHON_CHART_GROUPS.quant, 'python/harness/quant/visuals.py', 'quant'),
    ...pythonChartEntries(PYTHON_CHART_KIND_DEFINITIONS, PYTHON_CHART_GROUPS.kinds, 'python/harness/charts/spec.py', 'pykind'),
    ...pythonChartEntries(PYTHON_SCENE_MARK_DEFINITIONS, PYTHON_CHART_GROUPS.marks, 'python/harness/charts/scene.py', 'pymark'),
    ...pythonChartEntries(PLOTLY_CHART_DEFINITIONS, 'Plotly Chart Types', 'python/harness/charts/plotly_catalog.py', 'plotly'),
  ];
}

/** Build the full, deduped UI-system catalogue with groups and keys. */
export function buildLibrary(components: ComponentSummary[]): LibraryEntry[] {
  const seen = new Set<string>();
  const list: LibraryEntry[] = [];
  for (const component of components) {
    const key = componentKey(component);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ ...component, key, group: componentGroup(component) });
  }
  for (const entry of [...buildMlChartEntries(), ...buildPythonChartEntries()]) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    list.push(entry);
  }
  return list.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
}

export function filterLibrary(all: LibraryEntry[], filter: LibraryFilter): LibraryEntry[] {
  const q = filter.query.trim().toLowerCase();
  const rank = (entry: LibraryEntry) => {
    if (!q) return 0;
    const name = entry.name.toLowerCase();
    if (name === q) return 0;
    if (name.startsWith(q)) return 1;
    if (name.includes(q)) return 2;
    if (entry.file.toLowerCase().includes(q)) return 3;
    return 4;
  };
  const filtered = all.filter((entry) => {
    if (filter.section !== 'All' && entry.group !== filter.section) return false;
    if (!sourceMatches(entry, filter.source)) return false;
    if (!q) return true;
    return entry.name.toLowerCase().includes(q) || entry.file.toLowerCase().includes(q) || entry.description.toLowerCase().includes(q);
  });
  return filtered.sort((a, b) => {
    if (q) {
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
    }
    if (filter.sort === 'popular') return b.usageCount - a.usageCount || a.name.localeCompare(b.name) || a.file.localeCompare(b.file);
    if (filter.sort === 'category') return GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name) || a.file.localeCompare(b.file);
    return a.name.localeCompare(b.name) || a.file.localeCompare(b.file);
  });
}

export function groupLibrary(entries: LibraryEntry[]): Array<[string, LibraryEntry[]]> {
  const map = new Map<string, LibraryEntry[]>();
  for (const entry of entries) {
    const list = map.get(entry.group) ?? [];
    list.push(entry);
    map.set(entry.group, list);
  }
  return [...map.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
}
