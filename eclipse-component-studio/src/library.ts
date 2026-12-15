import type { ComponentSummary } from '../shared/types';
import type { LibrarySort, LibrarySource } from './types';

export const GROUP_ORDER = ['UI primitives', 'Layout & chrome', 'Dashboard & cards', 'Charts & data', 'Chat, bots & responses', 'Other screens', 'Other components'];
export const GROUP_CHIP: Record<string, string> = {
  'UI primitives': 'Primitives',
  'Layout & chrome': 'Layout',
  'Dashboard & cards': 'Dashboard',
  'Charts & data': 'Charts & tables',
  'Chat, bots & responses': 'Chat & bots',
  'Other screens': 'Screens',
  'Other components': 'Other',
};

export function componentGroup(component: Pick<ComponentSummary, 'file'>): string {
  const file = component.file;
  if (file.startsWith('src/components/ui/')) return 'UI primitives';
  if (/^src\/components\/(layout|workbench|workspace|terminal)\//.test(file) || /^src\/components\/screens\/workbench\//.test(file)) return 'Layout & chrome';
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

export function sourceMatches(component: Pick<ComponentSummary, 'hasCva' | 'propsInferred' | 'props'>, source: LibrarySource): boolean {
  if (source === 'all') return true;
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
