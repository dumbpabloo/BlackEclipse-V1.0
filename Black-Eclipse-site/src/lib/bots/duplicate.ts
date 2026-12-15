// Duplicate a bot's configuration as a new PAUSED draft so it can be reviewed
// before it ever runs. Shared by the Bots workspace header and the sidebar's
// per-bot menu.

import {
  createAutomation,
  type AutomationView,
  type CreateAutomationInput,
} from '@/lib/harness/clients/automation-browser';
import { duplicateDeskConfig } from '@/lib/bots/desk';
import { sanitizeExecutionAuthority, sanitizeTradingAction } from '@/lib/bots/transfer';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Pure create payload for a duplicate: all behaviour fields survive, while
 *  per-bot market authority (trial, consent, tier, live mode) is stripped. */
export function duplicateBotInput(bot: AutomationView): CreateAutomationInput {
  const deskConfig = duplicateDeskConfig(bot);
  const action = clone(bot.action as unknown as Record<string, unknown>);
  if (deskConfig) action.config = deskConfig;
  sanitizeTradingAction(action);
  const authority = sanitizeExecutionAuthority(
    clone((bot.executionAuthority ?? {}) as unknown as Record<string, unknown>),
  );
  return {
    name: `${bot.name} copy`,
    description: bot.description ?? bot.action.objective ?? undefined,
    state: 'paused',
    trigger: {
      type: bot.trigger.type,
      cron: bot.trigger.cron,
      intervalSeconds: bot.trigger.intervalSeconds,
      runAt: bot.trigger.runAt,
      timezone: bot.trigger.timezone,
      // Carry the non-timed trigger fields too, so duplicating an event/condition
      // bot does not silently downgrade it to an event type with no target.
      eventType: bot.trigger.eventType,
      eventFilter: bot.trigger.eventFilter,
      condition: bot.trigger.condition,
      startAt: bot.trigger.startAt,
      endAt: bot.trigger.endAt,
    },
    condition: bot.condition ?? undefined,
    action,
    execution: { ...bot.execution },
    retry: { ...bot.retry },
    concurrency: { ...bot.concurrency },
    limits: { ...bot.limits },
    permissions: { ...bot.permissions },
    delivery: { ...bot.delivery },
    executionAuthority: authority,
    tags: [...bot.tags.filter((x) => x !== 'bot'), 'bot'],
  } as CreateAutomationInput;
}

export async function duplicateBot(bot: AutomationView): Promise<AutomationView> {
  return createAutomation(duplicateBotInput(bot));
}
