import type { ScenarioSummary } from './types';
import { ML_CHART_DEFINITIONS } from './ml-charts';
import {
  PYTHON_CHART_GROUPS,
  PYTHON_CHART_KIND_DEFINITIONS,
  PYTHON_SCENE_MARK_DEFINITIONS,
  QUANT_CHART_DEFINITIONS,
} from './python-charts';
import { PLOTLY_CHART_DEFINITIONS } from './plotly-charts';

export const SCENARIOS: ScenarioSummary[] = [
  {
    id: 'surfaces/glass-atelier',
    title: 'Glass Atelier',
    group: 'Surfaces & glass',
    description: 'Real HomeCard, CardTitle, Pill, StatTile, Button, Input, Card and TabBar on a high-contrast backdrop so each glass tier is visible.',
    components: ['HomeCard', 'CardTitle', 'Pill', 'StatTile', 'Button', 'Input', 'Card', 'TabBar'],
  },
  {
    id: 'dashboard/home-card',
    title: 'Dashboard glass card',
    group: 'Dashboard',
    description: 'The real dashboard HomeCard + CardTitle + StatTile + Pill composition, with preview fixtures labelled in the Studio chrome.',
    components: ['HomeCard', 'CardTitle', 'Eyebrow', 'Pill', 'StatTile', 'ChangeText', 'Button'],
  },
  {
    id: 'primitives/buttons',
    title: 'Button variants & sizes',
    group: 'Primitives',
    description: 'Every cva variant of the real ui/button.tsx with default, small and icon sizes. Definition edits target buttonVariants.',
    components: ['Button'],
  },
  {
    id: 'primitives/cards-tabs',
    title: 'Card & TabBar',
    group: 'Primitives',
    description: 'The real Card family and TabBar (glass + subtle) on a neutral surface. Good for radius, spacing, typography and token edits.',
    components: ['Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent', 'CardFooter', 'TabBar'],
  },
  {
    id: 'primitives/inputs',
    title: 'Inputs & actions',
    group: 'Primitives',
    description: 'Real Input and Button controls in a compact form panel, including muted/disabled states.',
    components: ['Input', 'Button', 'Card'],
  },
  ...ML_CHART_DEFINITIONS.map((definition) => ({
    id: definition.scenarioId,
    title: definition.title,
    group: 'Machine Learning Charts',
    description: definition.description,
    components: ['ResponseChart', 'PythonChart'],
  })),
  ...QUANT_CHART_DEFINITIONS.map((definition) => ({
    id: definition.scenarioId,
    title: definition.title,
    group: PYTHON_CHART_GROUPS.quant,
    description: definition.description,
    components: ['ResponseChart', 'PythonChart'],
  })),
  ...PYTHON_CHART_KIND_DEFINITIONS.map((definition) => ({
    id: definition.scenarioId,
    title: definition.title,
    group: PYTHON_CHART_GROUPS.kinds,
    description: definition.description,
    components: ['ResponseChart', 'PythonChart'],
  })),
  ...PYTHON_SCENE_MARK_DEFINITIONS.map((definition) => ({
    id: definition.scenarioId,
    title: definition.title,
    group: PYTHON_CHART_GROUPS.marks,
    description: definition.description,
    components: ['ResponseChart', 'PythonChart'],
  })),
  ...PLOTLY_CHART_DEFINITIONS.map((definition) => ({
    id: definition.scenarioId,
    title: definition.title,
    group: 'Plotly Chart Types',
    description: definition.description,
    components: ['ResponseChart', 'PlotlyChart'],
  })),
];

export const SCENARIO_IDS = SCENARIOS.map((s) => s.id);
