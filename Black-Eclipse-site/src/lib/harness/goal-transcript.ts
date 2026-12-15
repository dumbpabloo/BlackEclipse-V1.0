// ── Goal transcript ───────────────────────────────────────────────────────────
// ONE chat message per goal, not one per turn. The card is created when the
// goal starts, rewritten with the live turn's activity, and finalised with the
// verdict — so a 10-turn goal is one card, not ten bubbles.
//
// Pure builders (no React, no fetch) so the wording and the status mapping are
// unit-testable; `stock-chat.tsx` only stores the result.

import type { Message } from '@/types/chat';

import type { GoalTurnActivity, GoalVerdictLine } from './use-goal-verdict-watch';

/** The goal's single message id. Stable for the life of the goal. */
export function goalMessageId(goalId: string): string {
  return `goal-${goalId}`;
}

/**
 * Old per-turn identity, kept as a thin alias so any persisted transcript or
 * caller still resolves to the single goal card.
 */
export function goalTurnMessageId(goalId: string, _turn: number): string {
  return goalMessageId(goalId);
}

/** The card created the moment `/goal` succeeds (before the first activity). */
export function goalStartMessage(goalId: string, objective: string): Message {
  return {
    id: goalMessageId(goalId),
    role: 'assistant',
    content: `**Goal** — starting\n\n${objective}`,
    status: 'tool_running',
    activities: [],
  };
}

/**
 * The objective inside a `/goal …` prompt, without the command or its flags.
 * The card must show WHAT the goal is, not the syntax that started it.
 */
export function goalObjectiveFromPrompt(text: string): string {
  return text
    .replace(/^\s*\/goal\b/i, '')
    // Boolean flags take no value and must not eat the following objective word.
    .replace(/--parallel\b/gi, ' ')
    // Value flags: --flag "quoted value", --flag 'quoted value', --flag=val, or --flag val.
    .replace(/--[a-z-]+(?:=(?:"[^"]*"|'[^']*'|\S+)|\s+(?:"[^"]*"|'[^']*'|[^\s-][^\s]*))?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A live step card for the goal's current turn. */
export function goalActivityMessage(
  snapshot: GoalTurnActivity,
  existing?: Message,
): Message {
  const failed = snapshot.status === 'failed';
  const error = failed && snapshot.error ? snapshot.error : undefined;
  // A goal turn's fan-out is part of what the card shows. Keep a previously
  // rendered one when this poll's trace has none (a transient read miss must
  // not erase the agents the user is watching).
  const delegations =
    snapshot.delegations && snapshot.delegations.length
      ? snapshot.delegations
      : existing?.delegations;
  return {
    id: goalMessageId(snapshot.goalId),
    role: 'assistant',
    content:
      `**Goal · turn ${snapshot.turn}** — ` +
      (snapshot.status === 'running' ? 'working' : snapshot.status) +
      (error ? `\n\n${error}` : ''),
    status:
      snapshot.status === 'running'
        ? 'tool_running'
        : failed
          ? 'error'
          : 'completed',
    activities: snapshot.activities,
    ...(delegations && delegations.length ? { delegations } : {}),
    // A real failure stays a first-class error card: the reason is visible even
    // when the run stopped before its first tool call.
    ...(error ? { error: { code: 'GOAL_TURN_FAILED', message: error } } : {}),
    // Keep what a previous poll already wrote (a quote, a late approval card).
    ...(existing?.attachments ? { attachments: existing.attachments } : {}),
  };
}

/** The turn number a goal card currently shows, or null for a start card. */
export function goalMessageTurn(content: string | undefined): number | null {
  const match = /\bturn (\d+)\b/i.exec(content ?? '');
  return match ? Number(match[1]) : null;
}

/** Whether a card has been closed by a verdict (not just by live activity). */
export function isGoalVerdictMessage(message?: Message): boolean {
  // `goalVerdictMessage` is the only writer that bolds the verdict after the
  // em dash: "**Goal · turn 3** — **continue**".
  return Boolean(message && /—\s*\*\*/.test(message.content));
}

/** The same card, closed by its verdict — the steps stay visible beside it. */
export function goalVerdictMessage(line: GoalVerdictLine, existing?: Message): Message {
  return {
    id: goalMessageId(line.goalId),
    role: 'assistant',
    content:
      `**Goal · turn ${line.turn}** — **${line.verdict}**\n\n${line.reason}` +
      goalOutputSection(line),
    // `continue` keeps the loop alive and the next turn's activity updates the
    // card. `wait` parks the goal, so it shows as waiting (not spinning). Only
    // `done` is terminal; only `blocked` is an error.
    status:
      line.verdict === 'done'
        ? 'completed'
        : line.verdict === 'blocked'
          ? 'error'
          : line.verdict === 'wait'
            ? 'queued'
            : 'tool_running',
    ...(existing?.activities ? { activities: existing.activities } : {}),
    // The verdict closes the turn, not the fan-out: the rows (and their honest
    // dropped-claim count) stay visible beside it.
    ...(existing?.delegations ? { delegations: existing.delegations } : {}),
  };
}

/**
 * How much of a turn's answer the card shows inline. The full answer stays on
 * the run (and in the report artifact when one was written); a chat message
 * must never become an unbounded blob.
 */
export const GOAL_CARD_OUTPUT_CHARS = 12_000;

/**
 * The goal's actual output under the verdict line.
 *
 * A verdict alone ("continue: gate failed") tells the user nothing about the
 * work. The answer is the product, so it is rendered here — bounded, with the
 * durable report linked when the runtime wrote one.
 */
export function goalOutputSection(line: GoalVerdictLine): string {
  const text = (line.output ?? '').trim();
  const artifact = line.reportArtifact ?? null;
  const link = artifact?.artifactId
    ? `\n\n[Full report](/api/artifacts/${encodeURIComponent(artifact.artifactId)}/download)` +
      (artifact.truncated ? ' (partial — the answer was cut off)' : '')
    : '';
  if (!text) return link;
  const clipped = text.length > GOAL_CARD_OUTPUT_CHARS;
  const body = clipped
    ? `${text.slice(0, GOAL_CARD_OUTPUT_CHARS).trimEnd()}\n\n… (showing the first ${GOAL_CARD_OUTPUT_CHARS.toLocaleString()} characters)`
    : text;
  const cut = line.truncated ? '\n\n_The answer was cut off by the provider._' : '';
  return `\n\n---\n\n${body}${cut}${link}`;
}
