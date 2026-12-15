'use client';

// ── Goal watch ────────────────────────────────────────────────────────────────
// A goal turn runs as a background task, so neither its verdict nor its steps
// are part of the chat run's SSE stream. This hook polls the goal front door
// while a conversation is open and emits both:
//
//   • `onActivity` — the turn's live tool steps (and the run that produced them),
//     read from the SAME persisted trace the Agent Workspace replays, so the
//     chat can show `analysis_run`, `get_historical_prices`, … while the turn is
//     still working instead of a blank placeholder.
//   • `onVerdict` — each NEW verdict for the turn.
//
// Only the turn the goal is currently ON is emitted; older verdicts are history
// (they were shown when they happened), so reopening a chat never replays them,
// and a front door that was briefly down cannot swallow the live one either.

import { useEffect, useRef, type MutableRefObject } from 'react';

import {
  goalVerdictHistory,
  listGoals,
} from '@/lib/harness/clients/autonomy-browser';
import { getTask } from '@/lib/harness/clients/tasks-browser';
import type { ActivityItem, DelegationView } from '@/lib/agent/response-model';
import {
  goalActivitiesFromRunTrace,
  goalDelegationsFromEvents,
  goalRunFailure,
  goalRunTerminalStatus,
  goalTurnRunIds,
  splitGoalWatchTargets,
  type GoalRunEvent,
  type GoalRunTrace,
  type GoalToolRow,
} from '@/lib/harness/goal-activity';
import { notifyGoalsChanged, onGoalsChanged } from '@/lib/harness/goals-events';

export interface GoalReportRef {
  artifactId?: string;
  name?: string;
  path?: string;
  truncated?: boolean;
}

export interface GoalVerdictLine {
  goalId: string;
  turn: number;
  verdict: string;
  reason: string;
  /** The turn's run, so the answer can be read when it is not on the verdict. */
  runId?: string | null;
  /** The turn's answer — the goal's actual OUTPUT, not a status code. */
  output?: string;
  /** The provider cut the answer off mid-sentence. */
  truncated?: boolean;
  /** A durable report the runtime wrote before deciding completion. */
  reportArtifact?: GoalReportRef | null;
}

/** One live snapshot of a goal turn's steps. */
export interface GoalTurnActivity {
  goalId: string;
  /** The turn being worked (1-based), matching the verdict's `turn`. */
  turn: number;
  runId: string;
  /** `running` until the turn's task reaches a terminal phase. */
  status: 'running' | 'completed' | 'failed';
  activities: ActivityItem[];
  /**
   * The turn's parallel fan-outs, rebuilt from its persisted `delegation.*`
   * events. A goal turn is a background run, so its swarm never reaches the
   * chat stream; reading the trace is what makes the goal card show the parts.
   */
  delegations?: DelegationView[];
  /** The honest reason the turn failed, when the runtime reported one. */
  error?: string;
}

export interface GoalWatchHandlers {
  onVerdict: MutableRefObject<((line: GoalVerdictLine) => void) | null>;
  onActivity: MutableRefObject<((snapshot: GoalTurnActivity) => void) | null>;
}

const POLL_MS = 5_000;
const HIDDEN_POLL_MS = 15_000;

/**
 * The turn's answer, read from its persisted run.
 *
 * A goal verdict records what the judge decided; the answer itself lives on the
 * run. Fetching it once per terminal turn is what turns "Goal · turn 3 —
 * continue" into the work the user asked for.
 */
