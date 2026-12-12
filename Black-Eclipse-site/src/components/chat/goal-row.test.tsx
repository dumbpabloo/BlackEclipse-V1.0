import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import type { GoalView } from '@/lib/harness/clients/autonomy-browser';

import { GoalRowView, formatElapsed, isWorking } from './goal-row';

function goal(overrides: Partial<GoalView> = {}): GoalView {
  return {
    id: 'goal_1',
    objective: 'find another one that is good',
    acceptance: [],
    planId: null,
    taskId: 'task_1',
    status: 'active',
    budget: {},
    contract: {},
    gates: [],
    maxTurns: 20,
    usedTurns: 1,
    lastVerdict: null,
    sessionId: 'chat_1',
    nextRunAt: null,
    noProgress: 0,
    currentRunId: null,
    modelProvider: null,
    modelName: null,
    workspaceId: null,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    taskStatus: 'IN_PROGRESS',
    ...overrides,
  } as GoalView;
}

function render(overrides: Partial<GoalView>, elapsedMs: number | null = 42_000): string {
  return renderToStaticMarkup(
    <GoalRowView
      goal={goal(overrides)}
      elapsedMs={elapsedMs}
      busy={null}
      open={false}
      verdicts={null}
      onPause={() => {}}
      onResume={() => {}}
      onReevaluate={() => {}}
      onExtend={() => {}}
      onCancel={() => {}}
      onToggleDetails={() => {}}
    />,
  );
}

describe('GoalRowView — a working goal is visibly working', () => {
  it('shows Pause, a live clock and the running treatment', () => {
    const html = render({}, 42_000);
    expect(html).toContain('data-goal-phase="working"');
    expect(html).toContain('goal-live');
    expect(html).toContain('Pause');
    expect(html).toContain('0:42');
    expect(html).toContain('Working');
  });

  it('keeps Pause available while the first turn is still queued', () => {
    const html = render({ taskStatus: 'TODO' }, null);
    expect(html).toContain('data-goal-phase="queued"');
    expect(html).toContain('goal-dot');
    expect(html).toContain('Pause');
    expect(html).not.toContain('goal-live');
  });

  it('offers Resume instead of Pause once paused', () => {
    const html = render({ status: 'paused', taskStatus: null }, null);
    expect(html).toContain('Resume');
    expect(html).not.toContain('aria-label="Pause before the next turn"');
  });

  it('does not treat cancelled or completed goals as controls', () => {
    const html = render({ status: 'cancelled', taskStatus: null }, null);
    expect(html).not.toContain('aria-label="Pause before the next turn"');
    expect(html).not.toContain('>Cancel<');
  });
});

describe('GoalRowView — helpers', () => {
  it('formats elapsed time as a clock, not a percentage', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(42_000)).toBe('0:42');
    expect(formatElapsed(3_720_000)).toBe('1:02:00');
  });

  it('only calls a turn working when it is not queued or inactive', () => {
    expect(isWorking(goal())).toBe(true);
    expect(isWorking(goal({ taskStatus: 'TODO' }))).toBe(false);
    expect(isWorking(goal({ status: 'paused' }))).toBe(false);
    expect(isWorking(goal({ taskStatus: null, currentRunId: 'run_1' }))).toBe(true);
  });
});
