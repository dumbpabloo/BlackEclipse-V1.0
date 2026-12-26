// ── Trading Team starter pack ────────────────────────────────────────────────
// A full trading desk as real Eclipse bots, plus one shared "Trading Team" room.
// The pipeline is ordinary automations: a scheduled scanner wakes a research
// analyst, which wakes the risk manager, which wakes the position sizer, which
// wakes the execution coordinator. Around that chain run the profit manager,
// the performance auditor, the RSL improvement engineer and the daily digest.
//
// Every bot is a normal `run_agent` automation the operator can pause, edit or
// delete. Nothing is fabricated and no bot may submit an order: the execution
// coordinator only creates `order_preview` proposals for the operator's
// confirmation (or an armed trading bot's own mandate).

'use client';

import { useCallback, useState } from 'react';
import {
  createAutomation,
  listAutomations,
  type AutomationView,
  type CreateAutomationInput,
} from '@/lib/harness/clients/automation-browser';
import { useBotsStore } from '@/lib/bots/bots-store';
import { useBotGroupsStore } from '@/lib/bots/groups-store';
import { localTimezone } from '@/lib/bots/state';
import { cloneArchetypePersonality, type PersonalityArchetypeId } from '@/lib/bots/personality';

/** The shared group room that holds the whole team. */
export const TRADING_TEAM_GROUP_NAME = 'Trading Team';

export type TradingTeamBotKey =
  | 'setup-scout'
  | 'research-analyst'
  | 'risk-manager'
  | 'position-sizer'
  | 'execution-coordinator'
  | 'profit-manager'
  | 'performance-auditor'
  | 'rsl-engineer'
  | 'daily-digest';

export interface TradingTeamBotSpec {
  key: TradingTeamBotKey;
  name: string;
  /** One-line description shown under the bot name. */
  description: string;
  objective: string;
  archetypeId: PersonalityArchetypeId;
  /** Five-field cron when this bot runs on a schedule. Omit for event-driven seats. */
  cron?: string;
  /** Wakes on the completed run of this upstream seat instead of a schedule. */
  after?: TradingTeamBotKey;
}

const COMMON_RULES =
  'Use only retrieved data and always cite the source and as-of date/time. ' +
  'If a figure is unavailable, write UNAVAILABLE — never estimate or fabricate. ' +
  'Prefer JDdS first, then configured providers, then official web sources. ' +
  'You are one seat of the Trading Team: read the latest real run output of the ' +
  'named upstream bot with bot_list/bot_history/bot_inspect_run (and read_tool_output) ' +
  'before acting, and record your own conclusion as your final output so the next ' +
  'seat can read it. If the upstream output is missing, stale or says nothing to do, ' +
  'say so plainly and stop.';

function readUpstream(name: string, fallback: string): string {
  return (
    `First find the bot named "${name}" with bot_list, read its most recent completed ` +
    `run with bot_history and bot_inspect_run (or read_tool_output on its run id), and ` +
    `base your work only on that recorded output. ${fallback}`
  );
}

