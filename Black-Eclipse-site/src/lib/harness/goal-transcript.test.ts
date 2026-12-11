import { describe, expect, it } from 'vitest';

import {
  goalActivityMessage,
  goalMessageId,
  goalStartMessage,
  goalTurnMessageId,
  goalVerdictMessage,
} from './goal-transcript';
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

  it('maps a finished or failed turn to a terminal chat status', () => {
    expect(goalActivityMessage({ ...snapshot, status: 'completed' }).status).toBe('completed');
    expect(goalActivityMessage({ ...snapshot, status: 'failed' }).status).toBe('error');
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
});
