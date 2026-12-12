'use client';

// ── GoalBar — the W4 autonomy status strip ───────────────────────────────────
// A compact, read-mostly surface over /api/goals and /api/loops. It shows every
// active goal (not just the newest) with its turn count, gate status, phase
// (queued/running) and last verdict, plus the newest loop/heartbeat. It owns no
// scheduling or agent logic: every action calls the front door, and the Python
// runtime remains authoritative.
//
// The strip has to answer one question at a glance — "is this thing actually
// working, and can I stop it?" — so a goal whose turn is in flight gets a live
// clock, a spinner and a soft sweep, and Pause is present from the moment the
// goal exists. A `/goal` command dispatches `be:goals-changed` so the row
// appears immediately instead of waiting for the next poll.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelGoal,
  cancelLoop,
  extendGoal,
  getHealth,
  goalVerdictHistory,
  listGoals,
  listLoops,
  pauseGoal,
  pauseLoop,
  reevaluateGoal,
  resumeGoal,
  resumeLoop,
  type AutonomyHealth,
  type GoalView,
  type GoalVerdictView,
  type LoopView,
} from '@/lib/harness/clients/autonomy-browser';
import { useT } from '@/lib/i18n/use-t';
import { cn } from '@/lib/utils';
import { visibleGoalBarGoals } from '@/lib/harness/goal-visibility';
import { onGoalsChanged, notifyGoalsChanged } from '@/lib/harness/goals-events';
import { Loader2, Pause, Play } from '@/lib/icons';
import {
  GoalRowView,
  formatLocalTime,
  goalActionButton,
  goalPauseButton,
  isQueued,
  isWorking,
} from './goal-row';

interface GoalBarProps {
  sessionId?: string | null;
  className?: string;
}

function statusTone(status: string): string {
  if (status === 'active') return 'text-emerald-400';
  if (status === 'paused') return 'text-amber-400';
  if (status === 'blocked') return 'text-rose-400';
  return 'text-muted-foreground';
}

