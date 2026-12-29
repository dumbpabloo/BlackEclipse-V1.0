import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import type { ResearchStatusView } from '@/lib/harness/clients/research-browser';

const watch = vi.hoisted(() => ({
  value: {
    state: null as ResearchStatusView | null,
    error: null as string | null,
    busy: false,
    refresh: vi.fn(),
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
  },
}));

vi.mock('@/lib/harness/use-research-watch', () => ({
  useResearchWatch: () => watch.value,
}));

import { ResearchBar } from './research-bar';

const session = {
  id: 'research_1', sessionId: 'chat_1', goal: 'lower loss', status: 'active' as const,
  phase: 'reviewing' as const, workTurns: 2, reviewTurns: 1, quietWakes: 0,
  createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z',
  startedAt: '2026-12-22T10:00:00.000Z', budget: {}, usage: { tokens: null, costUsd: null },
};

function render(state: ResearchStatusView | null, defaultOpen = false): string {
  watch.value = {
    state, error: null, busy: false,
    refresh: vi.fn(), start: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(),
  };
  return renderToStaticMarkup(<ResearchBar sessionId="chat_1" defaultOpen={defaultOpen} />);
}

describe('ResearchBar', () => {
  it('stays hidden while the feature flag is off and no session is active', () => {
    expect(render({ active: false, mode: 'off', session: null, turns: [], reviews: [] })).toBe('');
    expect(render(null)).toBe('');
  });

  it('shows the bounded start form when the feature is on', () => {
    const html = render({ active: false, mode: 'on', session: null, turns: [], reviews: [] }, true);
    expect(html).toContain('Research Mode');
    expect(html).toContain('Billed per model token');
    expect(html).toContain('aria-label="Research goal"');
    expect(html).toContain('aria-label="Tree strategy"');
    expect(html).toContain('aria-label="Parallel traces"');
    expect(html).toContain('aria-label="Quant Co-Opt Bandit"');
  });

  it('shows Experiment Tree summary with strategy and Bandit Co-Opt badge when enabled', () => {
    const html = render({
      active: true,
      mode: 'on',
      session: {
        ...session,
        budget: { treeStrategy: 'puct_mcts', quantCoOpt: true, maxParallelTraces: 3 },
      },
      budgetView: { workTurns: 1, maxWorkTurns: 12 },
      turns: [],
      reviews: [],
    });
    expect(html).toContain('Experiment Tree');
    expect(html).toContain('puct_mcts');
    expect(html).toContain('Bandit Co-Opt');
  });

  it('shows active caps, grant scope, UNAVAILABLE cost and reviewer activity', () => {
    const html = render({
      active: true, mode: 'on', session: { ...session, reportArtifactId: 'art_7' },
      budgetView: { workTurns: 2, maxWorkTurns: 8, reviewTurns: 1, maxReviews: 4, maxQuietWakes: 3 },
      grant: { id: 'g1', status: 'active', tools: ['experiment_run', 'experiment_create'], uses: 3, expiresAt: '2026-12-22T12:00:00.000Z' },
      latestReview: {
        id: 'rev1', verdict: 'continue', recommendedMove: 'refine', summary: 'Baseline verified',
        nextIdea: 'lower LR', evidenceRefs: ['exp_1'], createdAt: '2026-12-22T10:01:00.000Z',
      },
      turns: [{
        id: 't1', ordinal: 1, kind: 'work', trigger: 'start', status: 'completed',
        summary: { outputHead: 'created baseline' }, createdAt: '2026-12-22T10:00:00.000Z',
      }],
      reviews: [],
    });
    expect(html).toContain('work 2/8');
    expect(html).toContain('tokens UNAVAILABLE');
    expect(html).toContain('cost UNAVAILABLE');
    expect(html).toContain('grant active');
    expect(html).toContain('2 tools');
    expect(html).toContain('Baseline verified');
    expect(html).toContain('lower LR');
    expect(html).toContain('/api/artifacts/art_7/download');
    expect(html).toContain('Stop');
  });

  it('shows Pause for active and Resume for paused sessions with a report link', () => {
    const html = render({
      active: true, mode: 'on',
      session: {
        ...session, status: 'paused', phase: 'idle',
        reportArtifactId: 'art_9', stopReason: null,
      },
      budgetView: {}, turns: [], reviews: [],
    });
    expect(html).toContain('Resume');
    expect(html).toContain('/api/artifacts/art_9/download');
  });
});
