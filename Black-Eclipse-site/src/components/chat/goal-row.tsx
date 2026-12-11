'use client';

// ── One live goal row in the autonomy strip ──────────────────────────────────
// Extracted from GoalBar so the row is a pure function of the goal snapshot and
// is unit-testable without a runtime. The strip owns polling and mutations;
// this row only renders state and forwards clicks.

import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n/use-t';
import type { TranslateFn } from '@/lib/i18n/translate';
import { Clock, Loader2, MoreHorizontal, Pause, Play } from '@/lib/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { GoalView, GoalVerdictView } from '@/lib/harness/clients/autonomy-browser';

/** `0:42`, `3:12`, `1:04:20` — a clock, never a fabricated progress bar. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function isQueued(goal: GoalView): boolean {
  return goal.status === 'active' && goal.taskStatus === 'TODO';
}

/** A turn whose worker is actually executing right now (not merely queued). */
export function isWorking(goal: GoalView): boolean {
  if (goal.status !== 'active' || isQueued(goal)) return false;
  const phase = String(goal.taskStatus ?? '').toUpperCase();
  return (
    phase === 'IN_PROGRESS' ||
    phase === 'VERIFYING' ||
    phase === 'COMPLETED' ||
    Boolean(goal.currentRunId)
  );
}

function statusTone(status: string): string {
  if (status === 'active') return 'text-emerald-400';
  if (status === 'paused') return 'text-amber-400';
  if (status === 'blocked') return 'text-rose-400';
  return 'text-muted-foreground';
}

export function gateLabel(goal: GoalView, t: TranslateFn): string {
  const results = goal.lastVerdict?.gateResults ?? [];
  if (!results.length) {
    return goal.gates.length ? t('autonomy.gatesPending') : t('autonomy.judgeOnly');
  }
  const failed = results.filter((gate) => !gate.ok);
  if (failed.length) return t('autonomy.gateFailing', { check: failed[0].check });
  return t('autonomy.gatesPassing', { count: results.length });
}

export const goalActionButton =
  'inline-flex items-center gap-1 rounded-full border border-white/10 px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition hover:bg-white/10 hover:text-foreground disabled:opacity-40';

// Pause is the one control the user reaches for while work is happening, so it
// is not a ghost pill: it carries the accent, an icon and an attention beat.
export const goalPauseButton =
  'inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/15 px-2.5 py-0.5 text-[10px] font-semibold text-primary transition hover:bg-primary/25 disabled:opacity-40 motion-safe:animate-[goalAttention_1.6s_ease-out_2]';

const button = goalActionButton;
const pauseButton = goalPauseButton;

export interface GoalRowViewProps {
  goal: GoalView;
  /** Time on the current turn, or null when the turn is not running. */
  elapsedMs: number | null;
  busy: string | null;
  open: boolean;
  verdicts: GoalVerdictView[] | null;
  onPause: () => void;
  onResume: () => void;
  onReevaluate: () => void;
  onExtend: () => void;
  onCancel: () => void;
  onToggleDetails: (id: string) => void;
}

