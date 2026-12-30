// Pure client-side filters for the Learning Journey provenance graph.
// Nodes/edges come from `GET /api/learning/journey`; filtering is read-only and
// never invents nodes. Edges survive only when both endpoints survive.

import type { JourneyEdge, JourneyNode, LearningJourney } from '@/lib/harness/skills-types';

export type GraphDateRange = 'all' | 'today' | '7d' | '30d';

export interface LearningGraphFilter {
  query: string;
  range: GraphDateRange;
  /** Selected node kinds; `null` means every kind. `[]` means none. */
  kinds: string[] | null;
  status: string;
  /**
   * Optional status allow-list used by the `Pending Review` preset. `null`
   * means no restriction (the single `status` dropdown still applies).
   */
  statuses: string[] | null;
  scope: string;
  relation: string;
  connectedOnly: boolean;
}

export const DEFAULT_GRAPH_FILTER: LearningGraphFilter = {
  query: '',
  range: 'all',
  kinds: null,
  status: 'all',
  statuses: null,
  scope: 'all',
  relation: 'all',
  connectedOnly: false,
};

// ── Named graph lenses (presets) ────────────────────────────────────────────
// A lens is a pure filter value, never a second data source: it only narrows
// the nodes the backend already returned.

export type GraphPresetId = 'learned' | 'pending' | 'full';

export const LEARNED_SKILLS_KINDS = ['skill', 'learning_candidate', 'correction', 'promotion'] as const;
export const PENDING_REVIEW_KINDS = ['learning_candidate', 'skill', 'mistake', 'correction'] as const;
export const PENDING_REVIEW_STATUSES = [
  'new',
  'detected',
  'draft',
  'pending',
  'review',
  'needs_review',
] as const;

export const GRAPH_PRESETS: ReadonlyArray<{
  id: GraphPresetId;
  label: string;
  hint: string;
  kinds: string[] | null;
}> = [
  {
    id: 'learned',
    label: 'Learned Skills',
    hint: 'Skills, candidates, corrections and promotions — what Eclipse learned.',
    kinds: [...LEARNED_SKILLS_KINDS],
  },
  {
    id: 'pending',
    label: 'Pending Review',
    hint: 'Drafts and candidates still awaiting a human decision.',
    kinds: [...PENDING_REVIEW_KINDS],
  },
  {
    id: 'full',
    label: 'Full Provenance',
    hint: 'Every node kind including memories, sessions, runs and versions.',
    kinds: null,
  },
];

/** Build the filter for a named lens, keeping the user's other refinements. */
export function graphPresetFilter(
  preset: GraphPresetId,
  base: LearningGraphFilter = DEFAULT_GRAPH_FILTER,
): LearningGraphFilter {
  const def = GRAPH_PRESETS.find((item) => item.id === preset) ?? GRAPH_PRESETS[0];
  return {
    ...base,
    kinds: def.kinds ? [...def.kinds] : null,
    statuses: preset === 'pending' ? [...PENDING_REVIEW_STATUSES] : null,
    status: 'all',
  };
}

/** Which named lens (if any) the current filter matches. */
export function matchGraphPreset(filter: LearningGraphFilter): GraphPresetId | null {
  for (const preset of GRAPH_PRESETS) {
    const kindsMatch =
      preset.kinds === null
        ? filter.kinds === null
        : filter.kinds !== null &&
          filter.kinds.length === preset.kinds.length &&
          preset.kinds.every((kind) => filter.kinds!.includes(kind));
    if (!kindsMatch) continue;
    const wantsPending = preset.id === 'pending';
    const hasPending =
      filter.statuses !== null &&
      filter.statuses.length === PENDING_REVIEW_STATUSES.length &&
      PENDING_REVIEW_STATUSES.every((status) => filter.statuses!.includes(status));
    if (wantsPending === hasPending) return preset.id;
  }
  return null;
}

// ── Flow (lineage) layout ───────────────────────────────────────────────────
// Deterministic left-to-right columns: raw evidence → correction → candidate →
// skill → version/evaluation. Returns a coordinate per node id; the chart
// renders a fixed-layout series when a coordinate exists.

const FLOW_COLUMN: Record<string, number> = {
  session: 0,
  execution: 0,
  memory: 0,
  evolution_candidate: 0,
  evolution_attempt: 0,
  mistake: 1,
  correction: 1,
  learning_candidate: 2,
  promotion: 3,
  skill: 3,
  skill_version: 4,
  evaluation: 4,
};

export const FLOW_COLUMN_LABELS = [
  'Evidence',
  'Correction',
  'Candidate',
  'Skill',
  'Version / Eval',
] as const;

export function flowColumnForKind(kind: string): number {
  return FLOW_COLUMN[kind] ?? 2;
}

export interface FlowPoint {
  x: number;
  y: number;
}