export function GoalBar({ sessionId, className }: GoalBarProps) {
  const t = useT();
  const [goals, setGoals] = useState<GoalView[]>([]);
  const [loops, setLoops] = useState<LoopView[]>([]);
  const [health, setHealth] = useState<AutonomyHealth | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [openGoalId, setOpenGoalId] = useState<string | null>(null);
  const [verdicts, setVerdicts] = useState<GoalVerdictView[] | null>(null);
  // Drives the live clock; 1s only while a turn is actually working.
  const [now, setNow] = useState(() => Date.now());
  // Turn start per goal+turn, so the clock does not jump on every poll.
  const turnStarts = useRef<Map<string, number>>(new Map());

  const refresh = useCallback(async () => {
    try {
      const [nextGoals, nextLoops, nextHealth] = await Promise.all([
        listGoals(sessionId ? { sessionId } : {}),
        listLoops(sessionId ? { sessionId } : {}),
        getHealth().catch(() => null),
      ]);
      setGoals(nextGoals);
      setLoops(nextLoops);
      if (nextHealth) setHealth(nextHealth);
      setFailed(false);
    } catch {
      // The runtime may be starting or absent; the bar is optional, so it stays
      // silent rather than turning a chat surface into an error page.
      setFailed(true);
    }
  }, [sessionId]);

  const activeGoals = useMemo(() => visibleGoalBarGoals(goals), [goals]);
  const loop = useMemo(
    () => loops.find((item) => item.status === 'active' || item.status === 'paused'),
    [loops],
  );
  const hasWorking = useMemo(
    () => activeGoals.some((item) => isWorking(item) || isQueued(item)),
    [activeGoals],
  );
  const hasActive = hasWorking || loop?.status === 'active';

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const run = async () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        await refresh();
      }
      if (!cancelled) timer = window.setTimeout(run, hasActive ? 5_000 : 10_000);
    };
    void run();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [refresh, hasActive]);

  // A `/goal` command or a background verdict refreshes the strip at once, and
  // a window that becomes visible again never shows a stale row.
  useEffect(() => {
    const unsubscribe = onGoalsChanged(() => void refresh());
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!hasWorking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasWorking]);

  // Keep open verdict history fresh as turns complete, and drop stale turn
  // start timestamps when a goal pauses or finishes so resuming doesn't jump.
  useEffect(() => {
    for (const goal of goals) {
      if (!isWorking(goal)) {
        turnStarts.current.delete(`${goal.id}:${goal.usedTurns}`);
      }
    }
    if (!openGoalId) return;
    let cancelled = false;
    void goalVerdictHistory(openGoalId)
      .then((next) => {
        if (!cancelled) setVerdicts(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [goals, openGoalId]);

  if (failed) return null;
  if (!activeGoals.length && !loop && health?.mode === 'off') {
    // Nothing running, but the engine is off: say so once instead of silently
    // letting `/goal` fail later.
    return (
      <div
        className={cn(
          'mb-2 flex items-center gap-2 rounded-2xl border border-amber-400/20 glass-card px-3 py-2 text-[11px] text-amber-300/90',
          className,
        )}
        data-nodrag
      >
        <span className="font-semibold">{t('autonomy.loopOff')}</span>
        <span className="truncate" title={t('autonomy.loopOffHint')}>
          {t('autonomy.loopOffHint')}
        </span>
      </div>
    );
  }
  if (!activeGoals.length && !loop) return null;

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
      // Keep every mounted strip (inline composer + dock) in sync.
      notifyGoalsChanged();
      await refresh();
    } catch {
      // The command/route reports its own error; the bar only refreshes.
    } finally {
      setBusy(null);
    }
  }

  async function toggleDetails(id: string) {
    if (openGoalId === id) {
      setOpenGoalId(null);
      setVerdicts(null);
      return;
    }
    setOpenGoalId(id);
    setVerdicts(null);
    setBusy(`details:${id}`);
    try {
      setVerdicts(await goalVerdictHistory(id));
    } catch {
      setVerdicts([]);
    } finally {
      setBusy(null);
    }
  }

  /** Elapsed time on the current turn; starts at the runtime's last write. */
  function elapsedOf(item: GoalView): number | null {
    if (!isWorking(item)) return null;
    const key = `${item.id}:${item.usedTurns}`;
    let start = turnStarts.current.get(key);
    if (start == null) {
      const stamp = item.updatedAt ? Date.parse(item.updatedAt) : NaN;
      start = Number.isFinite(stamp) ? stamp : now;
      turnStarts.current.set(key, start);
    }
    return Math.max(0, now - start);
  }

  return (
    <div
      className={cn(
        'mb-2 flex flex-col gap-2 rounded-2xl border border-white/10 glass-card px-3 py-2 text-[11px] text-muted-foreground',
        className,
      )}
      data-nodrag
    >
      {activeGoals.map((goal) => (
        <GoalRowView
          key={goal.id}
          goal={goal}
          elapsedMs={elapsedOf(goal)}
          busy={busy}
          open={openGoalId === goal.id}
          verdicts={openGoalId === goal.id ? verdicts : null}
          onPause={() => void act(`goal-pause:${goal.id}`, () => pauseGoal(goal.id, 'goal bar'))}
          onResume={() => void act(`goal-resume:${goal.id}`, () => resumeGoal(goal.id))}
          onReevaluate={() => void act(`goal-reevaluate:${goal.id}`, () => reevaluateGoal(goal.id))}
          onExtend={() => void act(`goal-extend:${goal.id}`, () => extendGoal(goal.id, 5))}
          onCancel={() => void act(`goal-cancel:${goal.id}`, () => cancelGoal(goal.id))}
          onToggleDetails={(id) => void toggleDetails(id)}
        />
      ))}

      {loop ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/5 pt-1">
          <span className="font-semibold text-foreground/90">
            {loop.kind === 'heartbeat' ? t('autonomy.heartbeat') : t('autonomy.loop')}
          </span>
          <span className={cn('font-medium', statusTone(loop.status))}>{loop.status}</span>
          <span>{t('autonomy.every', { minutes: Math.round(loop.intervalSeconds / 60) || 1 })}</span>
          <span>{t('autonomy.tick', { used: loop.usedTicks, max: loop.maxTicks })}</span>
          {loop.nextTickAt ? (
            <span className="font-mono text-[10px] tabular-nums">
              {t('autonomy.next', { time: formatLocalTime(loop.nextTickAt) })}
            </span>
          ) : null}
          <span className="truncate max-w-[240px]" title={loop.prompt}>{loop.prompt}</span>
          <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {loop.status === 'active' ? (
              <button
                type="button"
                className={goalPauseButton}
                disabled={busy !== null}
                title={t('autonomy.pauseHint')}
                aria-label={t('autonomy.pauseHint')}
                onClick={() => void act('loop-pause', () => pauseLoop(loop.id, 'goal bar'))}
              >
                {busy === 'loop-pause' ? <Loader2 size={10} className="animate-spin" /> : <Pause size={10} />}
                {t('autonomy.pause')}
              </button>
            ) : null}
            {loop.status === 'paused' ? (
              <button
                type="button"
                className={goalActionButton}
                disabled={busy !== null}
                onClick={() => void act('loop-resume', () => resumeLoop(loop.id))}
              >
                <Play size={10} />
                {t('autonomy.resume')}
              </button>
            ) : null}
            <button
              type="button"
              className={goalActionButton}
              disabled={busy !== null}
              onClick={() => void act('loop-cancel', () => cancelLoop(loop.id))}
            >
              {t('autonomy.cancel')}
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
