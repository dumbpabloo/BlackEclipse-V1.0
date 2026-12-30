'use client';

// Shared filter toolbar for the Learning Journey provenance graph (sidebar
// dialog + Learning Journey screen). All filtering is client-side over the
// loaded, read-only graph payload; counts are derived, never fabricated.

import { useMemo, useState } from 'react';
import { Search } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { LearningJourney } from '@/lib/harness/skills-types';
import {
  DEFAULT_GRAPH_FILTER,
  GRAPH_DATE_RANGES,
  GRAPH_PRESETS,
  filterLearningGraph,
  graphPresetFilter,
  isGraphFilterActive,
  kindLabel,
  matchGraphPreset,
  type GraphDateRange,
  type GraphPresetId,
  type LearningGraphFilter,
} from '@/lib/skills/graph-filter';
import { KIND_COLOR, type GraphLayout } from './learning-graph';

export function useLearningGraphFilters(
  graph: LearningJourney | null,
  initialFilter?: LearningGraphFilter,
) {
  const [filter, setFilter] = useState<LearningGraphFilter>(initialFilter ?? DEFAULT_GRAPH_FILTER);
  const filteredGraph = useMemo(
    () => (graph ? filterLearningGraph(graph, filter) : null),
    [graph, filter],
  );
  // Per-kind counts follow the non-kind filters so toggling one kind does not
  // hide how many of the other kinds are available.
  const kindCounts = useMemo(
    () =>
      graph
        ? filterLearningGraph(graph, { ...filter, kinds: null, statuses: null }).stats.byKind
        : {},
    [graph, filter],
  );
  return { filter, setFilter, filteredGraph, kindCounts };
}

function uniq(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.filter((v): v is string => Boolean(v)))).sort((a, b) =>
    a.localeCompare(b),
  );
}

const selectCls =
  'h-9 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50';

