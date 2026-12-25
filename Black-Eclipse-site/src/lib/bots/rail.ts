// Pure derivations for the Bots-mode right rail (Bot operations). Every value
// comes from the real automation list/statuses and pending approvals — nothing
// here invents a state the runtime did not report.

import type {
  AutomationStatusSummaryView,
  AutomationView,
  ExecutionState,
  ExecutionView,
} from '@/lib/harness/clients/automation-browser';
import {
  executionLabel,
  formatRelative,
  isTerminalExecution,
  triggerClass,
} from './state';

export const RAIL_FAILING_STATES: ReadonlySet<ExecutionState> = new Set([
  'failed',
  'timed_out',
]);

export function isMonitorBot(bot: Pick<AutomationView, 'tags'>): boolean {
  return (bot.tags ?? []).includes('monitor');
}

/** Split the shared bot list into the rail's Jobs and Monitors surfaces. */
export function splitRailBots(bots: AutomationView[]): {
  jobs: AutomationView[];
  monitors: AutomationView[];
} {
  const jobs: AutomationView[] = [];
  const monitors: AutomationView[] = [];
  for (const bot of bots) {
    if (isMonitorBot(bot)) monitors.push(bot);
    else jobs.push(bot);
  }
  return { jobs, monitors };
}

/** The bot's scheduled jobs: non-monitor bots with a recurring/once trigger or
 *  a next run. Manual-only bots stay out, matching the old scheduler rail. */
export function railJobs(bots: AutomationView[]): AutomationView[] {
  return splitRailBots(bots).jobs.filter(
    (bot) => triggerClass(bot.trigger.type) !== 'manual' || Boolean(bot.nextRunAt),
  );
}

export function railNextRunAt(
  bot: AutomationView,
  statusById: Record<string, AutomationStatusSummaryView>,
): string | null {
  return statusById[bot.id]?.nextRunAt ?? bot.nextRunAt ?? null;
}

export function railLastExecution(
  bot: AutomationView,
  statusById: Record<string, AutomationStatusSummaryView>,
): ExecutionView | null {
  return statusById[bot.id]?.lastExecution ?? null;
}

export function isFailingBot(
  bot: AutomationView,
  statusById: Record<string, AutomationStatusSummaryView>,
): boolean {
  if (bot.breaker === 'open') return true;
  const last = railLastExecution(bot, statusById);
  return last ? RAIL_FAILING_STATES.has(last.state) : false;
}

export interface RailPulse {
  /** Soonest future run across all bots, or null. */
  nextRunAt: string | null;
  /** Relative form without the leading "in " ("12m", "a moment", "—"). */
  nextLabel: string;
  activeCount: number;
  failingCount: number;
  approvals: number;
}

export function railPulse(
  bots: AutomationView[],
  statusById: Record<string, AutomationStatusSummaryView>,
  pendingApprovals: number,
  now: number = Date.now(),
): RailPulse {
  let nextRunAt: string | null = null;
  let nextMs = Number.POSITIVE_INFINITY;
  let activeCount = 0;
  let failingCount = 0;
  for (const bot of bots) {
    if (bot.state === 'active') activeCount += 1;
    if (isFailingBot(bot, statusById)) failingCount += 1;
    const runAt = railNextRunAt(bot, statusById);
    if (!runAt) continue;
    const ms = new Date(runAt).getTime();
    if (!Number.isFinite(ms) || ms < now) continue;
    if (ms < nextMs) {
      nextMs = ms;
      nextRunAt = runAt;
    }
  }
  const raw = nextRunAt ? formatRelative(nextRunAt, now) : '—';
  return {
    nextRunAt,
    nextLabel: raw === '—' ? raw : raw.replace(/^in /, ''),
    activeCount,
    failingCount,
    approvals: Math.max(0, pendingApprovals),
  };
}

export interface RailFailingBot {
  bot: AutomationView;
  detail: string;
  at: string | null;
}

