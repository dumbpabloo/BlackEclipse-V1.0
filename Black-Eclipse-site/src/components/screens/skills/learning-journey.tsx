"use client";

// ── Learning Journey (Phase 6 / graph view) ─────────────────────────────────
// A derived, read-only graph of how skills and memories came to exist. Nodes and
// edges are projected from canonical rows — this never writes and never exposes
// secrets. The main view is a provenance graph (force or flow layout); selecting
// a node opens an actionable inspector. A full-page mode gives the graph room.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  GitBranch, Maximize2, Minimize2, RefreshCcw, X, ZoomIn, ZoomOut,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { learningJourney } from "@/lib/harness/clients/skills-browser";
import type {
  JourneyNode, LearningCandidate, LearningJourney, SkillSummary,
} from "@/lib/harness/skills-types";
import {
  filterLearningGraph, graphPresetFilter, matchGraphPreset,
  type GraphPresetId, type LearningGraphFilter,
} from "@/lib/skills/graph-filter";
import { EmptyState, ErrorState, formatWhen, LoadingState, PanelHeader } from "./skill-ui";
import {
  FullPageButton, KIND_COLOR, LearningGraphChart, type GraphLayout, type LearningGraphHandle,
} from "./learning-graph";
import { LearningGraphFilters, useLearningGraphFilters } from "./learning-graph-filters";
import { PaginationFooter, usePagination } from "@/components/ui/pagination";
import { RslDriftBadge } from "./rsl-drift-badge";

const KIND_STYLE: Record<string, string> = {
  memory: "border-violet-400/30 bg-violet-400/10 text-violet-300",
  skill: "border-primary/30 bg-primary/10 text-primary",
  skill_version: "border-sky-400/30 bg-sky-400/10 text-sky-300",
  learning_candidate: "border-amber-400/30 bg-amber-400/10 text-amber-300",
  correction: "border-rose-400/30 bg-rose-400/10 text-rose-300",
  mistake: "border-orange-400/30 bg-orange-400/10 text-orange-300",
  promotion: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
  execution: "border-cyan-400/30 bg-cyan-400/10 text-cyan-300",
  session: "border-border/40 text-muted-foreground",
  evaluation: "border-blue-400/30 bg-blue-400/10 text-blue-300",
};

const PENDING_STATUSES = new Set(["new", "detected", "pending", "needs_review"]);

export interface LearningJourneyPanelProps {
  skills?: SkillSummary[];
  candidates?: LearningCandidate[];
  isOperator?: boolean;
  /** Skill id (or graph node id) to select when opened from "View in Graph". */
  focusNodeId?: string | null;
  /** Requests a lens (e.g. `pending` from the Pending Review metric). */
  presetRequest?: { preset: GraphPresetId; nonce: number } | null;
  onOpenSkill?: (skillId: string) => void;
  onToggleLifecycle?: (skillId: string, action: "enable" | "disable") => void | Promise<void>;
  onGenerateDraft?: (candidateId: string) => void | Promise<void>;
  onRejectCandidate?: (candidateId: string) => void | Promise<void>;
  onOpenRun?: (runId: string) => void;
}

