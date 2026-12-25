'use client';

// ── Bot operations dock (Bots mode) ──────────────────────────────────────────
// The right-docked column the app shows in Bots mode (shared `useWorkspaceStore.open`
// with the left-sidebar Open scheduler control and the top-bar toggle). It is
// the combined rail: pulse summary → needs-attention → tabs
// (Overview / Jobs / Monitors / Team) → consistent footer actions.

import { useEffect, useMemo, useState } from 'react';
import { Layers, Pause, Play, Plus, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { useWorkspaceStore } from '@/lib/agent-workspace/store';
import { useBotsStore } from '@/lib/bots/bots-store';
import { useHydrateBotAvatars } from '@/lib/bots/avatar-store';
import { usePendingApprovals } from '@/lib/bots/use-pending-approvals';
import {
  railFailingBots,
  railJobs,
  railPulse,
  splitRailBots,
} from '@/lib/bots/rail';
import { formatDateTime } from '@/lib/bots/state';
import {
  pauseAutomation,
  resumeAutomation,
  runAutomationNow,
} from '@/lib/harness/clients/automation-browser';
import { BotRailAttention } from '@/components/bots/bot-rail-attention';
import { BotRailOverview } from '@/components/bots/bot-rail-overview';
import { ScheduledJobsPanel } from '@/components/bots/scheduled-jobs-panel';
import { MonitorPanel } from '@/components/bots/monitor-panel';
import { BotsTeamPanel } from '@/components/bots/bots-team-panel';
import { Button } from '@/components/ui/button';

type RailTab = 'overview' | 'jobs' | 'monitors' | 'team';

export function BotSchedulerDock() {
  const t = useT();
  const open = useWorkspaceStore((s) => s.open);
  const setOpen = useWorkspaceStore((s) => s.setOpen);
  const bots = useBotsStore((s) => s.bots);
  const statusById = useBotsStore((s) => s.statusById);
  const hydrate = useBotsStore((s) => s.hydrate);
  const openCreate = useBotsStore((s) => s.openCreate);
  const select = useBotsStore((s) => s.select);
  const approvalsState = usePendingApprovals(open);
  useHydrateBotAvatars();

  const [tab, setTab] = useState<RailTab>('overview');
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const jobList = useMemo(() => railJobs(bots), [bots]);
  const monitorList = useMemo(() => splitRailBots(bots).monitors, [bots]);
  const failing = useMemo(() => railFailingBots(bots, statusById), [bots, statusById]);
  const pulse = useMemo(
    () => railPulse(bots, statusById, approvalsState.approvals.length),
    [bots, statusById, approvalsState.approvals.length],
  );
  const activeJobCount = jobList.filter((bot) => bot.state === 'active').length;

  if (!open) return null;

  const retryBot = async (botId: string) => {
    setRetryingId(botId);
    setActionError(null);
    try {
      await runAutomationNow(botId);
      await hydrate();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'retry failed');
    } finally {
      setRetryingId(null);
    }
  };

  const batchToggle = async () => {
    if (!jobList.length || batchBusy) return;
    setBatchBusy(true);
    setActionError(null);
    const targets = activeJobCount > 0
      ? jobList.filter((bot) => bot.state === 'active')
      : jobList.filter((bot) => bot.state !== 'active');
    const pausing = activeJobCount > 0;
    try {
      const results = await Promise.allSettled(
        targets.map((bot) => (pausing ? pauseAutomation(bot.id) : resumeAutomation(bot.id))),
      );
      const failed = results.filter((result) => result.status === 'rejected');
      if (failed.length) setActionError(`${failed.length} job${failed.length === 1 ? '' : 's'} could not be updated`);
      await hydrate();
    } finally {
      setBatchBusy(false);
    }
  };

  const tabs: Array<{ id: RailTab; label: string; count?: number }> = [
    { id: 'overview', label: t('bots.rail.overview') },
    { id: 'jobs', label: t('bots.rail.jobs'), count: jobList.length },
    { id: 'monitors', label: t('bots.rail.monitors'), count: monitorList.length },
    { id: 'team', label: t('bots.rail.team') },
  ];

  return (
    <div
      role="complementary"
      aria-label={t('bots.rail.title')}
      className="relative z-20 flex w-full shrink-0 flex-col overflow-hidden glass-card-strong text-foreground md:h-full md:w-[22rem]"
    >
      <header className="flex shrink-0 items-center gap-2 px-4 pb-2.5 pt-3.5">
        <Layers size={16} className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground">
          {t('bots.rail.title')}
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={t('bots.jobsPanel.collapse')}
          title={t('bots.jobsPanel.collapse')}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
        >
          <X size={13} />
        </button>
      </header>

      <div className="flex shrink-0 items-center gap-2.5 overflow-hidden whitespace-nowrap px-4 pb-3.5 text-[12px] text-muted-foreground">
        <span
          className="inline-flex items-center gap-1.5"
          title={pulse.nextRunAt ? `Next run: ${formatDateTime(pulse.nextRunAt)}` : undefined}
        >
          {t('bots.rail.next')}
          <b className="font-mono text-[12.5px] font-medium tabular-nums text-foreground">{pulse.nextLabel}</b>
        </span>
        <span className="h-3 w-px shrink-0 bg-white/10" />
        <span className="inline-flex items-center gap-1.5">
          {t('bots.rail.active')}
          <b className="font-mono text-[12.5px] font-medium tabular-nums text-foreground">{pulse.activeCount}</b>
        </span>
        <span className="h-3 w-px shrink-0 bg-white/10" />
        <span className="inline-flex items-center gap-1.5">
          {t('bots.rail.approvals')}
          <b className={cn('font-mono text-[12.5px] font-medium tabular-nums', pulse.approvals > 0 ? 'text-amber-400' : 'text-foreground')}>
            {pulse.approvals}
          </b>
        </span>
        <span className="h-3 w-px shrink-0 bg-white/10" />
        <span className="inline-flex items-center gap-1.5">
          {t('bots.rail.failing')}
          <b className={cn('font-mono text-[12.5px] font-medium tabular-nums', pulse.failingCount > 0 ? 'text-rose-400' : 'text-foreground')}>
            {pulse.failingCount}
          </b>
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 pb-3 scrollbar-hide">
        {actionError && (
          <p className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-2 py-1.5 text-[10.5px] text-rose-300">
            {actionError}
          </p>
        )}

        <BotRailAttention
          failing={failing}
          approvals={approvalsState.approvals}
          approvalError={approvalsState.error}
          working={approvalsState.working}
          retryingId={retryingId}
          onDecide={(id, approve) => void approvalsState.decide(id, approve)}
          onAnswer={(id, value) => void approvalsState.answer(id, value)}
          onRetry={(id) => void retryBot(id)}
          onOpenBot={(id) => select(id)}
        />

        <div className="flex items-center border-b border-white/[0.07]">
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                aria-pressed={active}
                className={cn(
                  'relative inline-flex items-baseline gap-1.5 px-2.5 py-2 text-[11px] font-medium transition-colors first:pl-0.5',
                  active ? 'text-foreground' : 'text-muted-foreground/70 hover:text-foreground',
                )}
              >
                {item.label}
                {typeof item.count === 'number' && (
                  <span className="font-mono text-[9.5px] font-normal text-muted-foreground/70">{item.count}</span>
                )}
                {active && <span className="absolute inset-x-0.5 -bottom-px h-0.5 rounded-full bg-white/40" />}
              </button>
            );
          })}
        </div>

        {tab === 'overview' && (
          <BotRailOverview
            bots={bots}
            statusById={statusById}
            onSelectBot={select}
            onOpenTeam={() => setTab('team')}
          />
        )}
        {tab === 'jobs' && (
          <ScheduledJobsPanel
            jobs={jobList}
            statusById={statusById}
            onCreate={openCreate}
            onSelectBot={select}
          />
        )}
        {tab === 'monitors' && (
          <MonitorPanel
            monitors={monitorList}
            onSelectBot={select}
            onArmed={() => void hydrate()}
          />
        )}
        {tab === 'team' && <BotsTeamPanel />}
      </div>

      <div className="flex shrink-0 gap-2 border-t border-white/[0.07] p-3">
        <Button
          size="sm"
          className="h-8 flex-1 rounded-full text-[11px]"
          disabled={!jobList.length || batchBusy}
          onClick={() => void batchToggle()}
        >
          {activeJobCount > 0
            ? <Pause size={12} className="shrink-0" />
            : <Play size={12} className="shrink-0" />}
          {activeJobCount > 0 ? t('bots.rail.pauseAll') : t('bots.rail.resumeAll')}
        </Button>
        <Button
          size="sm"
          className="h-8 flex-1 rounded-full text-[11px]"
          onClick={openCreate}
        >
          <Plus size={12} className="shrink-0" />
          {t('bots.jobsPanel.create')}
        </Button>
      </div>
    </div>
  );
}