export function GoalRowView({
  goal,
  elapsedMs,
  busy,
  open,
  verdicts,
  onPause,
  onResume,
  onReevaluate,
  onExtend,
  onCancel,
  onToggleDetails,
}: GoalRowViewProps) {
  const t = useT();
  const capped = goal.usedTurns >= goal.maxTurns;
  const working = isWorking(goal);
  const queued = isQueued(goal);
  const phase = goal.status !== 'active'
    ? goal.status
    : queued
      ? t('autonomy.queued')
      : working
        ? t('autonomy.working')
        : goal.status;

  return (
    <div
      className={cn(
        'flex flex-col gap-1 rounded-xl px-1.5 py-1 transition-colors',
        working && 'goal-live bg-primary/[0.04]',
      )}
      data-goal-phase={working ? 'working' : queued ? 'queued' : goal.status}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex w-4 shrink-0 items-center justify-center" aria-hidden>
          {working ? (
            <Loader2 size={12} className="animate-spin text-primary" />
          ) : queued ? (
            <span className="goal-dot h-1.5 w-1.5 rounded-full bg-primary" />
          ) : goal.status === 'paused' ? (
            <Pause size={10} className="text-amber-400" />
          ) : (
            <span className={cn('h-1.5 w-1.5 rounded-full', goal.status === 'blocked' ? 'bg-rose-400' : 'bg-muted-foreground/50')} />
          )}
        </span>
        <span className="font-semibold text-foreground/90">{t('autonomy.goal')}</span>
        <span role="status" aria-live="polite" className={cn('font-medium', statusTone(goal.status))}>
          {phase}
        </span>
        <span className="truncate max-w-[240px]" title={goal.objective}>{goal.objective}</span>
        <span>{t('autonomy.turn', { used: goal.usedTurns, max: goal.maxTurns })}</span>
        {elapsedMs != null ? (
          <span
            className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums text-muted-foreground/70"
            title={t('autonomy.elapsedHint')}
            aria-label={t('autonomy.elapsed', { time: formatElapsed(elapsedMs) })}
          >
            <Clock size={10} className="text-primary/70" />
            {formatElapsed(elapsedMs)}
          </span>
        ) : null}
        {/* Gates are an advanced detail: only name them when the goal HAS gates.
            "judge + verifier" on every goal was noise. */}
        {goal.gates.length ? (
          <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-[10px]">
            {gateLabel(goal, t)}
          </span>
        ) : null}
        {goal.status !== 'active' && goal.lastVerdict?.reason ? (
          <span className="truncate max-w-[280px] text-amber-300/80" title={goal.lastVerdict.reason}>
            {goal.lastVerdict.reason}
          </span>
        ) : null}
        {goal.nextRunAt ? (
          <span>{t('autonomy.wakes', { time: goal.nextRunAt.slice(11, 16) })}</span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {goal.status === 'active' ? (
            <button
              type="button"
              className={pauseButton}
              disabled={busy !== null}
              title={t('autonomy.pauseHint')}
              aria-label={t('autonomy.pauseHint')}
              onClick={onPause}
            >
              {busy === 'goal-pause' ? <Loader2 size={10} className="animate-spin" /> : <Pause size={10} />}
              {t('autonomy.pause')}
            </button>
          ) : null}
          {goal.status === 'paused' || goal.status === 'blocked' ? (
            <button
              type="button"
              className={button}
              disabled={busy !== null}
              onClick={onResume}
              title={capped ? t('autonomy.extend') : undefined}
            >
              <Play size={10} />
              {t('autonomy.resume')}
            </button>
          ) : null}
          {/* Everything advanced lives behind ONE menu: the strip stays a
              single line, and the composer's pause sign is the main control. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              className={button}
              disabled={busy !== null}
              aria-label={t('autonomy.details')}
              title={t('autonomy.details')}
            >
              <MoreHorizontal size={12} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[10rem]">
              <DropdownMenuItem onClick={() => onToggleDetails(goal.id)}>
                {t('autonomy.details')}
              </DropdownMenuItem>
              {goal.status === 'blocked' ? (
                <DropdownMenuItem onClick={onReevaluate}>
                  {t('autonomy.reevaluate')}
                </DropdownMenuItem>
              ) : null}
              {capped && goal.status !== 'cancelled' && goal.status !== 'completed' ? (
                <DropdownMenuItem onClick={onExtend}>
                  {t('autonomy.extend')}
                </DropdownMenuItem>
              ) : null}
              {goal.status !== 'cancelled' && goal.status !== 'completed' ? (
                <DropdownMenuItem onClick={onCancel}>
                  {t('autonomy.cancel')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>

      {open ? (
        <div className="flex flex-col gap-1 border-t border-white/5 pt-1">
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {goal.gates.length ? (
              goal.gates.map((gate) => (
                <span key={gate.id} className="rounded-full border border-white/10 px-1.5 py-0.5 text-[10px]">
                  {gate.check}
                </span>
              ))
            ) : (
              <span>{t('autonomy.judgeOnly')}</span>
            )}
            {goal.workspaceId ? <span>workspace {goal.workspaceId}</span> : null}
            {goal.currentRunId ? <span>run {goal.currentRunId}</span> : null}
          </div>
          {verdicts === null ? (
            <span>{t('autonomy.loading')}</span>
          ) : verdicts.length ? (
            verdicts.slice(0, 5).map((item) => (
              <div key={`${item.turn}-${item.createdAt ?? ''}`} className="flex items-center gap-2">
                <span className="shrink-0">turn {item.turn}</span>
                <span className={cn('shrink-0 font-medium', statusTone(item.verdict === 'done' ? 'completed' : item.verdict))}>
                  {item.verdict}
                </span>
                <span className="truncate max-w-[420px]" title={item.reason}>
                  {item.reason}
                </span>
              </div>
            ))
          ) : (
            <span>{t('autonomy.noneYet')}</span>
          )}
        </div>
      ) : null}
    </div>
  );
}