async function fetchRunOutput(runId: string): Promise<string | null> {
  const res = await fetch(`/api/harness/runs/${encodeURIComponent(runId)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => ({}))) as { run?: { output?: unknown } };
  const output = typeof body.run?.output === 'string' ? body.run.output : '';
  return output.trim() ? output : null;
}

/** The turn's persisted trace; null when the runtime does not know the run. */
async function fetchRunTrace(runId: string): Promise<GoalRunTrace | null> {
  const res = await fetch(`/api/harness/runs/${encodeURIComponent(runId)}/events`, {
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) return null;
  if (!res.ok) return { toolExecutions: [], events: [] };
  const body = (await res.json().catch(() => ({}))) as {
    toolExecutions?: GoalToolRow[];
    events?: GoalRunEvent[];
  };
  return {
    toolExecutions: Array.isArray(body.toolExecutions) ? body.toolExecutions : [],
    events: Array.isArray(body.events) ? body.events : [],
  };
}

function turnStatus(taskStatus: string | null | undefined): GoalTurnActivity['status'] {
  const phase = String(taskStatus ?? '').toUpperCase();
  if (phase === 'COMPLETED') return 'completed';
  if (phase === 'FAILED' || phase === 'CANCELLED' || phase === 'BLOCKED') return 'failed';
  return 'running';
}

export function useGoalWatch(
  chatId: string | null | undefined,
  handlers: GoalWatchHandlers,
): void {
  const seen = useRef<Set<string>>(new Set());
  const emitted = useRef<Map<string, string>>(new Map());
  // Goals seen open this session, so their closing verdict is read exactly once.
  const watchedOpen = useRef<Set<string>>(new Set());

  useEffect(() => {
    seen.current = new Set();
    emitted.current = new Map();
    watchedOpen.current = new Set();
    if (!chatId) return;
    let stopped = false;
    let timer: number | undefined;

    const schedule = (ms: number) => {
      if (!stopped) timer = window.setTimeout(() => void poll(), ms);
    };

    const poll = async () => {
      if (stopped) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule(HIDDEN_POLL_MS);
        return;
      }
      try {
        const goals = await listGoals({ sessionId: chatId });
        const { open, closing } = splitGoalWatchTargets(goals, watchedOpen.current);
        for (const goal of open) watchedOpen.current.add(goal.id);
        for (const goal of closing) watchedOpen.current.delete(goal.id);
        for (const goal of [...open, ...closing].slice(0, 3)) {
          // The turn the goal is ON now. Older verdicts are history (they were
          // already shown when they happened), so only this turn's verdict is
          // eligible — even on the FIRST poll, because a front door that was
          // briefly down must not swallow the verdict that landed meanwhile.
          const currentTurn = Math.max(1, Number(goal.usedTurns) || 1);
          const verdicts = await goalVerdictHistory(goal.id);
          for (const verdict of verdicts) {
            const key = `${goal.id}:${verdict.turn}:${verdict.createdAt ?? ''}`;
            if (seen.current.has(key)) continue;
            seen.current.add(key);
            if (verdict.turn < currentTurn) continue;
            // The verdict carries the decision; the run carries the answer. Read
            // it once per terminal turn so the card shows the actual output.
            const inline = typeof verdict.output === 'string' && verdict.output.trim()
              ? verdict.output
              : null;
            const output = inline ?? (verdict.runId ? await fetchRunOutput(verdict.runId) : null);
            const artifact =
              goal.lastVerdict && goal.lastVerdict.turn === verdict.turn
                ? goal.lastVerdict.reportArtifact ?? null
                : null;
            handlers.onVerdict.current?.({
              goalId: goal.id,
              turn: verdict.turn,
              verdict: verdict.verdict,
              reason: verdict.reason,
              runId: verdict.runId ?? null,
              ...(output ? { output } : {}),
              truncated: verdict.truncated === true,
              reportArtifact: artifact,
            });
            // A verdict is also a status change (a finished goal closes), so
            // let the strip re-read instead of painting one poll behind.
            notifyGoalsChanged();
          }
          // A closed goal gets this one verdict sweep and no activity read.
          if (closing.includes(goal)) continue;
          if (!goal.taskId || stopped) continue;
          const task = await getTask(goal.taskId).catch(() => null);
          const turn = Math.max(1, Number(goal.usedTurns) || 1);
          const taskError = task?.error ?? null;
          // The task's live run id is not exposed mid-turn; try the candidates
          // and keep the first the runtime knows (404 means "not this one").
          let runId: string | null = null;
          let trace: GoalRunTrace | null = null;
          for (const candidate of goalTurnRunIds(goal.taskId, task)) {
            trace = await fetchRunTrace(candidate);
            if (trace !== null) {
              runId = candidate;
              break;
            }
          }
          if (!runId) {
            // A task can fail before a run is recorded (a refused dispatch, a
            // lost worker). Its error is still the honest explanation; never
            // leave the card blank just because there is no run trace.
            const error = String(taskError ?? '').trim();
            if (!error) continue;
            const snapshot: GoalTurnActivity = {
              goalId: goal.id,
              turn,
              runId: '',
              status: 'failed',
              activities: [{
                id: 'run_failed',
                kind: 'tool',
                name: 'run_failed',
                label: 'Run failed',
                status: 'failed',
                detail: error,
              }],
              error,
            };
            const signature = `${snapshot.turn}|${snapshot.status}|${error}`;
            if (emitted.current.get(goal.id) === signature) continue;
            emitted.current.set(goal.id, signature);
            handlers.onActivity.current?.(snapshot);
            continue;
          }
          const activities = goalActivitiesFromRunTrace(trace);
          const delegations = goalDelegationsFromEvents(trace?.events);
          const error = goalRunFailure(trace?.events, taskError);
          const snapshot: GoalTurnActivity = {
            goalId: goal.id,
            turn,
            runId,
            status: goalRunTerminalStatus(trace?.events) ?? turnStatus(task?.status),
            activities,
            ...(delegations.length ? { delegations } : {}),
            ...(error ? { error } : {}),
          };
          // Emit only when something actually changed; the transcript already
          // holds the last snapshot. A fan-out is part of the change: a child
          // finishing must repaint the card even when no tool row moved.
          const signature = `${snapshot.turn}|${snapshot.status}|${error ?? ''}|${activities
            .map((item) => `${item.id}:${item.status}`)
            .join(',')}|${delegations
            .map(
              (delegation) =>
                `${delegation.delegationId}:${delegation.done ? 'done' : 'live'}:` +
                delegation.children
                  .map((child) => `${child.childIndex}-${child.status}-${child.tokens ?? ''}`)
                  .join(','),
            )
            .join('|')}`;
          if (emitted.current.get(goal.id) === signature) continue;
          emitted.current.set(goal.id, signature);
          handlers.onActivity.current?.(snapshot);
        }
      } catch {
        // The runtime may be starting or the goal may have been deleted; the
        // transcript is optional, so the next poll simply retries.
      }
      schedule(POLL_MS);
    };

    const triggerNow = () => {
      if (stopped) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => void poll(), 120);
    };

    const unsubscribe = onGoalsChanged(triggerNow);
    void poll();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      unsubscribe();
    };
  }, [chatId, handlers.onVerdict, handlers.onActivity]);
}
