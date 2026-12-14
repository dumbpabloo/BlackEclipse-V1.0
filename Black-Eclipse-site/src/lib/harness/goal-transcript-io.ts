// ── Goal transcript IO ────────────────────────────────────────────────────────
// The two `useGoalWatch` sinks, kept out of the chat shell so its size ratchet
// holds. Pure wiring: the caller owns the conversation lookup and the write.

import type { Message } from '@/types/chat';

import { goalActivityMessage, goalMessageTurn, goalTurnMessageId, goalVerdictMessage, isGoalVerdictMessage } from './goal-transcript';
import type { GoalTurnActivity, GoalVerdictLine } from './use-goal-verdict-watch';

export interface GoalTranscriptTarget {
  /** The conversation currently on screen; sinks skip when it is null. */
  chatId: () => string | null;
  /** Find a message in that conversation by id. */
  find: (chatId: string, id: string) => Message | undefined;
  /** Replace the message when it exists, otherwise append it. */
  write: (chatId: string, message: Message, persist: boolean) => void;
}

/** Live turn steps: rewrite the goal's single card in place. */
export function goalActivitySink(
  target: GoalTranscriptTarget,
): (snapshot: GoalTurnActivity) => void {
  return (snapshot) => {
    const chatId = target.chatId();
    if (!chatId) return;
    const existing = target.find(chatId, goalTurnMessageId(snapshot.goalId, snapshot.turn));
    // A verdict or a terminal failure already closed this turn; a late step
    // must not reopen it (which used to erase the verdict reason with a blank
    // "failed" card). A NEWER turn may still replace the card.
    const closed =
      existing?.status === 'completed' ||
      existing?.status === 'error' ||
      isGoalVerdictMessage(existing);
    const closedTurn = existing ? goalMessageTurn(existing.content) : null;
    if (closed && (closedTurn == null || snapshot.turn <= closedTurn)) {
      // A turn can finish between two polls: the verdict lands first, then the
      // only activity snapshot carries the fan-out. Keep the closed card's
      // verdict text, but attach the agents the user never got to see.
      if (
        existing &&
        snapshot.delegations?.length &&
        !existing.delegations?.length
      ) {
        target.write(
          chatId,
          { ...existing, delegations: snapshot.delegations },
          true,
        );
      }
      return;
    }
    target.write(chatId, goalActivityMessage(snapshot, existing), true);
  };
}

/** Verdicts: finalise the same card. */
export function goalVerdictSink(
  target: GoalTranscriptTarget,
): (line: GoalVerdictLine) => void {
  return (line) => {
    const chatId = target.chatId();
    if (!chatId) return;
    const existing = target.find(chatId, goalTurnMessageId(line.goalId, line.turn));
    target.write(chatId, goalVerdictMessage(line, existing), true);
  };
}
