import { describe, expect, it } from 'vitest';
import type { LearningJourney } from '@/lib/harness/skills-types';
import {
  DEFAULT_GRAPH_FILTER,
  computeFlowLayout,
  filterLearningGraph,
  graphPresetFilter,
  isGraphFilterActive,
  matchGraphPreset,
  rangeCutoff,
} from './graph-filter';

const NOW = new Date('2026-12-29T15:00:00');

function node(
  id: string,
  kind: LearningJourney['nodes'][number]['kind'],
  createdAt: string | null,
  extra: Partial<LearningJourney['nodes'][number]> = {},
) {
  return { id, kind, label: id, status: 'active', createdAt, ...extra };
}

const graph: LearningJourney = {
  nodes: [
    node('skill_today', 'skill', '2026-12-29T09:00:00', { label: 'risk_sizing' }),
    node('skill_old', 'skill', '2026-12-27T09:00:00', { label: 'earnings_check' }),
    node('memory_today', 'memory', '2026-12-29T10:00:00', { scope: 'profile:main' }),
    node('mistake_old', 'mistake', '2026-12-10T10:00:00', { status: 'resolved' }),
    node('undated', 'skill', null),
  ],
  edges: [
    { source: 'skill_today', target: 'memory_today', relation: 'created_from' },
    { source: 'skill_old', target: 'memory_today', relation: 'derived_from' },
    { source: 'mistake_old', target: 'undated', relation: 'corrected_by' },
  ],
  clusters: [],
  stats: {
    nodeCount: 5,
    edgeCount: 3,
    byKind: { skill: 3, memory: 1, mistake: 1 },
    byRelation: { created_from: 1, derived_from: 1, corrected_by: 1 },
    truncated: false,
  },
};

describe('filterLearningGraph', () => {
  it('today keeps only nodes created today and edges with both endpoints visible', () => {
    const out = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, range: 'today' }, NOW);
    expect(out.nodes.map((n) => n.id).sort()).toEqual(['memory_today', 'skill_today']);
    expect(out.edges).toHaveLength(1);
    expect(out.edges[0].relation).toBe('created_from');
    expect(out.stats.nodeCount).toBe(2);
    expect(out.stats.byKind).toEqual({ skill: 1, memory: 1 });
  });

  it('7 days includes the last seven local calendar days and drops undated nodes', () => {
    const out = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, range: '7d' }, NOW);
    expect(out.nodes.map((n) => n.id)).toContain('skill_old');
    expect(out.nodes.map((n) => n.id)).not.toContain('undated');
    expect(out.nodes.map((n) => n.id)).not.toContain('mistake_old');

    const month = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, range: '30d' }, NOW);
    expect(month.nodes.map((n) => n.id)).toContain('mistake_old');
  });

  it('filters by kind selection, empty selection yields no nodes', () => {
    const onlyMemory = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, kinds: ['memory'] }, NOW);
    expect(onlyMemory.nodes.map((n) => n.id)).toEqual(['memory_today']);
    expect(onlyMemory.edges).toHaveLength(0);

    const none = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, kinds: [] }, NOW);
    expect(none.nodes).toHaveLength(0);
  });

  it('filters by query, status, scope and relation', () => {
    expect(
      filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, query: 'risk' }, NOW).nodes.map((n) => n.id),
    ).toEqual(['skill_today']);
    expect(
      filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, status: 'resolved' }, NOW).nodes.map((n) => n.id),
    ).toEqual(['mistake_old']);
    expect(
      filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, scope: 'profile:main' }, NOW).nodes.map((n) => n.id),
    ).toEqual(['memory_today']);
    const derived = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, relation: 'derived_from' }, NOW);
    expect(derived.edges).toHaveLength(1);
    expect(derived.edges[0].source).toBe('skill_old');
  });

  it('connectedOnly drops isolated nodes after other filters', () => {
    const out = filterLearningGraph(graph, { ...DEFAULT_GRAPH_FILTER, connectedOnly: true }, NOW);
    expect(out.nodes.map((n) => n.id).sort()).toEqual([
      'memory_today',
      'mistake_old',
      'skill_old',
      'skill_today',
      'undated',
    ]);
    const derivedOnly = filterLearningGraph(
      graph,
      { ...DEFAULT_GRAPH_FILTER, relation: 'derived_from', connectedOnly: true },
      NOW,
    );
    expect(derivedOnly.nodes.map((n) => n.id).sort()).toEqual(['memory_today', 'skill_old']);
  });

  it('rangeCutoff uses local-day boundaries', () => {
    const day = 86_400_000;
    expect(rangeCutoff('all', NOW)).toBe(-Infinity);
    expect(rangeCutoff('today', NOW)).toBe(new Date('2026-12-29T00:00:00').getTime());
    expect(rangeCutoff('7d', NOW)).toBe(new Date('2026-12-23T00:00:00').getTime());
    expect(rangeCutoff('30d', NOW)).toBe(new Date('2026-11-30T00:00:00').getTime());
    expect(rangeCutoff('7d', NOW)).toBeLessThanOrEqual(NOW.getTime() - 6 * day + day);
  });

  it('detects active filters', () => {
    expect(isGraphFilterActive(DEFAULT_GRAPH_FILTER)).toBe(false);
    expect(isGraphFilterActive({ ...DEFAULT_GRAPH_FILTER, range: 'today' })).toBe(true);
    expect(isGraphFilterActive({ ...DEFAULT_GRAPH_FILTER, kinds: ['skill'] })).toBe(true);
    expect(isGraphFilterActive({ ...DEFAULT_GRAPH_FILTER, connectedOnly: true })).toBe(true);
  });
});

