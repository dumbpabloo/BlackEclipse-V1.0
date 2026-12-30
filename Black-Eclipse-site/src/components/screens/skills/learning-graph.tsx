"use client";

// ── Learning Journey — provenance graph ─────────────────────────────────────
// Renders the derived learning journey (nodes + edges from `learning_graph.py`)
// with ECharts `graph` in either a force layout (cluster exploration) or a
// deterministic flow layout (left-to-right lineage columns). It is a READ-ONLY
// projection of canonical records: no writes, no second store.
//
// Visual style: an Obsidian-style graph — every node is a glowing disc sized
// by importance (skills are the largest lime hubs, pending candidates amber),
// edges are quiet curved hairlines with no arrowheads, and labels sit on dark
// halos so they stay legible over the canvas.
//
// Modelled on the proven `investor-eye/graph-panel.tsx` (same ECharts instance
// contract, ResizeObserver, full-page expand), so there is one graph idiom in
// the app rather than several.

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import * as echarts from '@/lib/chart/echarts';
import { Maximize2 } from "@/lib/icons";
import type { JourneyEdge, JourneyNode, LearningJourney } from "@/lib/harness/skills-types";
import { computeFlowLayout } from "@/lib/skills/graph-filter";

export type GraphLayout = "force" | "flow";

// Node kind → colour. Mirrors the badge palette used in the list view; skills
// use the primary lime accent so hubs stand out immediately.
export const KIND_COLOR: Record<string, string> = {
  memory: "#a78bfa",
  skill: "#b4ff42",
  skill_version: "#38bdf8",
  learning_candidate: "#fbbf24",
  correction: "#fb7185",
  mistake: "#fb923c",
  promotion: "#34d399",
  execution: "#22d3ee",
  session: "#94a3b8",
  evaluation: "#60a5fa",
  evolution_candidate: "#f472b6",
  evolution_attempt: "#c084fc",
};

// Relation → colour (fixed vocabulary from the backend).
export const RELATION_COLOR: Record<string, string> = {
  created_from: "#60a5fa",
  corrected_by: "#fb7185",
  superseded_by: "#a78bfa",
  used_in: "#22d3ee",
  derived_from: "#34d399",
  promoted_from: "#fbbf24",
  evaluated_by: "#38bdf8",
  related_to: "#94a3b8",
  attempted_on: "#f472b6",
};

export function kindColor(kind: string): string {
  return KIND_COLOR[kind] ?? "#94a3b8";
}

function relationColor(relation: string): string {
  return RELATION_COLOR[relation] ?? "#94a3b8";
}

function degrees(graph: LearningJourney): Map<string, number> {
  const degree = new Map<string, number>();
  for (const edge of graph.edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
  }
  return degree;
}

const PENDING_CANDIDATE_STATUSES = new Set(["new", "detected", "pending", "needs_review"]);

/** Obsidian-style graph: every node is a glowing disc sized by importance. */
function nodeSize(kind: string, degree: number): number {
  const d = Math.sqrt(Math.max(0, degree));
  if (kind === "skill") return Math.min(34, 15 + d * 5);
  if (kind === "learning_candidate") return Math.min(22, 10 + d * 4);
  if (kind === "correction" || kind === "mistake") return Math.min(15, 6 + d * 2.5);
  if (kind === "promotion" || kind === "evaluation") return Math.min(13, 6 + d * 2);
  // Raw evidence: memory, session, execution, skill_version.
  return Math.min(10, 4.5 + d * 1.6);
}

function isDimKind(kind: string): boolean {
  return kind === "memory" || kind === "session" || kind === "execution" || kind === "skill_version";
}

export interface LearningGraphHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
}

/**
 * The chart itself at whatever size its container is. Owns its own ECharts
 * instance so the inline and full-page views are the same code at two sizes.
 */
