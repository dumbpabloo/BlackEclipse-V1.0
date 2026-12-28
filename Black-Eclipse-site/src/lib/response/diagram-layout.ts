// ── Diagram layout (ELK-backed, text-aware) ──────────────────────────────────
//
// The old hand-rolled layered layout could not reserve space for edge labels
// or route edges, so long labels overlapped nodes and each other. Layout now
// runs on ELK's layered algorithm with node/edge-label boxes measured from the
// exact wrapped lines the SVG renderer draws. A deterministic verifier checks
// every box; if collisions remain it retries with more room and finally moves
// edge labels into a numbered legend (which cannot overlap the graph).

import type { ELK, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import type { DiagramBlock, DiagramEdge, DiagramNode } from './contract';
import {
  DIAGRAM_TEXT,
  measureTextBox,
  type TextBox,
} from './diagram-text';

export interface DiagramRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaidOutNode {
  id: string;
  label: string;
  lines: string[];
  lineWidths: number[];
  labelWidth: number;
  labelHeight: number;
  truncated: boolean;
  tone: DiagramNode['tone'];
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export interface LaidOutEdgeLabel {
  text: string;
  lines: string[];
  lineWidths: number[];
  truncated: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaidOutEdge {
  from: string;
  to: string;
  label?: string;
  labelBox?: LaidOutEdgeLabel;
  badge?: { index: number; x: number; y: number };
  tone: DiagramEdge['tone'];
  dashed?: boolean;
  path: string;
  points: Array<{ x: number; y: number }>;
}

export interface DiagramLegendEntry {
  index: number;
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
  label: string;
}

export interface DiagramLayout {
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  width: number;
  height: number;
  diagnostics: string[];
  mode: 'inline-labels' | 'legend';
  legend: DiagramLegendEntry[];
  direction: 'LR' | 'TB';
}

export interface LayoutDiagramOptions {
  /** Available width in CSS px; the adapter may switch direction to fit it. */
  maxWidth?: number;
}

interface PreparedNode {
  node: DiagramNode;
  box: TextBox;
  width: number;
  height: number;
}

interface PreparedEdge {
  edge: DiagramEdge;
  id: string;
  label?: { text: string; box: TextBox; width: number; height: number };
}

let elkPromise: Promise<ELK> | null = null;

async function getElk(): Promise<ELK> {
  if (!elkPromise) {
    elkPromise = import('elkjs/lib/elk.bundled.js').then((mod) => {
      const Ctor = ((mod as unknown as { default?: new () => ELK }).default
        ?? (mod as unknown as new () => ELK));
      return new Ctor();
    });
  }
  return elkPromise;
}

/** ELK only layouts valid edges; gather diagnostics for the dropped ones. */
function prepareGraph(block: DiagramBlock, compact: boolean): {
  nodes: PreparedNode[];
  edges: PreparedEdge[];
  diagnostics: string[];
} {
  const nodeMaxText = compact
    ? DIAGRAM_TEXT.nodeCompactTextWidth
    : DIAGRAM_TEXT.nodeMaxTextWidth;
  const edgeMaxText = compact
    ? DIAGRAM_TEXT.edgeCompactTextWidth
    : DIAGRAM_TEXT.edgeMaxTextWidth;

  const nodes: PreparedNode[] = block.nodes.map((node) => {
    const box = measureTextBox(node.label || node.id, {
      maxWidth: nodeMaxText,
      fontSize: DIAGRAM_TEXT.nodeFontSize,
      lineHeight: DIAGRAM_TEXT.nodeLineHeight,
      maxLines: DIAGRAM_TEXT.nodeMaxLines,
    });
    return {
      node,
      box,
      width: Math.max(
        DIAGRAM_TEXT.nodeMinWidth,
        Math.min(240, Math.ceil(box.width) + DIAGRAM_TEXT.nodePadX * 2),
      ),
      height: Math.max(
        DIAGRAM_TEXT.nodeMinHeight,
        Math.ceil(box.height) + DIAGRAM_TEXT.nodePadY * 2,
      ),
    };
  });

  const ids = new Set(nodes.map((entry) => entry.node.id));
  const diagnostics: string[] = [];
  const edges: PreparedEdge[] = [];
  block.edges.forEach((edge, index) => {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      diagnostics.push(`Edge ${edge.from} → ${edge.to} references an unknown node and was omitted.`);
      return;
    }
    const text = (edge.label ?? '').trim();
    let label: PreparedEdge['label'];
    if (text) {
      const box = measureTextBox(text, {
        maxWidth: edgeMaxText,
        fontSize: DIAGRAM_TEXT.edgeFontSize,
        lineHeight: DIAGRAM_TEXT.edgeLineHeight,
        maxLines: DIAGRAM_TEXT.edgeMaxLines,
      });
      label = {
        text,
        box,
        width: Math.ceil(box.width) + DIAGRAM_TEXT.edgePadX * 2,
        height: Math.ceil(box.height) + DIAGRAM_TEXT.edgePadY * 2,
      };
    }
    edges.push({ edge, id: `e${index}`, label });
  });

  if (nodes.length === 0) diagnostics.push('Diagram has no nodes.');
  return { nodes, edges, diagnostics };
}

function elkGraph(
  nodes: PreparedNode[],
  edges: PreparedEdge[],
  direction: 'LR' | 'TB',
  options: { spacious: boolean; includeLabels: boolean },
): ElkNode {
  const { spacious, includeLabels } = options;
  return {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction === 'LR' ? 'RIGHT' : 'DOWN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.padding': '[top=18,left=18,bottom=18,right=18]',
      'elk.spacing.nodeNode': spacious ? '52' : '28',
      'elk.layered.spacing.nodeNodeBetweenLayers': spacious ? '88' : '48',
      'elk.spacing.edgeNode': spacious ? '30' : '18',
      'elk.spacing.edgeEdge': spacious ? '26' : '14',
      'elk.spacing.edgeLabel': spacious ? '28' : '12',
      'elk.layered.cycleBreaking.strategy': 'GREEDY',
    },
    children: nodes.map((entry) => ({
      id: entry.node.id,
      width: entry.width,
      height: entry.height,
      layoutOptions: {
        'elk.nodeLabels.placement': '[H_CENTER, V_CENTER, INSIDE]',
      },
    })),
    edges: edges.map((entry) => ({
      id: entry.id,
      sources: [entry.edge.from],
      targets: [entry.edge.to],
      labels: includeLabels && entry.label
        ? [{
            id: `${entry.id}-label`,
            text: entry.label.text,
            width: entry.label.width,
            height: entry.label.height,
            layoutOptions: { 'elk.edgeLabels.placement': 'CENTER' },
          }]
        : undefined,
    })),
  };
}

function pointDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function roundedPath(points: Array<{ x: number; y: number }>, radius = 6): string {
  if (points.length === 0) return '';
  const p0 = points[0]!;
  if (points.length === 1) return `M ${p0.x} ${p0.y}`;
  if (points.length === 2) {
    return `M ${p0.x} ${p0.y} L ${points[1]!.x} ${points[1]!.y}`;
  }

  let d = `M ${p0.x} ${p0.y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    const next = points[i + 1]!;
    const inLen = pointDistance(prev, cur);
    const outLen = pointDistance(cur, next);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    if (r < 0.5) {
      d += ` L ${cur.x} ${cur.y}`;
      continue;
    }
    const inRatio = r / (inLen || 1);
    const outRatio = r / (outLen || 1);
    const start = {
      x: cur.x + (prev.x - cur.x) * inRatio,
      y: cur.y + (prev.y - cur.y) * inRatio,
    };
    const end = {
      x: cur.x + (next.x - cur.x) * outRatio,
      y: cur.y + (next.y - cur.y) * outRatio,
    };
    d += ` L ${start.x} ${start.y} Q ${cur.x} ${cur.y} ${end.x} ${end.y}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function flattenEdgePoints(edge: ElkExtendedEdge): Array<Array<{ x: number; y: number }>> {
  return (edge.sections ?? []).map((section) => [
    section.startPoint,
    ...(section.bendPoints ?? []),
    section.endPoint,
  ]);
}

function pointOnPolyline(points: Array<{ x: number; y: number }>, fraction: number): { x: number; y: number } | null {
  if (points.length === 0) return null;
  if (points.length === 1) return points[0]!;
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const len = pointDistance(points[i - 1]!, points[i]!);
    lengths.push(len);
    total += len;
  }
  if (total <= 0) return points[0]!;
  const target = Math.max(0, Math.min(1, fraction)) * total;
  let travelled = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i]!;
    if (travelled + len >= target) {
      const ratio = len > 0 ? (target - travelled) / len : 0;
      const a = points[i]!;
      const b = points[i + 1]!;
      return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
    }
    travelled += len;
  }
  return points[points.length - 1]!;
}

