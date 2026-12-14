import { describe, expect, it } from 'vitest';

import type { DelegationView } from '@/lib/agent/response-model';
import type { Message } from '@/types/chat';

import { goalActivitySink, type GoalTranscriptTarget } from './goal-transcript-io';
import type { GoalTurnActivity } from './use-goal-verdict-watch';
import { goalVerdictMessage } from './goal-transcript';

const snapshot: GoalTurnActivity = {
  goalId: 'goal_1',
  turn: 1,
  runId: 'run_1',
  status: 'running',
  activities: [
    { id: 'a', kind: 'tool', name: 'analysis_run', label: 'analysis_run', status: 'completed' },
  ],
};

function targetWith(existing?: Message): { target: GoalTranscriptTarget; writes: Message[] } {
  const writes: Message[] = [];
  return {
    writes,
    target: {
      chatId: () => 'chat_1',
      find: () => existing,
      write: (_chatId, message) => writes.push(message),
    },
  };
}

describe('goal activity sink', () => {
  it('writes the live step card in place', () => {
    const { target, writes } = targetWith();
    goalActivitySink(target)(snapshot);
    expect(writes).toHaveLength(1);
    expect(writes[0].id).toBe('goal-goal_1');
    expect(writes[0].activities).toEqual(snapshot.activities);
  });

  it('does not erase a verdict that already closed the same turn', () => {
    const existing: Message = {
      id: 'goal-goal_1',
      role: 'assistant',
      content: '**Goal · turn 1** — **blocked**\n\nmissing API key',
      status: 'error',
      activities: snapshot.activities,
    };
    const verdict = goalVerdictMessage(
      { goalId: 'goal_1', turn: 1, verdict: 'blocked', reason: 'missing API key' },
      existing,
    );
    const { target, writes } = targetWith(verdict);
    goalActivitySink(target)({ ...snapshot, status: 'failed', error: 'missing API key' });
    expect(writes).toHaveLength(0);
  });

  it('attaches a fan-out the verdict beat to the poll, without reopening the card', () => {
    const existing = goalVerdictMessage({
      goalId: 'goal_1', turn: 1, verdict: 'done', reason: 'finished',
    });
    const delegation: DelegationView = {
      delegationId: 'dlg_1',
      aggregate: 'list',
      strategy: 'split',
      done: true,
      children: [{ childIndex: 0, goal: 'read the filings', status: 'completed' }],
    };
    const { target, writes } = targetWith(existing);
    goalActivitySink(target)({ ...snapshot, status: 'completed', delegations: [delegation] });
    expect(writes).toHaveLength(1);
    // The verdict text and terminal status survive; only the agents are added.
    expect(writes[0].content).toBe(existing.content);
    expect(writes[0].status).toBe('completed');
    expect(writes[0].delegations).toEqual([delegation]);
  });

  it('allows the next turn to replace the previous verdict card', () => {
    const verdict = goalVerdictMessage(
      { goalId: 'goal_1', turn: 1, verdict: 'continue', reason: 'more work' },
    );
    const { target, writes } = targetWith(verdict);
    goalActivitySink(target)({ ...snapshot, turn: 2 });
    expect(writes).toHaveLength(1);
    expect(writes[0].content).toContain('turn 2');
  });

  it('does not reopen a card already closed with a terminal error', () => {
    const failed: Message = {
      id: 'goal-goal_1',
      role: 'assistant',
      content: '**Goal · turn 1** — failed\n\nmissing API key',
      status: 'error',
      error: { message: 'missing API key' },
    };
    const { target, writes } = targetWith(failed);
    goalActivitySink(target)({ ...snapshot, status: 'failed', error: 'missing API key' });
    expect(writes).toHaveLength(0);
  });
});
