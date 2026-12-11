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
    .replace(/--[a-z-]+(?:\s+[^\s-][^\s]*)?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A live step card for the goal's current turn. */
export function goalActivityMessage(
  snapshot: GoalTurnActivity,
  existing?: Message,
): Message {
  return {
    id: goalMessageId(snapshot.goalId),
    role: 'assistant',
    content:
      `**Goal · turn ${snapshot.turn}** — ` +
      (snapshot.status === 'running' ? 'working' : snapshot.status),
    status:
      snapshot.status === 'running'
        ? 'tool_running'
        : snapshot.status === 'failed'
          ? 'error'
          : 'completed',
    activities: snapshot.activities,
    // Keep what a previous poll already wrote (a quote, a late approval card).
    ...(existing?.attachments ? { attachments: existing.attachments } : {}),
  };
}

/** The same card, closed by its verdict — the steps stay visible beside it. */
export function goalVerdictMessage(line: GoalVerdictLine, existing?: Message): Message {
  return {
    id: goalMessageId(line.goalId),
    role: 'assistant',
    content: `**Goal · turn ${line.turn}** — **${line.verdict}**\n\n${line.reason}`,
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
  };
}
