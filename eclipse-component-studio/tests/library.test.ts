import { describe, expect, it } from 'vitest';
import type { ComponentSummary } from '../shared/types';
import { buildImportStatement, buildLibrary, cvaBadge, filterLibrary, groupLibrary, propBadge } from '../src/library';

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
    expect(all).toHaveLength(5);
    expect(all.every((entry) => entry.key.includes('::'))).toBe(true);
    const groups = groupLibrary(all);
    expect(groups.map(([name]) => name)).toEqual(['UI primitives', 'Dashboard & cards']);
    expect(groups.find(([name]) => name === 'UI primitives')?.[1].map((e) => e.name).sort()).toEqual(['Button', 'Label', 'TabBar']);
  });

  it('searches with exact name first, then prefix, then substring', () => {
    const all = buildLibrary(components);
    const result = filterLibrary(all, { query: 'label', section: 'All', source: 'all', sort: 'name' });
    expect(result[0].name).toBe('Label');
    const buttons = filterLibrary(all, { query: 'but', section: 'All', source: 'all', sort: 'name' });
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
    expect(filterLibrary(all, { query: '', section: 'All', source: 'all', sort: 'name' }).map((e) => e.name)).toEqual(['Button', 'HomeCard', 'Label', 'StatTile', 'TabBar']);
    const byCategory = filterLibrary(all, { query: '', section: 'All', source: 'all', sort: 'category' });
    expect(byCategory[byCategory.length - 1].name).toBe('StatTile');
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