/** The nine trading-team bots, in pipeline order. Pure data; safe to test. */
export function tradingTeamPack(): TradingTeamBotSpec[] {
  return [
    {
      key: 'setup-scout',
      name: 'Setup Scout',
      description: 'Scheduled scan for actionable trade setups across your watchlist and liquid leaders.',
      objective:
        'Scan the user’s watchlist and the most liquid market leaders for actionable trade ' +
        'setups (breakout, pullback, momentum continuation, or mean-reversion). For each ' +
        'candidate give: symbol, side (long/short), setup type, the exact trigger level, ' +
        'invalidation/stop level, first target, expected holding horizon, the evidence ' +
        '(price levels, volume, trend/indicator readings with source and as-of), and one ' +
        'sentence on why it matters now. Rank the candidates and cap the list at five; if ' +
        'nothing qualifies, write NO_SETUPS and stop. Do not size positions, do not place ' +
        'or preview orders, and never invent a quote. ' + COMMON_RULES,
      archetypeId: 'hyper-quant',
      cron: '30 8 * * 1-5',
    },
    {
      key: 'research-analyst',
      name: 'Research Analyst',
      description: 'Verifies Setup Scout candidates with fundamentals, news and catalysts.',
      objective:
        readUpstream(
          'Setup Scout',
          'For every candidate setup, verify the thesis with fundamentals, recent news, ' +
            'catalysts and sector context. Flag contradictions, earnings dates or events that ' +
            'could invalidate the setup, and state a conviction (high/medium/low) with the ' +
            'evidence behind it. Drop candidates whose thesis cannot be supported by data. ' +
            'Return a short verified shortlist for the Risk Manager; if the scout found ' +
            'nothing, write NOTHING_TO_DO and stop.',
        ) + ' Do not size positions or propose orders. ' + COMMON_RULES,
      archetypeId: 'forensic-auditor',
      after: 'setup-scout',
    },
    {
      key: 'risk-manager',
      name: 'Risk Manager',
      description: 'Approves or vetoes each verified setup against portfolio exposure and drawdown.',
      objective:
        readUpstream(
          'Research Analyst',
          'Review the verified shortlist against the current portfolio (portfolio_get and ' +
            'related read tools), open exposure, concentration/correlation, current drawdown ' +
            'and the existing risk limits. For each candidate decide APPROVE or VETO and cite ' +
            'the exact limit or reason. State the risk budget available for approved names ' +
            '(maximum loss per trade and total open risk) for the Position Sizer. You may ' +
            'always say VETO or "no new risk". You never change limits, never trade and never ' +
            'place an order; if there are no candidates, write NOTHING_TO_DO and stop.',
        ) + ' ' + COMMON_RULES,
      archetypeId: 'ruthless-risk',
      after: 'research-analyst',
    },
    {
      key: 'position-sizer',
      name: 'Position Sizer',
      description: 'Sizes each risk-approved trade: units, stop distance, R:R and max loss.',
      objective:
        readUpstream(
          'Risk Manager',
          'For each APPROVED candidate compute an exact, auditable position size from the ' +
            'account equity/size, the risk budget the Risk Manager stated, the entry/trigger ' +
            'and the stop: risk amount = equity × risk % (default at most 1% unless the ' +
            'operator configured another limit); units = risk amount ÷ |entry − stop|; ' +
            'notional = units × entry; also report stop distance, R:R to the first target, ' +
            'max loss in account currency, and margin required where known. Respect any ' +
            'tighter Risk Manager cap. If equity, entry or stop is missing, write ' +
            'UNAVAILABLE for that name — never guess. Return a sized-order sheet for the ' +
            'Execution Coordinator; if there are no approved names, write NOTHING_TO_DO and stop.',
        ) + ' Do not preview or submit orders. ' + COMMON_RULES,
      archetypeId: 'deadpan-minimalist',
      after: 'risk-manager',
    },
    {
      key: 'execution-coordinator',
      name: 'Execution Coordinator',
      description: 'Turns sized orders into order_preview approval cards for the operator.',
      objective:
        readUpstream(
          'Position Sizer',
          'For each fully specified sized order that passed every check, call order_preview ' +
            'with the exact instrument, side, volume/units, entry, stop and target so Eclipse ' +
            'shows the operator an approval card. State clearly that each preview is a ' +
            'PROPOSAL awaiting the operator’s confirmation and that no order has been placed. ' +
            'If a sized order is missing a required field or order_preview refuses it, report ' +
            'the exact refusal and create nothing. NEVER call order_submit, never claim an ' +
            'order was filled, and never widen a risk limit. If there is nothing sized, write ' +
            'NOTHING_TO_DO and stop.',
        ) + ' ' + COMMON_RULES,
      archetypeId: 'floor-trader',
      after: 'position-sizer',
    },
    {
      key: 'profit-manager',
      name: 'Profit Manager',
      description: 'Manages open positions: P&L, stops, targets, partial exits and trailing plans.',
      objective:
        'Review the open positions and recent fills (portfolio_get, broker positions/orders when ' +
        'a broker connection is configured, and the Trading Team’s latest sized trades). For ' +
        'each open position report unrealized P&L, distance to stop and target, and whether ' +
        'the original thesis still holds. Where action is warranted, propose a concrete plan ' +
        '(take partial profit, trail the stop to a stated level, exit) and create an ' +
        'order_preview approval card for it — never call order_submit and never claim an ' +
        'execution. If there are no open positions, say so plainly. ' + COMMON_RULES,
      archetypeId: 'macro-strategist',
      cron: '0 9,11,13,15 * * 1-5',
    },
    {
      key: 'performance-auditor',
      name: 'Performance Auditor',
      description: 'Daily post-close review of closed trades, plan adherence and strategy health.',
      objective:
        'After the close, review the day’s closed trades from the Journal (journal_trades) and ' +
        'the Trading Team’s recorded runs. Use trading_team_journal_review (or ' +
        'trading_team_review with the real rows and an approved baseline) to get the health ' +
        'verdict, sample size, metrics and inefficiency owner; default to KEEP unless the ' +
        'evidence is statistically degraded. Separately name any PLAN/EXECUTION mistakes ' +
        '(no stop, oversized, moved stop, revenge trade) using the trade-learning checks. ' +
        'Summarise realised P&L, win rate where computable, and lessons for the RSL ' +
        'Improvement Engineer and Daily Digest. Never invent a metric or change a strategy. ' +
        COMMON_RULES,
      archetypeId: 'forensic-auditor',
      cron: '30 17 * * 1-5',
    },
    {
      key: 'rsl-engineer',
      name: 'RSL Improvement Engineer',
      description: 'Weekly evidence-based improvement proposal for the team, strategy and skills.',
      objective:
        readUpstream(
          'Performance Auditor',
          'Decide whether there is enough evidence for exactly ONE bounded improvement ' +
            '(to the team instructions, a skill/prompt, or a strategy candidate). For a strategy ' +
            'change use trading_team_create_candidate to save a new immutable candidate ' +
            'version; for a skill or process change describe the patch and route it through ' +
            'the existing learning/RSL review. Include the hypothesis, expected benefit, ' +
            'acceptance checks, rollback and the evidence (run ids/rows). If evidence is ' +
            'thin, healthy or inconclusive, write KEEP: no change is warranted and stop. ' +
            'Never apply a change yourself, never approve it, and never trade.',
        ) + ' ' + COMMON_RULES,
      archetypeId: 'hyper-quant',
      cron: '0 18 * * 5',
    },
    {
      key: 'daily-digest',
      name: 'Daily Digest',
      description: 'End-of-day summary of setups, risk decisions, orders awaiting confirmation, P&L and improvements.',
      objective:
        'Produce the team’s concise end-of-day digest for the operator. Read today’s latest ' +
        'completed runs for: Setup Scout, Research Analyst, Risk Manager, Position Sizer, ' +
        'Execution Coordinator, Profit Manager, Performance Auditor and RSL Improvement ' +
        'Engineer (bot_list → bot_history → bot_inspect_run). Report: setups found and ' +
        'verified, approvals and vetoes, sized orders and any order_preview cards awaiting ' +
        'the operator, open positions and P&L, the performance verdict and plan-adherence ' +
        'notes, the improvement proposal (or KEEP), and the next actions. Cite the run id and ' +
        'as-of for each section; mark any section with no run today as UNAVAILABLE. Keep it ' +
        'scannable — do not repeat raw transcripts. Never invent numbers or claim an order ' +
        'was executed. ' + COMMON_RULES,
      archetypeId: 'deadpan-minimalist',
      cron: '0 18 * * 1-5',
    },
  ];
}

