import { describe, expect, it } from 'vitest';

import type { AutomationView } from '@/lib/harness/clients/automation-client';
import { duplicateBotInput } from './duplicate';

function view(patch: Record<string, unknown> = {}): AutomationView {
  return {
    id: 'auto_1', name: 'Ops bot', description: 'Do ops', state: 'active', version: 2,
    tags: ['bot', 'ops'],
    trigger: {
      type: 'cron', cron: '0 8 * * *', intervalSeconds: null, runAt: null,
      eventType: null, eventFilter: {}, condition: null, webhookSecret: null,
      timezone: 'Asia/Karachi', startAt: null, endAt: null,
    },
    condition: null,
    action: {
      type: 'run_agent', objective: 'do ops', agentId: 'eclipse-agent',
      workflowId: null, workflowInput: {}, toolName: null, toolArgs: {},
      taskTitle: null, skillId: null, skillVersion: null, workspaceRoot: '/work/ops',
      autonomy: 'edit_verify', notificationTemplate: null, credentialRef: null,
      config: {
        mode: 'live', trialId: 'live_old', connectionId: 'brk_live',
        consent: { kind: 'standing', modes: ['live'] },
        modelSettings: { provider: 'openai', model: 'gpt-4o' },
      },
    },
    execution: { misfire: 'skip', catchUpMax: 1, maxRuntimeS: 1200, timeoutS: null },
    retry: { maxAttempts: 2, jitter: true, initialBackoffS: 5, backoffMultiplier: 2, maxBackoffS: 300, retryableClasses: [], nonRetryableClasses: [] },
    concurrency: { onConflict: 'skip_if_running', maxConcurrentRuns: 1 },
    limits: { maxRuntimeS: null, maxTokens: null, maxCost: null, maxToolCalls: 12, maxParallelTasks: null, maxRetries: null },
    permissions: { allowed: [], denied: [], requiresApproval: false, approvalScope: null },
    delivery: { onSuccess: true, onFailure: true, onApprovalRequired: true, onConditionTriggered: true, onTimeout: true, adapter: 'in_app', title: null, destination: null, targets: [] },
    executionAuthority: { tier: 'l2', appetite: 'normal', autoMode: true, autoRenew: true, maxMarginPerOrder: 500 },
    nextRunAt: null, lastRunAt: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    ...patch,
  } as unknown as AutomationView;
}

type LooseAction = Record<string, unknown> & {
  config?: Record<string, unknown>;
  workflowId?: string;
  workflowInput?: Record<string, unknown>;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  credentialRef?: string;
  workspaceRoot?: string;
  autonomy?: string;
};

describe('duplicateBotInput', () => {
  it('keeps the full behaviour binding and workspace, not just the agent fields', () => {
    const base = view();
    const workflow = duplicateBotInput(view({
      action: {
        ...(base.action as unknown as Record<string, unknown>),
        type: 'execute_workflow', workflowId: 'wf_legacy', workflowInput: { symbol: 'AAPL' },
      },
    }));
    expect((workflow.action as unknown as LooseAction).workflowId).toBe('wf_legacy');
    expect((workflow.action as unknown as LooseAction).workflowInput).toEqual({ symbol: 'AAPL' });

    const tool = duplicateBotInput(view({
      action: {
        ...(base.action as unknown as Record<string, unknown>),
        type: 'call_tool', toolName: 'broker_bars', toolArgs: { symbol: 'EURUSD' },
        credentialRef: 'vault:mt5',
      },
    }));
    expect((tool.action as unknown as LooseAction).toolName).toBe('broker_bars');
    expect((tool.action as unknown as LooseAction).toolArgs).toEqual({ symbol: 'EURUSD' });
    expect((tool.action as unknown as LooseAction).credentialRef).toBe('vault:mt5');
    expect((tool.action as unknown as LooseAction).workspaceRoot).toBe('/work/ops');
    expect((tool.action as unknown as LooseAction).autonomy).toBe('edit_verify');
  });

  it('always creates a paused draft with no inherited market authority', () => {
    const input = duplicateBotInput(view());
    expect(input.state).toBe('paused');
    const action = input.action as unknown as LooseAction;
    const config = action.config ?? {};
    expect(config.mode).toBe('shadow');
    expect(config.dryRun).toBe(true);
    expect(config.trialId).toBeUndefined();
    expect(config.consent).toBeUndefined();
    expect(config.connectionId).toBeUndefined();
    expect(config.modelSettings).toEqual({ provider: 'openai', model: 'gpt-4o' });
    const authority = input.executionAuthority as unknown as Record<string, unknown>;
    expect(authority.tier).toBe('l0');
    expect(authority.autoMode).toBe(false);
  });
});
