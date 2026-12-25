import { describe, expect, it } from 'vitest';
import type {
  AutomationStatusSummaryView,
  AutomationView,
  ExecutionView,
} from '@/lib/harness/clients/automation-browser';
import {
  isMonitorBot,
  mergeRailActivity,
  railActivityTeamItem,
  railFailingBots,
  railJobs,
  railPulse,
  railRecentActivity,
  railUpcoming,
  splitRailBots,
} from './rail';

const NOW = Date.parse('2026-01-10T12:00:00Z');

function bot(overrides: Partial<AutomationView> = {}): AutomationView {
  const base = {
    id: 'b1',
    name: 'Momentum 1h',
    description: null,
    version: 1,
    state: 'active',
    trigger: {
      type: 'interval', cron: null, intervalSeconds: 3600, runAt: null,
      eventType: null, eventFilter: {}, condition: null, timezone: 'UTC',
      startAt: null, endAt: null,
    },
    condition: null,
    action: {
      type: 'run_agent', objective: 'Watch momentum', agentId: 'eclipse-agent',
      workflowId: null, workflowInput: {}, toolName: null, toolArgs: {},
      taskTitle: null, skillId: null, skillVersion: null, workspaceRoot: null,
      autonomy: null, notificationTemplate: null, credentialRef: null, config: {},
    },
    execution: { maxRuntimeS: 900, misfire: 'skip', catchUpMax: 1, timeoutS: null },
    retry: { maxAttempts: 1, initialBackoffS: 5, backoffMultiplier: 2, maxBackoffS: 300, jitter: true, retryableClasses: [], nonRetryableClasses: [] },
    concurrency: { maxConcurrentRuns: 1, onConflict: 'skip_if_running' },
    limits: { maxRuntimeS: null, maxTokens: null, maxCost: null, maxToolCalls: null, maxParallelTasks: null, maxRetries: null },
    permissions: { allowed: [], denied: [], requiresApproval: false, approvalScope: null },
    delivery: { onSuccess: true, onFailure: true, onApprovalRequired: true, onConditionTriggered: true, onTimeout: true, adapter: 'in_app', title: null, destination: null, targets: [] },
    scopeId: null,
    tags: ['bot'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    lastRunAt: null,
    nextRunAt: '2026-01-10T12:12:00Z',
    consecutiveFailures: 0,
    breaker: 'closed',
    breakerOpenedAt: null,
    breakerResetBy: null,
  } as unknown as AutomationView;
  return { ...base, ...overrides };
}

function exec(overrides: Partial<ExecutionView> = {}): ExecutionView {
  return {
    id: 'e1', automationId: 'b1', automationVersion: 1, runId: null, taskId: null,
    scopeId: null, triggerType: 'interval', triggerRef: null, state: 'completed',
    attempt: 1, maxAttempts: 1, scheduledFor: null, startedAt: '2026-01-10T11:46:00Z',
    finishedAt: '2026-01-10T11:47:00Z', outcomeReason: null, errorClass: null,
    cost: null, tokens: null, workerId: null, leaseExpiresAt: null, snapshot: null,
    dryRun: false, output: null, events: [], deliveries: [],
    ...overrides,
  };
}

function status(lastExecution: ExecutionView | null, nextRunAt: string | null = null): AutomationStatusSummaryView {
  return {
    automationId: 'b1', state: 'active', version: 1, nextRunAt, lastRunAt: null,
    breaker: 'closed', lastExecution,
  };
}

describe('rail data helpers', () => {
  it('separates monitor bots from jobs and excludes manual-only bots from jobs', () => {
    const manual = bot({
      id: 'm1', name: 'On demand',
      trigger: { ...bot().trigger, type: 'manual', intervalSeconds: null },
      nextRunAt: null,
    });
    const scheduled = bot({ id: 'j1' });
    const monitor = bot({ id: 'mon_1', name: 'Weight breach', tags: ['bot', 'monitor'] });
    expect(isMonitorBot(monitor)).toBe(true);
    expect(splitRailBots([manual, scheduled, monitor]).monitors.map((b) => b.id)).toEqual(['mon_1']);
    expect(railJobs([manual, scheduled, monitor]).map((b) => b.id)).toEqual(['j1']);
  });

  it('builds the pulse from real states, next runs, failures and pending approvals', () => {
    const a = bot({ id: 'a', state: 'active', nextRunAt: '2026-01-10T12:12:00Z' });
    const b = bot({ id: 'b', state: 'active', nextRunAt: '2026-01-10T12:30:00Z' });
    const c = bot({ id: 'c', state: 'paused', nextRunAt: null });
    const statuses = {
      a: status(null, '2026-01-10T12:12:00Z'),
      b: status(exec({ id: 'eb', automationId: 'b', state: 'failed', errorClass: 'STALE_MARKET_DATA' }), '2026-01-10T12:30:00Z'),
      c: status(null, null),
    };
    const pulse = railPulse([a, b, c], statuses, 1, NOW);
    expect(pulse.activeCount).toBe(2);
    expect(pulse.failingCount).toBe(1);
    expect(pulse.approvals).toBe(1);
    expect(pulse.nextRunAt).toBe('2026-01-10T12:12:00Z');
    expect(pulse.nextLabel).toBe('12 minutes');
  });

  it('reports failing bots with the real error class and sorts upcoming runs', () => {
    const a = bot({ id: 'a', name: 'A', nextRunAt: '2026-01-10T12:30:00Z' });
    const b = bot({ id: 'b', name: 'B', nextRunAt: '2026-01-10T12:12:00Z' });
    const c = bot({ id: 'c', name: 'C', breaker: 'open', nextRunAt: null });
    const statuses = {
      a: status(null, '2026-01-10T12:30:00Z'),
      b: status(exec({ id: 'eb', automationId: 'b', state: 'failed', errorClass: 'STALE_MARKET_DATA' }), '2026-01-10T12:12:00Z'),
      c: status(null, null),
    };
    const failing = railFailingBots([a, b, c], statuses);
    expect(failing.map((r) => r.bot.id)).toEqual(['b', 'c']);
    expect(failing[0].detail).toBe('STALE_MARKET_DATA');
    expect(railUpcoming([a, b, c], statuses, NOW, 2).map((r) => r.bot.id)).toEqual(['b', 'a']);
  });

  it('builds recent run activity and merges teammate messages newest-first', () => {
    const a = bot({ id: 'a', name: 'Alpha' });
    const b = bot({ id: 'b', name: 'Beta' });
    const statuses = {
      a: status(exec({ id: 'ea', automationId: 'a', state: 'completed', outcomeReason: 'No signal', finishedAt: '2026-01-10T11:47:00Z' })),
      b: status(exec({ id: 'eb', automationId: 'b', state: 'failed', errorClass: 'DATA_GAP', finishedAt: '2026-01-10T11:56:00Z' })),
    };
    const runs = railRecentActivity([a, b], statuses);
    expect(runs.map((r) => r.botId)).toEqual(['b', 'a']);
    expect(runs[0].detail).toBe('DATA_GAP');
    expect(runs[1].detail).toBe('No signal');
    const team = railActivityTeamItem({
      id: 'msg1', at: '2026-01-10T11:52:00Z', sender: 'Analyst', recipient: 'Orchestrator', text: 'Done',
    });
    expect(mergeRailActivity([...runs, team]).map((i) => i.id)).toEqual(['eb', 'msg1', 'ea']);
  });
});