export function computeFlowLayout(
  graph: Pick<LearningJourney, 'nodes'>,
  opts: { columnGap?: number; rowGap?: number } = {},
): Map<string, FlowPoint> {
  const columnGap = opts.columnGap ?? 240;
  const rowGap = opts.rowGap ?? 74;
  const columns = new Map<number, JourneyNode[]>();
  for (const node of graph.nodes) {
    const col = flowColumnForKind(node.kind);
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }
  const points = new Map<string, FlowPoint>();
  for (const [col, list] of columns) {
    // Stable order so a refresh does not reshuffle rows inside a column.
    list.sort(
      (a, b) =>
        (a.createdAt ?? '').localeCompare(b.createdAt ?? '') ||
        a.label.localeCompare(b.label) ||
        a.id.localeCompare(b.id),
    );
    const top = -((list.length - 1) * rowGap) / 2;
    list.forEach((node, index) => {
      points.set(node.id, { x: col * columnGap, y: top + index * rowGap });
    });
  }
  return points;
}

export const GRAPH_DATE_RANGES: ReadonlyArray<{ id: GraphDateRange; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: 'all', label: 'All time' },
];

export const KIND_LABEL: Record<string, string> = {
  skill: 'Skills',
  skill_version: 'Skill versions',
  memory: 'Memories',
  mistake: 'Mistakes',
  correction: 'Corrections',
  promotion: 'Promotions',
  execution: 'Executions',
  session: 'Sessions',
  learning_candidate: 'Candidates',
  evaluation: 'Evaluations',
};

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Start of the filter window in local time, or -Infinity for "all". */
export function rangeCutoff(range: GraphDateRange, now: Date): number {
  if (range === 'all') return -Infinity;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range === 'today') return start.getTime();
  const days = range === '7d' ? 6 : 29;
  return start.getTime() - days * 86_400_000;
}

export function isGraphFilterActive(filter: LearningGraphFilter): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.range !== 'all' ||
    filter.kinds !== null ||
    filter.statuses !== null ||
    filter.status !== 'all' ||
    filter.scope !== 'all' ||
    filter.relation !== 'all' ||
    filter.connectedOnly
  );
}

function matchesQuery(node: JourneyNode, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const hay = [node.id, node.label, node.kind, node.status, node.scope ?? '']
    .join(' ')
    .toLowerCase();
  return terms.every((term) => hay.includes(term));
}

export function filterLearningGraph(
  graph: LearningJourney,
  filter: LearningGraphFilter,
  now: Date = new Date(),
): LearningJourney {
  const cutoff = rangeCutoff(filter.range, now);
  const terms = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const kindSet = filter.kinds === null ? null : new Set(filter.kinds);
  const statusSet = filter.statuses === null ? null : new Set(filter.statuses);

  const visibleById = new Map<string, JourneyNode>();
  for (const node of graph.nodes) {
    if (kindSet && !kindSet.has(node.kind)) continue;
    if (statusSet && !statusSet.has(node.status)) continue;
    if (filter.status !== 'all' && node.status !== filter.status) continue;
    if (filter.scope !== 'all' && (node.scope ?? '') !== filter.scope) continue;
    if (!matchesQuery(node, terms)) continue;
    if (cutoff !== -Infinity) {
      const created = node.createdAt ? Date.parse(node.createdAt) : Number.NaN;
      if (!Number.isFinite(created) || created < cutoff) continue;
    }
    visibleById.set(node.id, node);
  }

  const edges: JourneyEdge[] = graph.edges.filter(
    (edge) =>
      (filter.relation === 'all' || edge.relation === filter.relation) &&
      visibleById.has(edge.source) &&
      visibleById.has(edge.target),
  );

  if (filter.connectedOnly) {
    const connected = new Set<string>();
    for (const edge of edges) {
      connected.add(edge.source);
      connected.add(edge.target);
    }
    for (const id of Array.from(visibleById.keys())) {
      if (!connected.has(id)) visibleById.delete(id);
    }
  }

  const nodes = Array.from(visibleById.values());
  const keptIds = new Set(nodes.map((node) => node.id));
  const finalEdges = edges.filter((edge) => keptIds.has(edge.source) && keptIds.has(edge.target));

  const byKind: Record<string, number> = {};
  for (const node of nodes) byKind[node.kind] = (byKind[node.kind] ?? 0) + 1;
  const byRelation: Record<string, number> = {};
  for (const edge of finalEdges) byRelation[edge.relation] = (byRelation[edge.relation] ?? 0) + 1;

  return {
    ...graph,
    nodes,
    edges: finalEdges,
    stats: {
      ...graph.stats,
      nodeCount: nodes.length,
      edgeCount: finalEdges.length,
      byKind,
      byRelation,
    },
  };
}