describe('graph presets', () => {
  it('Learned Skills keeps skills, candidates, corrections and promotions', () => {
    const filter = graphPresetFilter('learned');
    const out = filterLearningGraph(graph, filter, NOW);
    expect(out.nodes.map((n) => n.id)).toEqual(['skill_today', 'skill_old', 'undated']);
    expect(matchGraphPreset(filter)).toBe('learned');
  });

  it('Pending Review keeps only pending/draft statuses', () => {
    const pendingGraph: LearningJourney = {
      ...graph,
      nodes: [
        node('candidate_new', 'learning_candidate', '2026-12-29T09:00:00', { status: 'new' }),
        node('candidate_old', 'learning_candidate', '2026-12-29T09:00:00', { status: 'rejected' }),
        node('draft_skill', 'skill', '2026-12-29T09:00:00', { status: 'draft' }),
        node('live_skill', 'skill', '2026-12-29T09:00:00', { status: 'enabled' }),
      ],
      edges: [],
    };
    const out = filterLearningGraph(pendingGraph, graphPresetFilter('pending'), NOW);
    expect(out.nodes.map((n) => n.id).sort()).toEqual(['candidate_new', 'draft_skill']);
    expect(matchGraphPreset(graphPresetFilter('pending'))).toBe('pending');
  });

  it('Full Provenance selects every kind and no statuses', () => {
    expect(graphPresetFilter('full').kinds).toBeNull();
    expect(graphPresetFilter('full').statuses).toBeNull();
    expect(matchGraphPreset(graphPresetFilter('full'))).toBe('full');
  });
});

describe('computeFlowLayout', () => {
  it('places kinds in deterministic left-to-right provenance columns', () => {
    const flowGraph: LearningJourney = {
      ...graph,
      nodes: [
        node('m', 'memory', '2026-12-29T09:00:00'),
        node('c1', 'correction', '2026-12-29T09:00:00'),
        node('cand', 'learning_candidate', '2026-12-29T09:00:00'),
        node('s1', 'skill', '2026-12-29T09:00:00'),
        node('s2', 'skill', '2026-12-28T09:00:00'),
        node('v', 'skill_version', '2026-12-29T09:00:00'),
      ],
      edges: [],
    };
    const points = computeFlowLayout(flowGraph);
    expect(points.get('m')!.x).toBeLessThan(points.get('c1')!.x);
    expect(points.get('c1')!.x).toBeLessThan(points.get('cand')!.x);
    expect(points.get('cand')!.x).toBeLessThan(points.get('s1')!.x);
    expect(points.get('s1')!.x).toBeLessThan(points.get('v')!.x);
    // Same column → same x, distinct y; order is deterministic across calls.
    expect(points.get('s1')!.x).toBe(points.get('s2')!.x);
    expect(points.get('s1')!.y).not.toBe(points.get('s2')!.y);
    expect(Array.from(computeFlowLayout(flowGraph).entries())).toEqual(Array.from(points.entries()));
  });
});
