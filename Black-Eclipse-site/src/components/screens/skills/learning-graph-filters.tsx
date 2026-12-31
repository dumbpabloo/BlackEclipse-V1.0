"use client";

// Shared filter toolbar for the Learning Journey provenance graph (sidebar
// dialog + Learning Journey screen). All filtering is client-side over the
// loaded, read-only graph payload; counts are derived, never fabricated.

import { useMemo, useState } from "react";
import { Search } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { LearningJourney } from "@/lib/harness/skills-types";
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
} from "@/lib/skills/graph-filter";
import { KIND_COLOR, type GraphLayout } from "./learning-graph";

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
  "h-9 w-auto rounded-full border border-white/10 bg-white/[0.03] px-3 text-xs text-muted-foreground";

const pillCls = "h-8 cursor-pointer rounded-full px-3 text-xs";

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
    <div className="glass-card-subtle flex shrink-0 flex-col gap-2 rounded-2xl border border-white/10 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.02] p-1"
          role="group"
          aria-label="Graph lens"
        >
          {GRAPH_PRESETS.map((preset) => {
            const on = activePreset === preset.id;
            return (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant={on ? "default" : "ghost"}
                aria-pressed={on}
                title={preset.hint}
                onClick={() => applyPreset(preset.id)}
                className={cn(pillCls, !on && "text-muted-foreground hover:text-foreground")}
              >
                {preset.label}
              </Button>
            );
          })}
        </div>

        {layout && onLayoutChange && (
          <div
            className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.02] p-1"
            role="group"
            aria-label="Graph layout"
          >
            {(["force", "flow"] as const).map((mode) => {
              const on = layout === mode;
              return (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={on ? "default" : "ghost"}
                  aria-pressed={on}
                  title={
                    mode === "force"
                      ? "Force layout — cluster exploration"
                      : "Flow layout — left-to-right provenance columns"
                  }
                  onClick={() => onLayoutChange(mode)}
                  className={cn(pillCls, "capitalize", !on && "text-muted-foreground hover:text-foreground")}
                >
                  {mode}
                </Button>
              );
            })}
          </div>
        )}

        <label className="relative min-w-[160px] flex-1 sm:max-w-[240px]">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={filter.query}
            onChange={(e) => set("query", e.target.value)}
            placeholder="Search label or id"
            aria-label="Search graph"
            className="h-9 w-full rounded-full border-white/10 bg-white/[0.03] pl-9 pr-3 text-xs text-foreground placeholder:text-muted-foreground/60"
          />
        </label>

        <div className="ml-auto flex items-center gap-3">
          <span className="font-mono text-[11px] text-muted-foreground">
            Showing <span className="font-medium text-foreground">{filteredGraph.stats.nodeCount}</span> of{" "}
            {graph.stats.nodeCount} nodes ·{" "}
            <span className="font-medium text-foreground">{filteredGraph.stats.edgeCount}</span> of{" "}
            {graph.stats.edgeCount} edges
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!active}
            onClick={() => onChange(DEFAULT_GRAPH_FILTER)}
            className="h-7 cursor-pointer rounded-full px-2.5 text-[11px] text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
          >
            Clear filters
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.02] p-1"
              role="group"
              aria-label="Created date range"
            >
              {GRAPH_DATE_RANGES.map((range) => {
                const on = filter.range === range.id;
                return (
                  <Button
                    key={range.id}
                    type="button"
                    size="sm"
                    variant={on ? "default" : "ghost"}
                    aria-pressed={on}
                    onClick={() => set("range", range.id as GraphDateRange)}
                    className={cn(pillCls, !on && "text-muted-foreground hover:text-foreground")}
                  >
                    {range.label}
                  </Button>
                );
              })}
            </div>

            {statuses.length > 1 && (
              <Select
                items={{
                  all: "Any status",
                  ...Object.fromEntries(statuses.map((status) => [status, status.replace(/_/g, " ")])),
                }}
                value={statuses.includes(filter.status) ? filter.status : "all"}
                onValueChange={(value) => set("status", value ?? "all")}
              >
                <SelectTrigger aria-label="Status" className={selectCls}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any status</SelectItem>
                  {statuses.map((status) => (
                    <SelectItem key={status} value={status}>
                      {status.replace(/_/g, " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {scopes.length > 0 && (
              <Select
                items={{
                  all: "Any scope",
                  ...Object.fromEntries(scopes.map((scope) => [scope, scope])),
                }}
                value={scopes.includes(filter.scope) ? filter.scope : "all"}
                onValueChange={(value) => set("scope", value ?? "all")}
              >
                <SelectTrigger aria-label="Scope" className={selectCls}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any scope</SelectItem>
                  {scopes.map((scope) => (
                    <SelectItem key={scope} value={scope}>
                      {scope}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {relations.length > 0 && (
              <Select
                items={{
                  all: "Any relation",
                  ...Object.fromEntries(relations.map((relation) => [relation, relation.replace(/_/g, " ")])),
                }}
                value={relations.includes(filter.relation) ? filter.relation : "all"}
                onValueChange={(value) => set("relation", value ?? "all")}
              >
                <SelectTrigger aria-label="Relation" className={selectCls}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any relation</SelectItem>
                  {relations.map((relation) => (
                    <SelectItem key={relation} value={relation}>
                      {relation.replace(/_/g, " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <Button
              type="button"
              size="sm"
              variant={filter.connectedOnly ? "default" : "outline"}
              aria-pressed={filter.connectedOnly}
              onClick={() => set("connectedOnly", !filter.connectedOnly)}
              className="h-9 cursor-pointer rounded-full border-white/10 bg-white/[0.03] px-3 text-xs"
            >
              Connected only
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {allKinds.map((kind) => {
              const on = selectedSet.has(kind);
              return (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant={on ? "default" : "outline"}
                  aria-pressed={on}
                  onClick={() => toggleKind(kind)}
                  className={cn(
                    "h-8 cursor-pointer gap-2 rounded-full px-2.5 text-xs",
                    !on && "border-white/10 bg-white/[0.02] text-muted-foreground hover:bg-white/[0.05] hover:text-foreground",
                  )}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: KIND_COLOR[kind] ?? "#94a3b8" }}
                    aria-hidden="true"
                  />
                  <span>{kindLabel(kind)}</span>
                  <span className="font-mono text-[11px] opacity-70">
                    {kindCounts[kind] ?? 0}
                  </span>
                </Button>
              );
            })}
          </div>
      </div>
    </div>
  );
}