export function LearningJourneyPanel({
  skills = [],
  candidates = [],
  isOperator = false,
  focusNodeId = null,
  presetRequest = null,
  onOpenSkill,
  onToggleLifecycle,
  onGenerateDraft,
  onRejectCandidate,
  onOpenRun,
}: LearningJourneyPanelProps = {}) {
  const [graph, setGraph] = useState<LearningJourney | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [layout, setLayout] = useState<GraphLayout>("force");
  const [isolated, setIsolated] = useState<string[] | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Start on the `Learned Skills` lens; fall back to Full Provenance if the
  // graph only holds raw memories/sessions (so the canvas is never empty).
  const { filter, setFilter, filteredGraph, kindCounts } = useLearningGraphFilters(
    graph,
    graphPresetFilter("learned"),
  );
  const activeGraph = filteredGraph ?? graph;

  const updateFilter = useCallback(
    (next: LearningGraphFilter) => {
      setFilter(next);
      setIsolated(null);
    },
    [setFilter],
  );

  const load = useCallback(async (showSpinner = true) => {
    if (showSpinner) setLoading(true); else setRefreshing(true);
    setError(null);
    try { setGraph(await learningJourney()); }
    catch (err) { setError(err instanceof Error ? err.message : "failed to load"); }
    finally { if (showSpinner) setLoading(false); else setRefreshing(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // Freshness: when the tab/window regains focus, silently refresh so a mutation
  // made elsewhere is reflected without a full app restart.
  useEffect(() => {
    const onFocus = () => { void load(false); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [load]);

  // If the default `Learned Skills` lens matches nothing on a non-empty graph,
  // widen to full so the canvas is never empty. Explicit lenses (Pending
  // Review, Full Provenance) are left alone even when they match nothing.
  useEffect(() => {
    if (!graph || graph.nodes.length === 0) return;
    if (matchGraphPreset(filter) !== "learned") return;
    if (filterLearningGraph(graph, filter).nodes.length > 0) return;
    setFilter(graphPresetFilter("full", filter));
    // Only re-evaluate when a new graph payload arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  const appliedPresetNonce = useRef<number | null>(null);
  const appliedFocus = useRef<string | null>(null);

  // External lens request (e.g. clicking "Pending Review" in the metrics strip).
  useEffect(() => {
    if (!presetRequest || !graph) return;
    if (appliedPresetNonce.current === presetRequest.nonce) return;
    appliedPresetNonce.current = presetRequest.nonce;
    // An explicit metric click requests a clean lens, not the previous search.
    setFilter(graphPresetFilter(presetRequest.preset));
    setIsolated(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetRequest?.nonce, graph]);

  // External focus request ("View in Graph" from a skill card/detail).
  useEffect(() => {
    if (!focusNodeId || !graph) return;
    const id =
      focusNodeId.startsWith("skill:") || focusNodeId.startsWith("candidate:")
        ? focusNodeId
        : `skill:${focusNodeId}`;
    if (!graph.nodes.some((n) => n.id === id)) return;
    if (appliedFocus.current === id) return;
    appliedFocus.current = id;
    setSelected(id);
    setIsolated(null);
    if (!filterLearningGraph(graph, filter).nodes.some((n) => n.id === id)) {
      // Reset filters rather than half-apply them: the target must be visible.
      setFilter(graphPresetFilter("full"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNodeId, graph]);

  // Esc closes the full-page graph and page scroll is locked while it is open.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [expanded]);

  const isolatedGraph = useMemo(() => {
    const base = activeGraph;
    if (!base || !isolated) return base;
    const keep = new Set(isolated);
    const nodes = base.nodes.filter((n) => keep.has(n.id));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = base.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
    const byKind: Record<string, number> = {};
    for (const node of nodes) byKind[node.kind] = (byKind[node.kind] ?? 0) + 1;
    return {
      ...base,
      nodes,
      edges,
      stats: { ...base.stats, nodeCount: nodes.length, edgeCount: edges.length, byKind },
    };
  }, [activeGraph, isolated]);

  const shownGraph = isolatedGraph;

  const nodeById = useMemo(() => {
    const map = new Map<string, JourneyNode>();
    shownGraph?.nodes.forEach((n) => map.set(n.id, n));
    return map;
  }, [shownGraph]);

  const selectedNode = selected ? nodeById.get(selected) ?? null : null;

  const visibleEdges = useMemo(() => {
    if (!shownGraph) return [];
    return selected
      ? shownGraph.edges.filter((e) => e.source === selected || e.target === selected)
      : shownGraph.edges;
  }, [shownGraph, selected]);

  const relationPager = usePagination(visibleEdges, 25);

  const kinds = useMemo(() => Object.keys(graph?.stats.byKind ?? {}), [graph]);

  const selectedSkill = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== "skill") return null;
    const raw = (selectedNode as { skillId?: string }).skillId
      ?? selectedNode.id.replace(/^skill:/, "");
    return skills.find((s) => s.id === raw) ?? null;
  }, [selectedNode, skills]);

  const selectedCandidate = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== "learning_candidate") return null;
    const raw = (selectedNode as { candidateId?: string }).candidateId
      ?? selectedNode.id.replace(/^candidate:/, "");
    return candidates.find((c) => c.id === raw) ?? null;
  }, [selectedNode, candidates]);

  const isolateNeighbourhood = useCallback(() => {
    if (!selected || !activeGraph) return;
    const keep = new Set<string>([selected]);
    for (const edge of activeGraph.edges) {
      if (edge.source === selected) keep.add(edge.target);
      if (edge.target === selected) keep.add(edge.source);
    }
    setIsolated(Array.from(keep));
  }, [selected, activeGraph]);

  const runAction = useCallback(async (fn: () => void | Promise<void>) => {
    setActionBusy(true);
    try { await fn(); } finally { setActionBusy(false); }
  }, []);

  if (loading) {
    return <LoadingState label="Loading the learning journey…" hint="First load can start the Python runtime." />;
  }
  if (error) return <ErrorState message={error} title="Could not load the journey" />;
  if (!graph) return null;

  const hasGraph = graph.nodes.length > 0;

  const recentPending = candidates.filter((c) => PENDING_STATUSES.has(c.status)).slice(0, 6);
  const learnedSkills = skills
    .filter((s) => s.origin === "learning" || s.provenance === "generated")
    .slice(0, 6);
  const quickSkills = (learnedSkills.length > 0 ? learnedSkills : skills).slice(0, 6);

  const focusNode = (id: string) => {
    if (graph.nodes.some((n) => n.id === id)) {
      if (!filterLearningGraph(graph, filter).nodes.some((n) => n.id === id)) {
        setFilter(graphPresetFilter("full", filter));
      }
      setSelected(id);
      setIsolated(null);
    }
  };

  const graphBlock = (fullPage: boolean, legend = true) => (
    <JourneyCanvas
      graph={shownGraph ?? graph}
      selectedId={selected}
      layout={layout}
      onSelect={(node) => setSelected(node ? node.id : null)}
      fullPage={fullPage}
      legend={legend}
      emptyLabel={
        isolated
          ? "No nodes in this neighbourhood."
          : "No nodes match these filters."
      }
    />
  );

  return (
    <div className="animate-fade-in-up">
      <PanelHeader
        icon={GitBranch}
        title="Learning journey"
        description={
          <>
            <span className="flex flex-wrap items-center gap-2">
              <RslDriftBadge />
              <span>
                How each skill and memory came to exist — created from, corrected by, superseded by,
                promoted from. Derived from canonical records; read-only, scope-isolated, and never a
                second source of truth.
              </span>
            </span>
            {graph.generatedAt && (
              <span className="mt-1 block text-[10px] text-muted-foreground/80">
                Last updated {formatWhen(graph.generatedAt)}
                {graph.watermark && graph.watermark !== graph.generatedAt && (
                  <> · newest record {formatWhen(graph.watermark)}</>
                )}
                {refreshing ? " · refreshing…" : " · refreshes on focus"}
              </span>
            )}
          </>
        }
        actions={
          <>
            {hasGraph && <FullPageButton onClick={() => setExpanded(true)} />}
            <Button size="sm" variant="outline" className="rounded-xl cursor-pointer" disabled={refreshing} onClick={() => void load()}>
              <RefreshCcw size={13} className={"mr-1" + (refreshing ? " animate-spin" : "")} /> Refresh
            </Button>
          </>
        }
      />

      {hasGraph && (
        <div className="mb-4">
          <LearningGraphFilters
            graph={graph}
            filter={filter}
            onChange={updateFilter}
            filteredGraph={activeGraph ?? graph}
            kindCounts={kindCounts}
            layout={layout}
            onLayoutChange={setLayout}
          />
        </div>
      )}

      {!hasGraph ? (
        <EmptyState
          icon={GitBranch}
          title="Nothing learned yet"
          hint="The journey grows as memories are saved, skills are drafted, evaluated and promoted."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1.7fr_1fr]">
          <div className="rounded-2xl border border-white/10 glass-card p-2">
            {graphBlock(false)}
            <div className="flex flex-wrap items-center gap-3 px-2 pb-1 pt-2 text-[10px] text-muted-foreground/70">
              <span>
                {shownGraph?.stats.nodeCount ?? 0} of {graph.stats.nodeCount} nodes ·{" "}
                {shownGraph?.stats.edgeCount ?? 0} of {graph.stats.edgeCount} edges
                {graph.stats.truncated ? " · truncated" : ""}
                {isolated ? " · neighbourhood isolated" : ""}
              </span>
              {isolated && (
                <button
                  type="button"
                  onClick={() => setIsolated(null)}
                  className="cursor-pointer rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-white/[0.05]"
                >
                  Show all nodes
                </button>
              )}
              <span className="italic">Drag to rearrange · scroll to zoom · click a node for actions</span>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 glass-card p-4">
            {selectedNode ? (
              <>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide", KIND_STYLE[selectedNode.kind] ?? "border-border/40 text-muted-foreground")}>{selectedNode.kind}</span>
                  <button onClick={() => setSelected(null)} className="rounded-md p-0.5 text-muted-foreground hover:text-foreground cursor-pointer" title="Clear selection">
                    <X size={12} />
                  </button>
                </div>
                <p className="text-[12px] font-semibold text-foreground break-words">{selectedNode.label || selectedNode.id}</p>

                {selectedNode.kind === "skill" && (
                  <div className="mt-3 space-y-2">
                    {selectedSkill ? (
                      <>
                        <p className="text-[11px] leading-relaxed text-muted-foreground">{selectedSkill.description}</p>
                        <dl className="space-y-1">
                          <Meta label="id" value={selectedSkill.id} />
                          <Meta label="status" value={selectedSkill.status} />
                          <Meta label="category" value={selectedSkill.category} />
                          <Meta label="risk" value={selectedSkill.riskLevel} />
                          {selectedSkill.origin ? <Meta label="origin" value={selectedSkill.origin} /> : null}
                        </dl>
                      </>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">Skill metadata is not in the library list.</p>
                    )}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {selectedSkill && onOpenSkill && (
                        <Button size="sm" className="cursor-pointer rounded-lg" onClick={() => onOpenSkill(selectedSkill.id)}>
                          Open &amp; Edit
                        </Button>
                      )}
                      {selectedSkill && onToggleLifecycle && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="cursor-pointer rounded-lg"
                          disabled={!isOperator || actionBusy}
                          onClick={() => void runAction(async () => {
                            await onToggleLifecycle(
                              selectedSkill.id,
                              selectedSkill.status === "enabled" ? "disable" : "enable",
                            );
                            await load(false);
                          })}
                        >
                          {selectedSkill.status === "enabled" ? "Disable" : "Enable"}
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" className="cursor-pointer rounded-lg" onClick={isolateNeighbourhood}>
                        Isolate neighbourhood
                      </Button>
                    </div>
                  </div>
                )}

                {selectedNode.kind === "learning_candidate" && (
                  <div className="mt-3 space-y-2">
                    <dl className="space-y-1">
                      <Meta label="status" value={selectedNode.status} />
                      {selectedCandidate ? (
                        <>
                          <Meta label="confidence" value={`${(selectedCandidate.confidence * 100).toFixed(0)}%`} />
                          {selectedCandidate.problem ? <Meta label="problem" value={selectedCandidate.problem} /> : null}
                          {selectedCandidate.proposedLesson ? <Meta label="lesson" value={selectedCandidate.proposedLesson} /> : null}
                        </>
                      ) : (
                        <Meta label="created" value={formatWhen(selectedNode.createdAt)} />
                      )}
                    </dl>
                    {selectedCandidate && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {onGenerateDraft && (
                          <Button
                            size="sm"
                            className="cursor-pointer rounded-lg"
                            disabled={!isOperator || actionBusy || selectedCandidate.status === "rejected"}
                            onClick={() => void runAction(async () => {
                              await onGenerateDraft(selectedCandidate.id);
                              await load(false);
                            })}
                          >
                            Generate Draft
                          </Button>
                        )}
                        {onRejectCandidate && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="cursor-pointer rounded-lg text-rose-300"
                            disabled={!isOperator || actionBusy || selectedCandidate.status === "rejected"}
                            onClick={() => void runAction(async () => {
                              await onRejectCandidate(selectedCandidate.id);
                              await load(false);
                            })}
                          >
                            Reject
                          </Button>
                        )}
                        {selectedCandidate.sourceRunId && onOpenRun && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="cursor-pointer rounded-lg"
                            onClick={() => onOpenRun(selectedCandidate.sourceRunId!)}
                          >
                            View Source Run
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {selectedNode.kind !== "skill" && selectedNode.kind !== "learning_candidate" && (
                  <>
                    <dl className="mt-2 space-y-1">
                      <Meta label="status" value={selectedNode.status} />
                      {selectedNode.scope ? <Meta label="scope" value={String(selectedNode.scope)} /> : null}
                      {selectedNode.createdAt ? <Meta label="created" value={formatWhen(selectedNode.createdAt)} /> : null}
                      <Meta label="relations" value={String(visibleEdges.length)} />
                    </dl>
                    <div className="mt-2">
                      <Button size="sm" variant="ghost" className="cursor-pointer rounded-lg" onClick={isolateNeighbourhood}>
                        Isolate neighbourhood
                      </Button>
                    </div>
                  </>
                )}

                <p className="mt-3 mb-1 text-[10px] tracking-normal font-medium text-muted-foreground">Relations</p>
                <div className="max-h-[220px] overflow-y-auto space-y-1.5">
                  {visibleEdges.length === 0 ? (
                    <p className="text-[10px] text-muted-foreground">No relations.</p>
                  ) : relationPager.pageItems.map((edge, i) => {
                    const isSource = edge.source === selected;
                    const otherId = isSource ? edge.target : edge.source;
                    return (
                      <button key={`${edge.source}-${edge.target}-${i}`} onClick={() => setSelected(otherId)}
                        className="block w-full text-left text-[10px] text-muted-foreground hover:text-foreground cursor-pointer">
                        <span className="text-primary">{isSource ? edge.relation : `← ${edge.relation}`}</span>{" "}
                        <span className="text-foreground">{nodeById.get(otherId)?.label || otherId}</span>
                      </button>
                    );
                  })}
                </div>
                <PaginationFooter pagination={relationPager} label="relations" />
              </>
            ) : (
              <>
                <p className="mb-2 text-[10px] tracking-normal font-medium text-muted-foreground">
                  Recently learned &amp; pending
                </p>
                <div className="max-h-[520px] space-y-1.5 overflow-y-auto">
                  {recentPending.map((candidate) => (
                    <button
                      key={candidate.id}
                      type="button"
                      onClick={() => focusNode(`candidate:${candidate.id}`)}
                      className="flex w-full items-start justify-between gap-2 rounded-xl border border-amber-400/15 bg-amber-400/[0.04] px-2.5 py-2 text-left transition-colors hover:border-amber-400/30 cursor-pointer"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[11px] font-medium text-foreground">{candidate.title}</span>
                        <span className="block truncate text-[10px] text-muted-foreground">{candidate.problem ?? candidate.candidateType}</span>
                      </span>
                      <span className="shrink-0 rounded-full border border-amber-400/25 px-1.5 py-0.5 text-[9px] font-medium text-amber-300">
                        {candidate.status}
                      </span>
                    </button>
                  ))}
                  {quickSkills.map((skill) => (
                    <button
                      key={skill.id}
                      type="button"
                      onClick={() => focusNode(`skill:${skill.id}`)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-2.5 py-2 text-left transition-colors hover:border-white/[0.16] cursor-pointer"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[11px] font-medium text-foreground">{skill.name}</span>
                        <span className="block truncate font-mono text-[10px] text-muted-foreground">{skill.id}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">{skill.status.replace(/_/g, " ")}</span>
                    </button>
                  ))}
                  {recentPending.length === 0 && quickSkills.length === 0 && (
                    <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <GitBranch size={12} /> Nothing learned yet.
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Full-page graph — portaled to <body> so a transformed ancestor cannot
          trap the fixed overlay. */}
      {expanded && hasGraph && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[86] flex flex-col bg-background">
          <div className="flex items-center gap-2 border-b border-border/10 px-4 py-2.5">
            <span className="text-[10px] font-medium tracking-normal text-foreground">Learning journey</span>
            <span className="font-mono text-[10px] text-muted-foreground">
              {shownGraph?.stats.nodeCount ?? 0} of {graph.stats.nodeCount} nodes ·{" "}
              {shownGraph?.stats.edgeCount ?? 0} of {graph.stats.edgeCount} edges
              {graph.stats.truncated ? " · truncated" : ""}
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              <span className="hidden flex-wrap items-center gap-2 lg:flex">
                {kinds.map((k) => (
                  <span key={k} className="inline-flex items-center gap-1 text-[10px] font-mono text-muted-foreground">
                    <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: KIND_COLOR[k] ?? "#94a3b8" }} />
                    {k} · {graph.stats.byKind[k]}
                  </span>
                ))}
              </span>
              <button onClick={() => setExpanded(false)} className="glass-button flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer" title="Exit full page (Esc)">
                <Minimize2 size={11} /> Exit
              </button>
              <button onClick={() => setExpanded(false)} className="rounded-lg p-1.5 text-muted-foreground hover:text-rose-400 cursor-pointer" aria-label="Close full-page graph">
                <X size={15} />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 p-3">{graphBlock(true, false)}</div>
          <div className="border-t border-border/10 px-4 py-2 text-[10px] text-muted-foreground/60">
            Drag to rearrange, scroll to zoom. Click a node for actions.
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** The chart plus its inline legend + zoom/fit controls. */
function JourneyCanvas({
  graph,
  selectedId,
  layout,
  onSelect,
  fullPage,
  legend,
  emptyLabel,
}: {
  graph: LearningJourney;
  selectedId: string | null;
  layout: GraphLayout;
  onSelect: (node: JourneyNode | null) => void;
  fullPage: boolean;
  legend: boolean;
  emptyLabel: string;
}) {
  const chartRef = useRef<LearningGraphHandle | null>(null);
  const height = fullPage ? "h-full" : "h-[520px]";

  if (graph.nodes.length === 0) {
    return (
      <div className={cn(height, "flex w-full items-center justify-center text-xs text-muted-foreground")}>
        {emptyLabel}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-xl bg-[radial-gradient(ellipse_at_50%_38%,rgba(255,255,255,0.045),rgba(8,9,11,0)_62%)]",
        height,
      )}
    >
      <LearningGraphChart
        ref={chartRef}
        graph={graph}
        onSelect={onSelect}
        selectedId={selectedId}
        layout={layout}
        className="h-full w-full"
      />
      {legend && (
        <div className="pointer-events-none absolute left-2 top-2 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-white/[0.06] bg-background/60 px-2 py-1.5 text-[9px] font-mono text-muted-foreground backdrop-blur">
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: KIND_COLOR.skill }} /> Skill</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: KIND_COLOR.learning_candidate }} /> Candidate</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: KIND_COLOR.correction }} /> Correction</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: KIND_COLOR.promotion }} /> Promotion</span>
          <span className="inline-flex items-center gap-1.5"><span className="inline-block h-1.5 w-1.5 rounded-full bg-slate-400/80" /> Evidence</span>
        </div>
      )}
      <div className="absolute bottom-2 right-2 flex items-center gap-1 rounded-lg border border-white/[0.08] bg-background/70 p-0.5 backdrop-blur">
        <CanvasButton title="Zoom out" onClick={() => chartRef.current?.zoomOut()}>
          <ZoomOut size={13} />
        </CanvasButton>
        <CanvasButton title="Zoom in" onClick={() => chartRef.current?.zoomIn()}>
          <ZoomIn size={13} />
        </CanvasButton>
        <CanvasButton title="Fit to view" onClick={() => chartRef.current?.fit()}>
          <Maximize2 size={12} />
        </CanvasButton>
      </div>
    </div>
  );
}

function CanvasButton({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className="cursor-pointer rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
    >
      {children}
    </button>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 py-0.5 border-b border-border/10 last:border-0">
      <dt className="text-[10px] tracking-normal font-medium text-muted-foreground shrink-0">{label}</dt>
      <dd className="text-[10px] text-foreground text-right break-words min-w-0">{value}</dd>
    </div>
  );
}
