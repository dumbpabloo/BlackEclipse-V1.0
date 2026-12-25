'use client';

// ── Scheduled jobs (right-rail Jobs tab) ─────────────────────────────────────
// Every scheduled job the operator owns, grouped Running / Paused, soonest
// first. Reads the SAME automation list the workspace uses and mutates through
// the real API (pause/resume/retry). Monitors live in their own rail tab.

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { CalendarDays, Pause, Play, RefreshCw } from '@/lib/icons';
import { BotAvatar } from '@/components/bots/bot-avatar';
import { avatarFor, useBotAvatarStore } from '@/lib/bots/avatar-store';
import { useBotsStore } from '@/lib/bots/bots-store';
import {
  isFailingBot,
  railLastExecution,
  railNextRunAt,
} from '@/lib/bots/rail';
import {
  executionLabel,
  formatRelative,
  isTerminalExecution,
  scheduleSummary,
} from '@/lib/bots/state';
import {
  pauseAutomation,
  resumeAutomation,
  runAutomationNow,
  type AutomationStatusSummaryView,
  type AutomationView,
} from '@/lib/harness/clients/automation-browser';
import { Button } from '@/components/ui/button';

export interface ScheduledJobsPanelProps {
  jobs: AutomationView[];
  statusById: Record<string, AutomationStatusSummaryView>;
  /** Open the New bot dialog (its Advanced section holds the schedule builder). */
  onCreate: () => void;
  onSelectBot: (id: string) => void;
}

export function ScheduledJobsPanel({ jobs, statusById, onCreate, onSelectBot }: ScheduledJobsPanelProps) {
  const avatars = useBotAvatarStore((s) => s.avatars);
  const hydrate = useBotsStore((s) => s.hydrate);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const order = (bot: AutomationView) => {
      const next = railNextRunAt(bot, statusById);
      const ms = next ? new Date(next).getTime() : Number.POSITIVE_INFINITY;
      return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
    };
    const sorted = [...jobs].sort((a, b) => order(a) - order(b));
    return {
      running: sorted.filter((bot) => bot.state === 'active'),
      paused: sorted.filter((bot) => bot.state !== 'active'),
    };
  }, [jobs, statusById]);

  const toggle = useCallback(async (bot: AutomationView) => {
    setBusyId(bot.id);
    setActionError(null);
    try {
      if (bot.state === 'active') await pauseAutomation(bot.id);
      else await resumeAutomation(bot.id);
      await hydrate();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'action failed');
    } finally {
      setBusyId(null);
    }
  }, [hydrate]);

  const retry = useCallback(async (bot: AutomationView) => {
    setBusyId(bot.id);
    setActionError(null);
    try {
      await runAutomationNow(bot.id);
      await hydrate();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'retry failed');
    } finally {
      setBusyId(null);
    }
  }, [hydrate]);

  const renderRow = (bot: AutomationView) => {
    const last = railLastExecution(bot, statusById);
    const failing = isFailingBot(bot, statusById);
    const active = bot.state === 'active';
    const nextRunAt = railNextRunAt(bot, statusById);
    const lastAt = last?.finishedAt ?? last?.startedAt ?? null;
    const failedTerminal = last && isTerminalExecution(last.state)
      && (last.state === 'failed' || last.state === 'timed_out');
    let meta: ReactNode;
    if (failedTerminal) {
      meta = (
        <>
          {scheduleSummary(bot.trigger)} ·{' '}
          <span className="font-mono text-rose-300">
            {last?.errorClass || executionLabel(last?.state ?? 'failed')}
            {lastAt ? ` · ${formatRelative(lastAt)}` : ''}
          </span>
        </>
      );
    } else if (active) {
      meta = (
        <>
          {scheduleSummary(bot.trigger)}
          {nextRunAt ? <> · next in <span className="font-mono text-foreground/80">{formatRelative(nextRunAt).replace(/^in /, '')}</span></> : null}
        </>
      );
    } else {
      meta = <>{scheduleSummary(bot.trigger)} · paused</>;
    }

    return (
      <div
        key={bot.id}
        className="glass-card-subtle flex items-center gap-2 rounded-xl py-2 pl-2.5 pr-1.5"
      >
        <BotAvatar botId={bot.id} spec={avatarFor(avatars, bot.id)} size={28} title={bot.name} />
        <button
          type="button"
          onClick={() => onSelectBot(bot.id)}
          className="min-w-0 flex-1 text-left"
          title={bot.name}
        >
          <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-foreground">
            <span className="truncate">{bot.name}</span>
            <span
              className={cn(
                'h-1.5 w-1.5 shrink-0 rounded-full',
                failing ? 'bg-rose-500' : active ? 'bg-primary' : 'bg-muted-foreground/40',
              )}
              aria-label={failing ? 'Failing' : active ? 'Running' : 'Paused'}
            />
          </span>
          <span className="mt-px block truncate text-[10px] text-muted-foreground">{meta}</span>
        </button>
        {(failing || failedTerminal) && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="Retry job"
            title="Retry job"
            disabled={busyId === bot.id}
            onClick={() => void retry(bot)}
          >
            <RefreshCw size={13} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={active ? 'Pause schedule' : 'Resume schedule'}
          title={active ? 'Pause schedule' : 'Resume schedule'}
          disabled={busyId === bot.id}
          onClick={() => void toggle(bot)}
        >
          {active ? <Pause size={13} /> : <Play size={13} />}
        </Button>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-2.5">
      {actionError && (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/5 px-2 py-1.5 text-[10px] text-rose-300">
          {actionError}
        </p>
      )}
      {jobs.length === 0 ? (
        <button
          type="button"
          onClick={onCreate}
          className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/15 px-3 py-6 text-center text-[10.5px] text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground"
        >
          <CalendarDays size={18} />
          No scheduled jobs yet.
          <span className="font-semibold text-foreground">New schedule</span>
        </button>
      ) : (
        <>
          {grouped.running.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 px-0.5 text-[10.5px] font-medium text-muted-foreground/70">
                Running <span className="h-px flex-1 bg-white/[0.06]" />
              </div>
              {grouped.running.map(renderRow)}
            </div>
          )}
          {grouped.paused.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 px-0.5 text-[10.5px] font-medium text-muted-foreground/70">
                Paused <span className="h-px flex-1 bg-white/[0.06]" />
              </div>
              {grouped.paused.map(renderRow)}
            </div>
          )}
        </>
      )}
    </div>
  );
}
