'use client';

// ── Working sessions — the tab strip's busy signal ───────────────────────────
// A `/goal` turn runs as a background task in the Python harness, not as a chat
// run, so the run manager's live-run list never contains it. The desktop tab
// strip still has to show which CHAT is busy while its tab is in the background
// — a long `/goal` is exactly the case where the user switches away and needs
// to know it is still working. This hook polls the front door for goals whose
// turn is executing and returns the conversation ids they belong to.
//
// Chat replies come from `useRunningConversationIds`; the strip merges both
// lists. Nothing here starts or steers work — the runtime stays authoritative.

import { useEffect, useMemo, useState } from 'react';

import { listGoals } from '@/lib/harness/clients/autonomy-browser';
import { onGoalsChanged } from '@/lib/harness/goals-events';
import { isWorkingGoal } from '@/lib/harness/goal-visibility';

const POLL_MS = 8_000;

export function useWorkingGoalSessionIds(): string[] {
  // The joined key is the snapshot: an unchanged poll never re-renders the
  // strip (the tab bar sits above every page).
  const [key, setKey] = useState('');

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;

    const refresh = async () => {
      // A hidden window does not need to repaint; skipping the poll avoids a
      // needless runtime hit. A goal change event or the next visible poll
      // catches up.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      try {
        const goals = await listGoals({ status: 'active' });
        if (stopped) return;
        const ids = [
          ...new Set(
            goals
              .filter(isWorkingGoal)
              .map((goal) => goal.sessionId)
              .filter((id): id is string => Boolean(id)),
          ),
        ].sort();
        setKey(ids.join('|'));
      } catch {
        // The runtime may be starting or absent. Keep the last known state
        // rather than flashing the indicator off.
      }
    };

    const schedule = () => {
      if (stopped) return;
      timer = window.setTimeout(() => {
        void refresh().finally(schedule);
      }, POLL_MS);
    };

    void refresh();
    schedule();
    const unsubscribe = onGoalsChanged(() => void refresh());
    // Coming back to the window is the moment the user looks at the tabs, so
    // do not make them wait out the poll interval.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return useMemo(() => (key ? key.split('|') : []), [key]);
}