function parseElkResult(
  prepared: ReturnType<typeof prepareGraph>,
  root: ElkNode,
  direction: 'LR' | 'TB',
  mode: DiagramLayout['mode'],
): DiagramLayout {
  const children = root.children ?? [];
  const childById = new Map(children.map((child) => [child.id, child]));
  const nodes: LaidOutNode[] = prepared.nodes.map((entry) => {
    const child = childById.get(entry.node.id);
    return {
      id: entry.node.id,
      label: entry.node.label,
      lines: entry.box.lines,
      lineWidths: entry.box.lineWidths,
      labelWidth: entry.box.width,
      labelHeight: entry.box.height,
      truncated: entry.box.truncated,
      tone: entry.node.tone,
      x: child?.x ?? 0,
      y: child?.y ?? 0,
      width: child?.width ?? entry.width,
      height: child?.height ?? entry.height,
      layer: 0,
    };
  });

  const resultEdges = ((root as ElkNode & { edges?: ElkExtendedEdge[] }).edges ?? []);
  const resultEdgeById = new Map(resultEdges.map((edge) => [edge.id, edge]));
  const diagnostics = [...prepared.diagnostics];

  let nextBadge = 1;
  const legend: DiagramLegendEntry[] = [];
  const labelIndexByEdge = new Map<string, number>();

  const edges: LaidOutEdge[] = prepared.edges.map((entry) => {
    const result = resultEdgeById.get(entry.id);
    const pointGroups = result ? flattenEdgePoints(result) : [];
    const path = pointGroups.map((points) => roundedPath(points)).filter(Boolean).join(' ');
    const points = pointGroups[0] ?? [];
    const laid: LaidOutEdge = {
      from: entry.edge.from,
      to: entry.edge.to,
      label: entry.label?.text,
      tone: entry.edge.tone,
      dashed: entry.edge.dashed,
      path,
      points,
    };
    if (entry.label) {
      if (mode === 'legend') {
        const index = nextBadge;
        nextBadge += 1;
        labelIndexByEdge.set(entry.id, index);
        const fromLabel = nodes.find((node) => node.id === entry.edge.from)?.label ?? entry.edge.from;
        const toLabel = nodes.find((node) => node.id === entry.edge.to)?.label ?? entry.edge.to;
        legend.push({ index, from: entry.edge.from, to: entry.edge.to, fromLabel, toLabel, label: entry.label.text });
      } else {
        const elkLabel = result?.labels?.[0];
        const fallback = pointOnPolyline(points, 0.5) ?? { x: 0, y: 0 };
        const x = elkLabel?.x ?? Math.max(0, fallback.x - entry.label.width / 2);
        const y = elkLabel?.y ?? Math.max(0, fallback.y - entry.label.height / 2);
        laid.labelBox = {
          text: entry.label.text,
          lines: entry.label.box.lines,
          lineWidths: entry.label.box.lineWidths,
          truncated: entry.label.box.truncated,
          x,
          y,
          width: entry.label.width,
          height: entry.label.height,
        };
      }
    }
    return laid;
  });

  // Legend badges are small numbered markers; place each along its route only
  // where it collides with neither a node nor another badge.
  if (mode === 'legend') {
    const nodeRects = nodes.map((node) => ({ x: node.x, y: node.y, width: node.width, height: node.height }));
    const placed: DiagramRect[] = [];
    prepared.edges.forEach((entry, i) => {
      const edge = edges[i]!;
      const index = labelIndexByEdge.get(entry.id);
      if (!index) return;
      const fractions = [0.5, 0.38, 0.62, 0.26, 0.74, 0.14, 0.86, 0.06, 0.94];
      for (const fraction of fractions) {
        const point = pointOnPolyline(edge.points, fraction);
        if (!point) continue;
        const box: DiagramRect = {
          x: Math.max(2, Math.min((root.width ?? 0) - 22, point.x - 10)),
          y: Math.max(2, Math.min((root.height ?? 0) - 22, point.y - 10)),
          width: 20,
          height: 20,
        };
        const hitsNode = nodeRects.some((rect) => rectsOverlap(box, rect, 3));
        const hitsBadge = placed.some((rect) => rectsOverlap(box, rect, 3));
        if (!hitsNode && !hitsBadge) {
          placed.push(box);
          edge.badge = { index, x: box.x + 10, y: box.y + 10 };
          break;
        }
      }
    });
  }

  const width = Math.max(
    root.width ?? 0,
    ...nodes.map((node) => node.x + node.width),
    ...edges.map((edge) => (edge.labelBox ? edge.labelBox.x + edge.labelBox.width : 0)),
  );
  const height = Math.max(
    root.height ?? 0,
    ...nodes.map((node) => node.y + node.height),
    ...edges.map((edge) => (edge.labelBox ? edge.labelBox.y + edge.labelBox.height : 0)),
  );

  return { nodes, edges, width, height, diagnostics, mode, legend, direction };
}

