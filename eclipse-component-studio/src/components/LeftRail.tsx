import React from 'react';
import { Cube, ListBullets, MagnifyingGlass, Palette, Stack } from '@phosphor-icons/react';
import { activeTarget, useStudio } from '../store';
import type { LeftTab } from '../types';
import { Badge, Spinner, cx } from '../ui/primitives';

const TABS: Array<{ id: LeftTab; label: string; icon: React.ReactNode }> = [
  { id: 'scenarios', label: 'Screens', icon: <Stack size={14} /> },
  { id: 'components', label: 'Components', icon: <Cube size={14} /> },
  { id: 'layers', label: 'Layers', icon: <ListBullets size={14} /> },
  { id: 'tokens', label: 'Tokens', icon: <Palette size={14} /> },
];

function ScenariosPanel() {
  const scenarios = useStudio((s) => s.scenarios);
  const activeScenario = useStudio((s) => s.scenarioId);
  const loadScenario = useStudio((s) => s.loadScenario);
  const loading = useStudio((s) => s.sessionLoading);
  const groups = React.useMemo(() => {
    const map = new Map<string, typeof scenarios>();
    for (const scenario of scenarios) {
      const list = map.get(scenario.group) ?? [];
      list.push(scenario);
      map.set(scenario.group, list);
    }
    return [...map.entries()];
  }, [scenarios]);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-studio-border-soft px-3.5 py-3">
        <p className="text-[12px] font-medium text-studio-text">Preview scenarios</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-studio-dim">Real Eclipse components rendered from source. Pick one, then click anything on the canvas.</p>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-2.5">
        {groups.map(([group, list]) => (
          <div key={group} className="mb-4 last:mb-0">
            <p className="mb-1.5 px-2 text-[10px] font-medium text-studio-dim">{group}</p>
            <div className="space-y-1">
              {list.map((scenario) => {
                const active = scenario.id === activeScenario;
                return (
                  <button
                    key={scenario.id}
                    type="button"
                    onClick={() => void loadScenario(scenario.id)}
                    className={cx(
                      'group relative w-full rounded-xl border px-2.5 py-2.5 text-left transition-colors',
                      active ? 'border-[rgba(163,255,74,0.24)] bg-[rgba(163,255,74,0.07)]' : 'border-transparent hover:border-studio-border hover:bg-studio-raised',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={cx('text-[12px] font-medium', active ? 'text-studio-text' : 'text-studio-muted group-hover:text-studio-text')}>{scenario.title}</span>
                      {active && loading ? <Spinner size={11} /> : active ? <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" /> : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-studio-dim">{scenario.description}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {scenario.components.slice(0, 4).map((name) => (
                        <span key={name} className="rounded-md border border-studio-border-soft bg-studio-panel px-1.5 py-0.5 text-[9.5px] text-studio-dim">
                          {name}
                        </span>
                      ))}
                      {scenario.components.length > 4 ? <span className="px-1 text-[9.5px] text-studio-dim">+{scenario.components.length - 4}</span> : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {scenarios.length === 0 ? <p className="px-2 text-[11px] text-studio-dim">No scenarios loaded.</p> : null}
      </div>
    </div>
  );
}

function ComponentsPanel() {
  const index = useStudio((s) => s.index);
  const components = useStudio((s) => s.components);
  const [query, setQuery] = React.useState('');
  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const seen = new Set<string>();
    return components
      .filter((c) => {
        if (!q) return true;
        return c.name.toLowerCase().includes(q) || c.file.toLowerCase().includes(q) || c.kind.includes(q);
      })
      .filter((c) => {
        const key = `${c.name}:${c.file}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 120);
  }, [components, query]);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-studio-border-soft px-3.5 py-3">
        <p className="text-[12px] font-medium text-studio-text">Source catalog</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-studio-dim">Read-only index of Eclipse components, variants and editable class sites.</p>
        {index ? (
          <div className="mt-3 grid grid-cols-2 gap-1.5">
            {[
              ['TSX files', index.tsxFiles],
              ['Components', index.components],
              ['Editable sites', index.editableTargets],
              ['cva files', index.cvaComponents],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-lg border border-studio-border-soft bg-studio-panel px-2.5 py-2">
                <div className="font-mono-ui text-[13px] font-medium text-studio-text">{Number(value).toLocaleString()}</div>
                <div className="mt-0.5 text-[10px] text-studio-dim">{label}</div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      <div className="border-b border-studio-border-soft px-3 py-2.5">
        <div className="flex h-8 items-center gap-2 rounded-lg border border-studio-border bg-studio-panel px-2.5 focus-within:border-studio-accent/50">
          <MagnifyingGlass size={13} className="shrink-0 text-studio-dim" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter components or files"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-studio-text outline-none placeholder:text-studio-dim"
            aria-label="Filter components"
          />
          {query ? (
            <button type="button" onClick={() => setQuery('')} className="text-[10px] text-studio-dim hover:text-studio-text">
              Clear
            </button>
          ) : null}
        </div>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {filtered.map((component) => (
          <div key={`${component.name}:${component.file}`} className="group rounded-lg px-2 py-1.5 hover:bg-studio-raised" title={component.file}>
            <div className="flex items-center gap-2">
              <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', component.kind === 'primitive' ? 'bg-studio-accent' : component.kind === 'screen' ? 'bg-studio-blue' : 'bg-studio-dim')} />
              <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-studio-text">{component.name}</span>
              {component.hasCva ? <Badge tone="blue" title="class-variance-authority variants">cva</Badge> : null}
              <span className="shrink-0 font-mono-ui text-[10px] text-studio-dim" title="JSX usages counted across src/">
                {component.usageCount}×
              </span>
            </div>
            <p className="mt-0.5 truncate pl-3.5 font-mono-ui text-[9.5px] text-studio-dim">{component.file.replace('src/components/', '')}</p>
          </div>
        ))}
        {filtered.length === 0 ? <p className="px-2 py-3 text-[11px] text-studio-dim">No components match “{query}”.</p> : null}
        {filtered.length === 120 ? <p className="px-2 py-3 text-[10px] text-studio-dim">Showing the first 120 matches. Refine the filter to narrow the list.</p> : null}
      </div>
    </div>
  );
}

function LayersPanel() {
  const layers = useStudio((s) => s.layers);
  const session = useStudio((s) => s.session);
  const selectLayer = useStudio((s) => s.selectLayer);
  const active = activeTarget(session);
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-studio-border-soft px-3.5 py-3">
        <div className="flex items-center justify-between">
          <p className="text-[12px] font-medium text-studio-text">Layers on canvas</p>
          <span className="font-mono-ui text-[10px] text-studio-dim">{layers.length}</span>
        </div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-studio-dim">Elements with a verified source anchor in the Eclipse checkout.</p>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto py-2">
        {layers.map((layer) => {
          const selected = Boolean(active && active.info.instanceId === layer.instanceId && active.info.anchor === layer.anchor);
          return (
            <button
              key={layer.instanceId}
              type="button"
              onClick={() => selectLayer(layer.instanceId)}
              className={cx(
                'group flex w-full items-center gap-1.5 border-l-2 py-1 pr-2 text-left transition-colors',
                selected ? 'border-studio-accent bg-[rgba(163,255,74,0.08)]' : 'border-transparent hover:bg-studio-raised',
              )}
              style={{ paddingLeft: 10 + Math.min(layer.depth, 8) * 11 }}
              title={`${layer.anchor}\n${layer.text}`}
            >
              <span className={cx('h-1 w-1 shrink-0 rounded-full', selected ? 'bg-studio-accent' : layer.slot ? 'bg-studio-blue/70' : 'bg-studio-dim/60')} />
              <span className={cx('min-w-0 shrink-0 truncate font-mono-ui text-[10.5px]', selected ? 'text-studio-text' : 'text-studio-muted')}>{layer.label}</span>
              {layer.text ? <span className="min-w-0 flex-1 truncate text-[10px] text-studio-dim">{layer.text}</span> : null}
            </button>
          );
        })}
        {layers.length === 0 ? (
          <div className="mx-3 mt-2 rounded-xl border border-dashed border-studio-border px-3 py-4 text-[11px] leading-relaxed text-studio-dim">
            The preview has not reported layers yet. Wait for the scenario to finish loading, then click an element on the canvas.
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TokensPanel() {
  const index = useStudio((s) => s.index);
  if (!index) return <div className="p-4 text-[11px] text-studio-dim">No project index loaded.</div>;
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-studio-border-soft px-3.5 py-3">
        <p className="text-[12px] font-medium text-studio-text">Eclipse design tokens</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-studio-dim">
          Parsed from <span className="font-mono-ui">globals.css</span>. Spacing unit {index.spacingPx}px · base radius {index.radiusPx}px.
        </p>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3.5 py-3">
        <p className="mb-2 text-[10px] font-medium text-studio-dim">Semantic colors</p>
        <div className="space-y-1">
          {index.colorTokens.map((token) => (
            <div key={token.name} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-studio-raised" title={`--${token.name}: ${token.value}`}>
              <span className="h-4 w-4 shrink-0 rounded-[5px] border border-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]" style={{ background: token.value || 'transparent' }} />
              <span className="min-w-0 flex-1 truncate font-mono-ui text-[10.5px] text-studio-text">{token.name}</span>
              <span className="max-w-[110px] shrink-0 truncate font-mono-ui text-[9.5px] text-studio-dim">{token.value}</span>
            </div>
          ))}
        </div>

        <p className="mb-2 mt-5 text-[10px] font-medium text-studio-dim">Frosted-glass recipes</p>
        <div className="space-y-1.5">
          {index.recipes.map((recipe) => (
            <div key={recipe.name} className="rounded-xl border border-studio-border-soft bg-studio-panel px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-ui text-[10.5px] font-medium text-studio-text">{recipe.name}</span>
                <span className="text-[9.5px] text-studio-dim">L{recipe.line}</span>
              </div>
              <p className="mt-0.5 text-[10px] text-studio-dim">{recipe.tier}</p>
              <p className="mt-1 font-mono-ui text-[9.5px] leading-relaxed text-studio-muted">{recipe.blur || 'no blur'}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function LeftRail() {
  const leftTab = useStudio((s) => s.leftTab);
  const setLeftTab = useStudio((s) => s.setLeftTab);
  return (
    <aside className="flex w-[266px] shrink-0 flex-col border-r border-studio-border bg-studio-panel">
      <div className="grid shrink-0 grid-cols-4 border-b border-studio-border-soft px-1.5 pt-1.5" role="tablist" aria-label="Library">
        {TABS.map((tab) => {
          const active = tab.id === leftTab;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setLeftTab(tab.id)}
              className={cx(
                'relative flex h-10 flex-col items-center justify-center gap-0.5 rounded-t-lg text-[10px] font-medium transition-colors',
                active ? 'text-studio-text' : 'text-studio-dim hover:text-studio-muted',
              )}
            >
              <span className={active ? 'text-studio-accent' : ''}>{tab.icon}</span>
              {tab.label}
              {active ? <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-studio-accent" /> : null}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1">
        {leftTab === 'scenarios' ? <ScenariosPanel /> : null}
        {leftTab === 'components' ? <ComponentsPanel /> : null}
        {leftTab === 'layers' ? <LayersPanel /> : null}
        {leftTab === 'tokens' ? <TokensPanel /> : null}
      </div>
    </aside>
  );
}