/** Bots whose latest run failed/timed out, or whose breaker is open. */
export function railFailingBots(
  bots: AutomationView[],
  statusById: Record<string, AutomationStatusSummaryView>,
): RailFailingBot[] {
  const rows: RailFailingBot[] = [];
  for (const bot of bots) {
    if (!isFailingBot(bot, statusById)) continue;
    const last = railLastExecution(bot, statusById);
    const detail = bot.breaker === 'open'
      ? 'Paused after repeated failures'
      : last?.errorClass ?? last?.outcomeReason ?? (last ? executionLabel(last.state) : 'Needs attention');
    rows.push({
      bot,
      detail,
      at: last?.finishedAt ?? last?.startedAt ?? bot.lastRunAt ?? null,
    });
  }
  return rows.sort((a, b) => timeMs(b.at) - timeMs(a.at));
}

export interface RailUpcoming {
  bot: AutomationView;
  nextRunAt: string;
}

/** Soonest future runs across jobs and monitors, soonest first. */
export function railUpcoming(
  bots: AutomationView[],
  statusById: Record<string, AutomationStatusSummaryView>,
  now: number = Date.now(),
  limit = 3,
): RailUpcoming[] {
  const rows: RailUpcoming[] = [];
  for (const bot of bots) {
    const nextRunAt = railNextRunAt(bot, statusById);
    if (!nextRunAt) continue;
    const ms = new Date(nextRunAt).getTime();
    if (!Number.isFinite(ms) || ms < now) continue;
    rows.push({ bot, nextRunAt });
  }
  rows.sort((a, b) => timeMs(a.nextRunAt) - timeMs(b.nextRunAt));
  return rows.slice(0, limit);
}

export interface RailActivityItem {
  id: string;
  botId: string | null;
  name: string;
  kind: 'run' | 'team';
  state: ExecutionState | null;
  at: string | null;
  detail: string;
}

function timeMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function clampText(value: string | null | undefined, max = 140): string {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function runDetail(execution: ExecutionView): string {
  if (execution.state === 'completed') {
    return clampText(
      execution.decision?.reason
      ?? execution.outcomeReason
      ?? execution.output
      ?? executionLabel(execution.state),
    );
  }
  return clampText(
    execution.errorClass
    ?? execution.outcomeReason
    ?? executionLabel(execution.state),
  );
}

/** Latest terminal run per bot, newest first. One row per bot so a noisy bot
 *  cannot crowd out the rest of the rail's activity card. */
export function railRecentActivity(
  bots: AutomationView[],
  statusById: Record<string, AutomationStatusSummaryView>,
  limit = 4,
): RailActivityItem[] {
  const rows: RailActivityItem[] = [];
  for (const bot of bots) {
    const last = railLastExecution(bot, statusById);
    if (!last || !isTerminalExecution(last.state)) continue;
    rows.push({
      id: last.id,
      botId: bot.id,
      name: bot.name,
      kind: 'run',
      state: last.state,
      at: last.finishedAt ?? last.startedAt ?? null,
      detail: runDetail(last),
    });
  }
  rows.sort((a, b) => timeMs(b.at) - timeMs(a.at));
  return rows.slice(0, limit);
}

export function railActivityTeamItem(input: {
  id: string;
  at: string | null;
  sender: string;
  recipient: string;
  text: string;
}): RailActivityItem {
  return {
    id: input.id,
    botId: null,
    name: 'Teammate message',
    kind: 'team',
    state: null,
    at: input.at,
    detail: clampText(`${input.sender} → ${input.recipient} · "${input.text}"`, 160),
  };
}

/** Merge run rows and teammate rows into one newest-first list. */
export function mergeRailActivity(
  items: RailActivityItem[],
  limit = 4,
): RailActivityItem[] {
  return [...items].sort((a, b) => timeMs(b.at) - timeMs(a.at)).slice(0, limit);
}