export interface TradingTeamSeedResult {
  groupId: string | null;
  created: number;
  reused: number;
}

function teamTrigger(
  spec: TradingTeamBotSpec,
  timezone: string,
  ids: Map<TradingTeamBotKey, string>,
): CreateAutomationInput['trigger'] {
  if (spec.after) {
    const upstream = ids.get(spec.after);
    if (!upstream) {
      throw new Error(`Cannot wire ${spec.name}: upstream seat ${spec.after} was not created.`);
    }
    return {
      type: 'event',
      eventType: 'automation.completed',
      eventFilter: { automationId: upstream },
      timezone,
    };
  }
  return { type: 'cron', cron: spec.cron, timezone };
}

/**
 * Create any missing team bots (matched by name, so re-running never duplicates),
 * wire the event chain to the real upstream ids, and ensure the shared group room
 * holds every seat. Returns the group id.
 */
export async function seedTradingTeamPack(
  existing: AutomationView[],
): Promise<TradingTeamSeedResult> {
  const pack = tradingTeamPack();
  const timezone = localTimezone();
  // Prefer the server list so a click before the store hydrates cannot duplicate
  // seats; fall back to the caller's snapshot if the read fails.
  const fresh = await listAutomations().catch(() => existing);
  const universe = fresh.length > 0 ? fresh : existing;
  const byName = new Map(universe.map((b) => [b.name.trim().toLowerCase(), b]));
  const ids = new Map<TradingTeamBotKey, string>();

  // Resolve existing bots first so a re-run reuses them (and their ids) instead
  // of creating side-by-side duplicates.
  for (const spec of pack) {
    const found = byName.get(spec.name.trim().toLowerCase());
    if (found) ids.set(spec.key, found.id);
  }

  let created = 0;
  let reused = 0;
  for (const spec of pack) {
    if (ids.has(spec.key)) {
      reused += 1;
      continue;
    }
    const bot = await createAutomation({
      name: spec.name,
      description: spec.description,
      state: 'active',
      trigger: teamTrigger(spec, timezone, ids),
      action: {
        type: 'run_agent',
        objective: spec.objective,
        agentId: 'eclipse-agent',
        config: { personality: cloneArchetypePersonality(spec.archetypeId) },
      },
      tags: ['bot', 'trading-team'],
    });
    ids.set(spec.key, bot.id);
    created += 1;
  }

  const memberIds = pack
    .map((spec) => ids.get(spec.key))
    .filter((id): id is string => Boolean(id));

  const groupStore = useBotGroupsStore.getState();
  const existingGroup = groupStore.groups.find(
    (g) => g.name.trim().toLowerCase() === TRADING_TEAM_GROUP_NAME.toLowerCase(),
  );
  if (!existingGroup) {
    const group = groupStore.createGroup({ name: TRADING_TEAM_GROUP_NAME, memberIds });
    return { groupId: group.id, created, reused };
  }
  // Repair an existing room: keep live members and make sure every seat is in.
  const known = new Set([...universe.map((b) => b.id), ...memberIds]);
  const merged = [...new Set([
    ...existingGroup.memberIds.filter((id) => known.has(id)),
    ...memberIds,
  ])];
  groupStore.setMembers(existingGroup.id, merged);
  return { groupId: existingGroup.id, created, reused };
}

/** UI hook: seed the team, refresh the bot list and open the shared room. */
export function useSeedTradingTeamPack() {
  const hydrate = useBotsStore((s) => s.hydrate);
  const selectGroup = useBotsStore((s) => s.selectGroup);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seed = useCallback(async () => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      const { groupId } = await seedTradingTeamPack(useBotsStore.getState().bots);
      await hydrate();
      if (groupId) selectGroup(groupId);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the trading team.');
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, hydrate, selectGroup]);

  return { seed, busy, error };
}
