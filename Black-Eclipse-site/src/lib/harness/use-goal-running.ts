'use client';

// ── Goal running (composer busy signal) ───────────────────────────────────────
// A goal turn is a background TASK, not a chat run, so `agentRun.active` never
// reflects it. The composer still has to show that work is happening — its
// submit button becomes Pause, exactly as it does for a chat reply.

import { useEffect, useState } from 'react';

import { listGoals, type GoalView } from '@/lib/harness/clients/autonomy-browser';
import { onGoalsChanged } from '@/lib/harness/goals-events';
import { isLiveGoal } from './goal-visibility';

export interface GoalRunningState {
  /** The goal's most recent turn is in flight (its status is `active`). */
  running: boolean;
  /** The live goal, if any, so the composer can pause it. */
  goal: GoalView | null;
}

const POLL_MS = 5_000;

export function useGoalRunning(
  sessionId: string | null | undefined,
): GoalRunningState {
  const [state, setState] = useState<GoalRunningState>({ running: false, goal: null });

  useEffect(() => {
    if (!sessionId) {
      setState({ running: false, goal: null });
      return;
    }
    let stopped = false;
    let timer: number | undefined;

    const refresh = async () => {
      try {
        const goals = await listGoals({ sessionId });
        if (stopped) return;
        const goal = goals.find(isLiveGoal) ?? null;
        const running = goal?.status === 'active';
        setState((prev) =>
          prev.running === running && prev.goal?.id === goal?.id
            ? prev
            : { running, goal },
        );
      } catch {
        // The runtime may be starting; the next poll retries.
      }
    };

    const schedule = () => {
      if (!stopped) timer = window.setTimeout(() => { void refresh(); schedule(); }, POLL_MS);
    };

    void refresh();
    schedule();
    const unsubscribe = onGoalsChanged(() => void refresh());
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      unsubscribe();
    };
  }, [sessionId]);

  return state;
}