export function rectsOverlap(a: DiagramRect, b: DiagramRect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/** Deterministic geometric verifier — zero overlaps is a hard invariant. */
export function validateDiagramLayout(layout: DiagramLayout): string[] {
  const issues: string[] = [];
  const nodes = layout.nodes;

  for (let i = 0; i < nodes.length; i += 1) {
    const a = nodes[i]!;
    if (a.labelWidth > a.width - DIAGRAM_TEXT.nodePadX * 2 + 1.5) {
      issues.push(`Node "${a.label}" text is wider than its box.`);
    }
    if (a.labelHeight > a.height - DIAGRAM_TEXT.nodePadY * 2 + 1.5) {
      issues.push(`Node "${a.label}" text is taller than its box.`);
    }
    for (let j = i + 1; j < nodes.length; j += 1) {
      if (rectsOverlap(a, nodes[j]!, 0)) {
        issues.push(`Nodes "${a.label}" and "${nodes[j]!.label}" overlap.`);
      }
    }
    if (a.x < -1 || a.y < -1 || a.x + a.width > layout.width + 1 || a.y + a.height > layout.height + 1) {
      issues.push(`Node "${a.label}" lies outside the diagram bounds.`);
    }
  }

  const labels = layout.edges
    .map((edge) => edge.labelBox)
    .filter((box): box is LaidOutEdgeLabel => Boolean(box));
  labels.forEach((label, i) => {
    if (
      label.x < -1 || label.y < -1 ||
      label.x + label.width > layout.width + 1 ||
      label.y + label.height > layout.height + 1
    ) {
      issues.push(`Edge label "${label.text}" lies outside the diagram bounds.`);
    }
    for (const node of nodes) {
      if (rectsOverlap(label, node, 0)) {
        issues.push(`Edge label "${label.text}" overlaps node "${node.label}".`);
      }
    }
    for (let j = i + 1; j < labels.length; j += 1) {
      if (rectsOverlap(label, labels[j]!, 0)) {
        issues.push(`Edge labels "${label.text}" and "${labels[j]!.text}" overlap.`);
      }
    }
  });

  if (layout.mode === 'legend') {
    const badges = layout.edges
      .map((edge) => edge.badge)
      .filter((badge): badge is NonNullable<typeof badge> => Boolean(badge))
      .map((badge) => ({ x: badge.x - 10, y: badge.y - 10, width: 20, height: 20 }));
    badges.forEach((badge, i) => {
      for (const node of nodes) {
        if (rectsOverlap(badge, node, 0)) issues.push('A legend badge overlaps a node.');
      }
      for (let j = i + 1; j < badges.length; j += 1) {
        if (rectsOverlap(badge, badges[j]!, 0)) issues.push('Two legend badges overlap.');
      }
    });
  }

  return issues;
}

async function layoutAttempt(
  prepared: ReturnType<typeof prepareGraph>,
  direction: 'LR' | 'TB',
): Promise<DiagramLayout> {
  const elk = await getElk();
  const run = async (spacious: boolean, includeLabels: boolean, mode: DiagramLayout['mode']) => {
    const result = await elk.layout(elkGraph(prepared.nodes, prepared.edges, direction, { spacious, includeLabels }));
    return parseElkResult(prepared, result as ElkNode, direction, mode);
  };

  let layout = await run(false, true, 'inline-labels');
  if (validateDiagramLayout(layout).length === 0) return layout;

  layout = await run(true, true, 'inline-labels');
  if (validateDiagramLayout(layout).length === 0) return layout;

  // Last resort: remove edge labels from the graph; numbered badges + an HTML
  // legend below the SVG cannot overlap any node or each other.
  layout = await run(true, false, 'legend');
  layout.diagnostics.push('Edge labels were moved to a legend to avoid overlap.');
  return layout;
}

const layoutCache = new Map<string, Promise<DiagramLayout>>();

function cacheKey(block: DiagramBlock, maxWidth: number): string {
  return JSON.stringify({
    d: block.direction,
    w: Math.round(maxWidth / 32),
    n: block.nodes.map((node) => [node.id, node.label, node.tone]),
    e: block.edges.map((edge) => [edge.from, edge.to, edge.label ?? '', edge.tone, edge.dashed ?? false]),
  });
}

export function layoutDiagram(
  block: DiagramBlock,
  options: LayoutDiagramOptions = {},
): Promise<DiagramLayout> {
  const maxWidth = Math.max(280, options.maxWidth ?? 720);
  const key = cacheKey(block, maxWidth);
  const cached = layoutCache.get(key);
  if (cached) return cached;

  const promise = (async () => {
    const compact = block.nodes.length >= 4;
    const prepared = prepareGraph(block, compact);
    if (prepared.nodes.length === 0) {
      return {
        nodes: [], edges: [], width: 0, height: 0, diagnostics: prepared.diagnostics,
        mode: 'inline-labels' as const, legend: [], direction: block.direction,
      };
    }

    const preferred = await layoutAttempt(prepared, block.direction);
    let chosen = preferred;
    const fitLimit = maxWidth * 1.08;
    if (preferred.width > fitLimit && block.nodes.length >= 3) {
      const alternateDirection: 'LR' | 'TB' = block.direction === 'LR' ? 'TB' : 'LR';
      const alternate = await layoutAttempt(prepared, alternateDirection);
      const alternateFits = alternate.width <= fitLimit;
      if (alternateFits || alternate.width < preferred.width * 0.85) {
        chosen = alternate;
        chosen.diagnostics.push(
          `Layout switched to ${alternateDirection} to fit the available width.`,
        );
      }
    }
    return chosen;
  })();

  layoutCache.set(key, promise);
  if (layoutCache.size > 40) {
    const oldest = layoutCache.keys().next().value;
    if (oldest) layoutCache.delete(oldest);
  }
  promise.catch(() => {
    if (layoutCache.get(key) === promise) layoutCache.delete(key);
  });
  return promise;
}