export const LearningGraphChart = forwardRef<LearningGraphHandle, {
  graph: LearningJourney;
  onSelect?: (node: JourneyNode | null) => void;
  highlightKind?: string;
  selectedId?: string | null;
  layout?: GraphLayout;
  className?: string;
}>(function LearningGraphChart({
  graph,
  onSelect,
  highlightKind,
  selectedId,
  layout = "force",
  className,
}, ref) {
  const ref_ = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  // Tracks the accumulated roam zoom so "Fit" and label visibility can react.
  const zoomRef = useRef(1);
  const labelsVisibleRef = useRef(true);
  const skipRoamEventRef = useRef(false);

  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;

  const applyLabelVisibility = (chart: echarts.ECharts, visible: boolean) => {
    if (labelsVisibleRef.current === visible) return;
    labelsVisibleRef.current = visible;
    // Merge only the label switches; this does not rebuild data or reset roam.
    chart.setOption({
      series: [{
        label: { show: visible },
        emphasis: { label: { show: visible } },
      }],
    });
  };

  useImperativeHandle(ref, () => {
    const roam = (chart: echarts.ECharts, zoom: number) => {
      skipRoamEventRef.current = true;
      chart.dispatchAction({
        type: "graphRoam",
        seriesIndex: 0,
        zoom,
        originX: chart.getWidth() / 2,
        originY: chart.getHeight() / 2,
      });
      skipRoamEventRef.current = false;
    };
    return {
      zoomIn: () => {
        const chart = chartRef.current;
        if (!chart) return;
        roam(chart, 1.25);
        zoomRef.current *= 1.25;
        applyLabelVisibility(chart, zoomRef.current >= 0.72);
      },
      zoomOut: () => {
        const chart = chartRef.current;
        if (!chart) return;
        roam(chart, 0.8);
        zoomRef.current *= 0.8;
        applyLabelVisibility(chart, zoomRef.current >= 0.72);
      },
      fit: () => {
        const chart = chartRef.current;
        if (!chart) return;
        if (zoomRef.current !== 1) {
          roam(chart, 1 / zoomRef.current);
          zoomRef.current = 1;
        }
        applyLabelVisibility(chart, true);
        // Re-apply the option once so the viewport and layout fully reset.
        chart.resize();
      },
    };
  }, []);

  const degree = useMemo(() => degrees(graph), [graph]);
  const flowPoints = useMemo(
    () => (layout === "flow" ? computeFlowLayout(graph) : null),
    [graph, layout],
  );

  useEffect(() => {
    if (!ref_.current || graph.nodes.length === 0) return;
    const chart = chartRef.current ?? echarts.init(ref_.current, undefined, { renderer: "canvas" });
    chartRef.current = chart;
    zoomRef.current = 1;
    labelsVisibleRef.current = true;

    // Use the app's brand font stack on the canvas (ECharts otherwise falls
    // back to a generic sans-serif that does not match the rest of the UI).
    const computed = getComputedStyle(ref_.current);
    const brandFont =
      computed.getPropertyValue("--font-sans").trim() ||
      computed.fontFamily ||
      "system-ui, sans-serif";

    const dense = graph.nodes.length > 80;
    const data = graph.nodes.map((n) => {
      const deg = degree.get(n.id) ?? 0;
      const pendingCandidate =
        n.kind === "learning_candidate" && PENDING_CANDIDATE_STATUSES.has(n.status);
      const isSkill = n.kind === "skill";
      const kindDimmed = Boolean(highlightKind && n.kind !== highlightKind);
      const color = isSkill ? "#b4ff42" : kindColor(n.kind);
      const point = flowPoints?.get(n.id);
      // Flat, glow-free discs. Labels have no stroke; they stay visible unless
      // the graph is dense and the node is raw evidence.
      const showLabel = isSkill || pendingCandidate || (!dense && !isDimKind(n.kind));
      return {
        id: n.id,
        name: n.label && n.label.length > 26 ? `${n.label.slice(0, 26)}…` : (n.label || n.id),
        x: point?.x,
        y: point?.y,
        symbol: "circle",
        symbolSize: nodeSize(n.kind, deg),
        label: {
          // Inherit the series-level `show` (toggled by zoom) unless this
          // node's label is permanently hidden because evidence is dense.
          ...(showLabel ? {} : { show: false }),
          position: "right" as const,
          distance: 7,
          color: isSkill ? "#f1f8e6" : "#c7cbd1",
          fontFamily: brandFont,
          fontSize: isSkill ? 12 : 10,
          fontWeight: isSkill ? ("bold" as const) : ("normal" as const),
          opacity: kindDimmed ? 0.22 : 1,
        },
        itemStyle: {
          color,
          opacity: kindDimmed ? (isSkill ? 0.28 : 0.12) : 1,
          borderColor: "transparent",
          borderWidth: 0,
          shadowBlur: 0,
        },
        _node: n,
      };
    });

    const links = graph.edges.map((e) => ({
      source: e.source,
      target: e.target,
      lineStyle: {
        color: relationColor(e.relation),
        width: 1,
        opacity: highlightKind ? 0.1 : 0.24,
        curveness: layout === "force" ? 0.18 : 0,
      },
      _edge: e,
    }));

    const option: echarts.EChartsOption = {
      backgroundColor: "transparent",
      tooltip: {
        backgroundColor: "rgba(18,18,20,0.5)",
        borderColor: "rgba(255,255,255,0.12)",
        borderWidth: 1,
        padding: [10, 12],
        textStyle: { color: "#e5e7eb", fontSize: 11, fontFamily: brandFont },
        appendTo: "body",
        extraCssText:
          "backdrop-filter: blur(18px) saturate(1.35); border-radius: 14px; " +
          "box-shadow: 0 8px 30px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.06);",
        formatter: (params: unknown) => {
          const p = params as { dataType?: string; data?: { _node?: JourneyNode; _edge?: JourneyEdge } };
          if (p.dataType === "edge" && p.data?._edge) {
            return `<span style="color:#9ca3af">${p.data._edge.relation}</span>`;
          }
          const n = p.data?._node;
          if (!n) return "";
          return `<b>${escapeHtml(n.label || n.id)}</b><br/><span style="color:#9ca3af">${n.kind} · ${n.status}</span>`;
        },
      },
      series: [
        {
          type: "graph",
          layout: layout === "flow" ? "none" : "force",
          roam: true,
          draggable: true,
          // Bounded force settings so a large graph stays responsive.
          ...(layout === "force"
            ? {
                force: {
                  repulsion: 240,
                  edgeLength: [70, 170],
                  gravity: 0.1,
                  friction: 0.24,
                  layoutAnimation: true,
                },
              }
            : {}),
          // Obsidian graphs have no arrowheads — the Flow layout carries order.
          edgeSymbol: ["none", "none"] as [string, string],
          label: {
            show: labelsVisibleRef.current,
            position: "right",
            color: "#c7cbd1",
            fontFamily: brandFont,
            fontSize: 10,
            formatter: "{b}",
          },
          // Keep labels visible at normal zoom; they are hidden explicitly
          // once the user zooms far enough out.
          labelLayout: { hideOverlap: false },
          emphasis: {
            focus: "adjacency",
            label: { show: labelsVisibleRef.current, color: "#ffffff", fontFamily: brandFont, fontSize: 11 },
            lineStyle: { width: 1.5, opacity: 0.55 },
          },
          blur: { itemStyle: { opacity: 0.2 }, lineStyle: { opacity: 0.05 } },
          lineStyle: { opacity: 0.24, curveness: layout === "force" ? 0.18 : 0 },
          data: data as never,
          links: links as never,
        },
      ],
    };
    chart.setOption(option, { notMerge: true });

    chart.off("click");
    chart.on("click", (params: unknown) => {
      const p = params as { dataType?: string; data?: { _node?: JourneyNode } };
      if (p.dataType === "edge") return;
      selectRef.current?.(p.data?._node ?? null);
    });

    // Hide labels once zoomed out past the readability threshold (and bring
    // them back when zooming in), matching Obsidian's graph behaviour.
    chart.off("graphroam");
    chart.on("graphroam", (params: unknown) => {
      if (skipRoamEventRef.current) return;
      const p = params as { zoom?: number };
      if (typeof p.zoom === "number" && Number.isFinite(p.zoom) && p.zoom > 0) {
        zoomRef.current *= p.zoom;
      }
      applyLabelVisibility(chart, zoomRef.current >= 0.72);
    });

    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(ref_.current);
    return () => ro.disconnect();
  }, [graph, degree, highlightKind, layout, flowPoints]);

  // Selection is applied through ECharts' highlight/downplay actions instead of
  // rebuilding the option. Rebuilding reset the force layout, zoom and pan on
  // every click/drag, which made the graph feel broken.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.dispatchAction({ type: "downplay", seriesIndex: 0 });
    if (!selectedId) return;
    const dataIndex = graph.nodes.findIndex((n) => n.id === selectedId);
    if (dataIndex >= 0) {
      chart.dispatchAction({ type: "highlight", seriesIndex: 0, dataIndex });
    }
  }, [selectedId, graph]);

  // Dispose on unmount (the component is mounted/unmounted when the graph
  // switches between inline and full-page mode).
  useEffect(() => () => { chartRef.current?.dispose(); chartRef.current = null; }, []);

  return <div ref={ref_} className={className} />;
});

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string)
  );
}

/** Full-page toggle button for the panel header. */
export function FullPageButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="glass-button flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
      title="Open the graph full page (Esc to exit)"
    >
      <Maximize2 size={11} /> Full page
    </button>
  );
}
