import { describe, expect, it } from 'vitest';

import type { AutomationView } from '@/lib/harness/clients/automation-client';
import { exportBot, importBotInput, serializeBot } from './transfer';

function view(): AutomationView {
  return {
    id: 'auto_1',
    name: 'Morning brief',
    description: 'Brief me',
    state: 'active',
    version: 3,
    tags: ['bot'],
    trigger: {
      type: 'webhook',
      cron: null,
      intervalSeconds: null,
      runAt: null,
      eventType: null,
      eventFilter: {},
      condition: null,
      webhookSecret: 'super-secret',
      timezone: 'UTC',
      startAt: null,
      endAt: null,
    },
    action: {
      type: 'run_agent',
      objective: 'Brief me',
      agentId: 'eclipse-agent',
      workflowId: null,
      workflowInput: {},
      toolName: null,
      toolArgs: {},
      taskTitle: null,
      skillId: null,
      skillVersion: null,
      workspaceRoot: null,
      autonomy: null,
      notificationTemplate: null,
      credentialRef: 'vault:key',
      config: {},
    },
    execution: { misfire: 'run_once', catchUpMax: 1, maxRuntimeS: 1200, timeoutS: null },
    retry: { maxAttempts: 2, jitter: true },
    concurrency: { onConflict: 'skip_if_running', maxConcurrentRuns: 1 },
    limits: { maxRuntimeS: null, maxTokens: null, maxCost: null, maxToolCalls: null, maxRetries: null },
    permissions: { allowed: [], denied: [], requiresApproval: false, approvalScope: null },
    delivery: { onSuccess: true, onFailure: true, onApprovalRequired: true, onConditionTriggered: true, onTimeout: true, adapter: 'in_app', title: null, destination: null, targets: [] },
    executionAuthority: { tier: 'l0', modes: [], symbols: [] },
    condition: null,
    nextRunAt: null,
    lastRunAt: null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
  } as unknown as AutomationView;
}

type LooseRecord = Record<string, unknown>;
type LooseConfig = Record<string, unknown> & {
  modelSettings?: Record<string, unknown>;
  session?: Record<string, unknown>;
};

describe('bot export/import', () => {
  it('never exports the webhook token or a credential reference', () => {
    const document = exportBot(view());
    expect(document.bot.trigger.webhookSecret).toBeUndefined();
    expect(document.bot.action.credentialRef).toBeUndefined();
    expect(serializeBot(view())).not.toContain('super-secret');
  });

  it('imports as a draft and strips secrets again', () => {
    const input = importBotInput(exportBot(view()));
    expect(input.state).toBe('draft');
    expect((input.trigger as Record<string, unknown>).webhookSecret).toBeUndefined();
    expect(input.name).toBe('Morning brief');
  });

  it('refuses a foreign document', () => {
    expect(() => importBotInput({ format: 'something.else', version: 1 })).toThrow(/Eclipse bot export/);
  });
});

describe('trading authority never travels in an export/import', () => {
  function tradingView(): AutomationView {
    const base = view() as unknown as Record<string, unknown>;
    return {
      ...base,
      action: {
        ...(base.action as Record<string, unknown>),
        type: 'run_agent',
        config: {
          mode: 'live',
          trialId: 'live_old',
          connectionId: 'brk_live',
          consent: { kind: 'standing', modes: ['live'], phrase: 'MANDATE LIVE MT5 live' },
          consentPhrase: 'MANDATE LIVE MT5 live',
          modelSettings: { provider: 'openai', model: 'gpt-4o' },
          session: { timezone: 'UTC', start: '08:00', end: '20:00', weekdays: [1, 2] },
        },
      },
      executionAuthority: {
        tier: 'l2', appetite: 'aggressive', autoMode: true, autoRenew: true,
        maxMarginPerOrder: 5000,
      },
    } as unknown as AutomationView;
  }

  it('strips trial, consent, connection, tier and auto-mode from the exported file', () => {
    const document = exportBot(tradingView());
    const action = document.bot.action as unknown as LooseRecord & { config?: LooseConfig };
    const authority = document.bot.executionAuthority as unknown as LooseRecord;
    const config = action.config ?? {};
    expect(config.mode).toBe('shadow');
    expect(config.dryRun).toBe(true);
    expect(config.trialId).toBeUndefined();
    expect(config.consent).toBeUndefined();
    expect(config.connectionId).toBeUndefined();
    expect(authority.tier).toBe('l0');
    expect(authority.autoMode).toBe(false);
    const text = serializeBot(tradingView());
    expect(text).not.toContain('live_old');
    expect(text).not.toContain('MANDATE LIVE');
    expect(text).not.toContain('"tier": "l2"');
    // Risk preferences and the bot's non-authority config still travel.
    expect(config.modelSettings).toEqual({ provider: 'openai', model: 'gpt-4o' });
    expect(config.session?.['timezone']).toBe('UTC');
    expect(authority.maxMarginPerOrder).toBe(5000);
  });

  it('sanitizes a hand-edited import document too', () => {
    const raw = exportBot(view());
    const bot = raw.bot as unknown as LooseRecord;
    bot.action = {
      type: 'run_strategy',
      objective: 'trade',
      config: {
        strategyId: 's1', strategyVersion: '1.0.0', symbols: ['EURUSD'],
        mode: 'demo', connectionId: 'brk_demo', trialId: 'live_x',
        consent: { kind: 'standing', modes: ['demo'], phrase: 'MANDATE DEMO MT5 demo' },
      },
    };
    bot.executionAuthority = { tier: 'l2', autoMode: true, maxMarginPerOrder: 500 };
    const input = importBotInput(raw);
    const action = input.action as unknown as LooseRecord & { config?: LooseConfig };
    const authority = input.executionAuthority as unknown as LooseRecord;
    const config = action.config ?? {};
    expect(input.state).toBe('draft');
    expect(config.strategyId).toBe('s1');
    expect(config.mode).toBe('shadow');
    expect(config.trialId).toBeUndefined();
    expect(config.consent).toBeUndefined();
    expect(authority.tier).toBe('l0');
    expect(authority.autoMode).toBe(false);
  });
});
