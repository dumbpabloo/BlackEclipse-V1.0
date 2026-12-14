import { describe, expect, it } from 'vitest';

import {
  GOAL_CARD_OUTPUT_CHARS,
  goalActivityMessage,
  goalMessageId,
  goalMessageTurn,
  goalObjectiveFromPrompt,
  goalStartMessage,
  goalTurnMessageId,
  goalVerdictMessage,
  isGoalVerdictMessage,
} from './goal-transcript';
import type { DelegationView } from '@/lib/agent/response-model';

import type { GoalTurnActivity } from './use-goal-verdict-watch';

const snapshot: GoalTurnActivity = {
  goalId: 'goal_1',
  turn: 2,
  runId: 'run_1',
  status: 'running',
  activities: [
    { id: 'a', kind: 'tool', name: 'analysis_run', label: 'analysis_run', status: 'completed' },
  ],
};

describe('goal transcript messages', () => {
  it('uses ONE id per goal, across turns', () => {
    expect(goalMessageId('goal_1')).toBe('goal-goal_1');
    expect(goalTurnMessageId('goal_1', 2)).toBe('goal-goal_1');
    expect(goalStartMessage('goal_1', 'do the thing').id).toBe('goal-goal_1');
    expect(goalActivityMessage(snapshot).id).toBe('goal-goal_1');
    expect(goalVerdictMessage({
      goalId: 'goal_1', turn: 2, verdict: 'continue', reason: 'more evidence needed',
    }).id).toBe('goal-goal_1');
    // A later turn keeps the SAME id: the card is rewritten, not duplicated.
    expect(goalActivityMessage({ ...snapshot, turn: 5 }).id).toBe('goal-goal_1');
  });

  it('starts as one live card carrying the objective', () => {
    const started = goalStartMessage('goal_1', 'find a profitable BTC strategy');
    expect(started.status).toBe('tool_running');
    expect(started.content).toContain('find a profitable BTC strategy');
  });

  it("renders a live step card with the run's activities", () => {
    const message = goalActivityMessage(snapshot);
    expect(message.status).toBe('tool_running');
    expect(message.content).toContain('turn 2');
    expect(message.activities?.map((item) => item.name)).toEqual(['analysis_run']);
  });

  it('shows the turn\'s fan-out and keeps it under the verdict', () => {
    const delegation: DelegationView = {
      delegationId: 'dlg_1',
      aggregate: 'list',
      strategy: 'split',
      title: 'Review NVDA',
      done: false,
      children: [{ childIndex: 0, goal: 'read the filings', status: 'running' }],
    };
    const live = goalActivityMessage({ ...snapshot, delegations: [delegation] });
    expect(live.delegations).toEqual([delegation]);

    const closed = goalVerdictMessage(
      { goalId: 'goal_1', turn: 2, verdict: 'continue', reason: 'more work' },
      live,
    );
    // The verdict closes the turn, not the agents the user is watching.
    expect(closed.delegations).toEqual([delegation]);
  });

  it('keeps a previously drawn fan-out when a poll omits it', () => {
    const delegation: DelegationView = {
      delegationId: 'dlg_1',
      aggregate: 'list',
      strategy: 'split',
      done: false,
      children: [],
    };
    const existing = goalActivityMessage({ ...snapshot, delegations: [delegation] });
    const next = goalActivityMessage({ ...snapshot, turn: 2 }, existing);
    expect(next.delegations).toEqual([delegation]);
  });

  it('maps a finished or failed turn to a terminal chat status', () => {
    expect(goalActivityMessage({ ...snapshot, status: 'completed' }).status).toBe('completed');
    expect(goalActivityMessage({ ...snapshot, status: 'failed' }).status).toBe('error');
  });

  it('shows a failed turn with its real reason as an error card', () => {
    const message = goalActivityMessage({
      ...snapshot,
      status: 'failed',
      error: "Provider 'opencode-go' is not configured (missing API key)",
    });
    expect(message.status).toBe('error');
    expect(message.error?.message).toContain('missing API key');
    expect(message.content).toContain('missing API key');
    // The reason is repeated in content only so the persisted card is readable;
    // the error card suppresses the duplicate at render time.
    expect(isGoalVerdictMessage(message)).toBe(false);
  });

  it('recognises a verdict card and the turn it closed', () => {
    const verdict = goalVerdictMessage(
      { goalId: 'goal_1', turn: 7, verdict: 'continue', reason: 'more work' },
    );
    expect(isGoalVerdictMessage(verdict)).toBe(true);
    expect(goalMessageTurn(verdict.content)).toBe(7);
    expect(isGoalVerdictMessage(goalActivityMessage(snapshot))).toBe(false);
  });

  it('keeps the card live for continue/wait and terminal for done/blocked', () => {
    const live = goalActivityMessage(snapshot);
    const closed = goalVerdictMessage(
      { goalId: 'goal_1', turn: 2, verdict: 'continue', reason: 'more evidence needed' },
      live,
    );
    expect(closed.status).toBe('tool_running');
    expect(closed.content).toContain('continue');
    expect(closed.content).toContain('more evidence needed');
    expect(closed.activities).toEqual(live.activities);

    expect(goalVerdictMessage({
      goalId: 'goal_1', turn: 2, verdict: 'done', reason: 'finished',
    }).status).toBe('completed');
    expect(goalVerdictMessage({
      goalId: 'goal_1', turn: 2, verdict: 'wait', reason: 'waiting on data',
    }).status).toBe('queued');
    expect(goalVerdictMessage({
      goalId: 'goal_1', turn: 2, verdict: 'blocked', reason: 'turn budget exhausted',
    }).status).toBe('error');
  });

  it('strips /goal and flags without eating words after boolean flags or quoted values', () => {
    expect(goalObjectiveFromPrompt('/goal --parallel analyze AAPL')).toBe('analyze AAPL');
    expect(goalObjectiveFromPrompt('/goal --accept "must pass tests" fix parser --turns 6')).toBe('fix parser');
    expect(goalObjectiveFromPrompt('/goal --gate=typecheck ship widget')).toBe('ship widget');
  });

  it("shows the goal's actual output under the verdict", () => {
    const message = goalVerdictMessage({
      goalId: 'goal_1', turn: 3, verdict: 'done', reason: 'verified',
      output: 'Sharpe 1.21 over 2015-2026 after costs',
    });
    // The answer is the product: a verdict line alone hides it.
    expect(message.content).toContain('Sharpe 1.21');
    expect(message.content.indexOf('verified')).toBeLessThan(
      message.content.indexOf('Sharpe 1.21'),
    );
    expect(message.status).toBe('completed');
  });

  it('links the durable report and labels a cut-off answer', () => {
    const message = goalVerdictMessage({
      goalId: 'goal_1', turn: 3, verdict: 'blocked',
      reason: 'the turn budget is exhausted; a final report is attached',
      output: 'partial handoff',
      truncated: true,
      reportArtifact: { artifactId: 'art_9', name: 'Goal report.md', truncated: true },
    });
    expect(message.content).toContain('/api/artifacts/art_9/download');
    expect(message.content).toContain('cut off');
  });

  it('clips a very long answer and says how much it showed', () => {
    const message = goalVerdictMessage({
      goalId: 'goal_1', turn: 3, verdict: 'continue', reason: 'more',
      output: 'x'.repeat(GOAL_CARD_OUTPUT_CHARS + 10),
    });
    expect(message.content).toContain('showing the first');
    expect(message.content.length).toBeLessThan(GOAL_CARD_OUTPUT_CHARS + 500);
  });
});