export function LearningGraphFilters({
  graph,
  filter,
  onChange,
  filteredGraph,
  kindCounts,
  layout,
  onLayoutChange,
}: {
  graph: LearningJourney;
  filter: LearningGraphFilter;
  onChange: (filter: LearningGraphFilter) => void;
  filteredGraph: LearningJourney;
  kindCounts: Record<string, number>;
  layout?: GraphLayout;
  onLayoutChange?: (layout: GraphLayout) => void;
}) {
  const allKinds = useMemo(
    () =>
      Object.keys(graph.stats.byKind).sort(
        (a, b) => (graph.stats.byKind[b] ?? 0) - (graph.stats.byKind[a] ?? 0) || a.localeCompare(b),
      ),
    [graph],
  );
  const statuses = useMemo(() => uniq(graph.nodes.map((n) => n.status)), [graph]);
  const scopes = useMemo(() => uniq(graph.nodes.map((n) => n.scope)), [graph]);
  const relations = useMemo(() => uniq(graph.edges.map((e) => e.relation)), [graph]);

  const selectedKinds = filter.kinds ?? allKinds;
  const selectedSet = new Set(selectedKinds);
  const active = isGraphFilterActive(filter);
  const activePreset = matchGraphPreset(filter);

  const toggleKind = (kind: string) => {
    const next = new Set(selectedKinds);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    const nextList = allKinds.filter((k) => next.has(k));
    onChange({
      ...filter,
      statuses: null,
      kinds: nextList.length === allKinds.length ? null : nextList,
    });
  };

  const set = <K extends keyof LearningGraphFilter>(key: K, value: LearningGraphFilter[K]) => {
    onChange({ ...filter, [key]: value });
  };

  const applyPreset = (id: GraphPresetId) => {
    onChange(graphPresetFilter(id, filter));
  };

  return (
    <div className="flex shrink-0 flex-col gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          className="inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
          role="group"
          aria-label="Graph lens"
        >
          {GRAPH_PRESETS.map((preset) => {
            const on = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={on}
                title={preset.hint}
                onClick={() => applyPreset(preset.id)}
                className={cn(
                  'h-8 cursor-pointer rounded-md px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                  on
                    ? 'bg-primary/15 text-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {layout && onLayoutChange && (
          <div
            className="inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
            role="group"
            aria-label="Graph layout"
          >
            {(['force', 'flow'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={layout === mode}
                title={
                  mode === 'force'
                    ? 'Force layout — cluster exploration'
                    : 'Flow layout — left-to-right provenance columns'
                }
                onClick={() => onLayoutChange(mode)}
                className={cn(
                  'h-8 cursor-pointer rounded-md px-3 text-xs capitalize transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                  layout === mode
                    ? 'bg-white/[0.07] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {mode}
              </button>
            ))}
          </div>
        )}

        <label className="relative min-w-[160px] flex-1 sm:max-w-[240px]">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            value={filter.query}
            onChange={(e) => set('query', e.target.value)}
            placeholder="Search label or id"
            aria-label="Search graph"
            className="h-9 w-full rounded-lg border border-white/10 bg-white/[0.03] pl-9 pr-3 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-primary/50"
          />
        </label>

        <div className="ml-auto flex items-center gap-3">
          <span className="font-mono text-[11px] text-muted-foreground">
            Showing <span className="font-medium text-foreground">{filteredGraph.stats.nodeCount}</span> of{' '}
            {graph.stats.nodeCount} nodes ·{' '}
            <span className="font-medium text-foreground">{filteredGraph.stats.edgeCount}</span> of{' '}
            {graph.stats.edgeCount} edges
          </span>
          <button
            type="button"
            disabled={!active}
            onClick={() => onChange(DEFAULT_GRAPH_FILTER)}
            className="cursor-pointer rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-white/[0.04] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            Clear filters
          </button>
        </div>
      </div>

      <div className="space-y-2 border-t border-white/[0.06] pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
              role="group"
              aria-label="Created date range"
            >
              {GRAPH_DATE_RANGES.map((range) => (
                <button
                  key={range.id}
                  type="button"
                  aria-pressed={filter.range === range.id}
                  onClick={() => set('range', range.id as GraphDateRange)}
                  className={cn(
                    'h-8 cursor-pointer rounded-md px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                    filter.range === range.id
                      ? 'bg-white/[0.07] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {range.label}
                </button>
              ))}
            </div>

            {statuses.length > 1 && (
              <select
                aria-label="Status"
                value={statuses.includes(filter.status) ? filter.status : 'all'}
                onChange={(e) => set('status', e.target.value)}
                className={selectCls}
              >
                <option value="all">Any status</option>
                {statuses.map((status) => (
                  <option key={status} value={status}>
                    {status.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            )}

            {scopes.length > 0 && (
              <select
                aria-label="Scope"
                value={scopes.includes(filter.scope) ? filter.scope : 'all'}
                onChange={(e) => set('scope', e.target.value)}
                className={selectCls}
              >
                <option value="all">Any scope</option>
                {scopes.map((scope) => (
                  <option key={scope} value={scope}>
                    {scope}
                  </option>
                ))}
              </select>
            )}

            {relations.length > 0 && (
              <select
                aria-label="Relation"
                value={relations.includes(filter.relation) ? filter.relation : 'all'}
                onChange={(e) => set('relation', e.target.value)}
                className={selectCls}
              >
                <option value="all">Any relation</option>
                {relations.map((relation) => (
                  <option key={relation} value={relation}>
                    {relation.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              aria-pressed={filter.connectedOnly}
              onClick={() => set('connectedOnly', !filter.connectedOnly)}
              className={cn(
                'inline-flex h-9 cursor-pointer items-center rounded-lg border px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                filter.connectedOnly
                  ? 'border-white/[0.12] bg-white/[0.055] text-foreground'
                  : 'border-white/10 text-muted-foreground hover:bg-white/[0.03] hover:text-foreground',
              )}
            >
              Connected only
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {allKinds.map((kind) => {
              const on = selectedSet.has(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleKind(kind)}
                  className={cn(
                    'inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                    on
                      ? 'border-white/[0.12] bg-white/[0.055] text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-white/[0.03] hover:text-foreground',
                  )}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: KIND_COLOR[kind] ?? '#94a3b8' }}
                    aria-hidden="true"
                  />
                  <span>{kindLabel(kind)}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {kindCounts[kind] ?? 0}
                  </span>
                </button>
              );
            })}
          </div>
      </div>
    </div>
  );
}
