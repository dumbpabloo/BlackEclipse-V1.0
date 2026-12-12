'use client';

// ── Session-aware queue drain ────────────────────────────────────────────────
// `useChatQueueDrain` owns the per-conversation list rules. The Eclipse screen
// additionally needs the same attachment preparation a typed send performs
// (flush pre-chat uploads, await in-flight pastes) before a queued turn starts.
// Keeping that wiring here leaves the at-ratchet chat shell unchanged.

import type { SessionController } from './use-session';
import { useChatQueueDrain, type ChatQueueDrainOptions } from './use-chat-queue-drain';

type SessionQueueDrainOptions = Omit<ChatQueueDrainOptions, 'beforeDispatch'> & {
  sessionController: SessionController;
};

export function useSessionQueueDrain({ sessionController, ...options }: SessionQueueDrainOptions) {
  return useChatQueueDrain({
    ...options,
    beforeDispatch: async (chatId) => {
      try {
        await sessionController.flushPending(chatId);
      } catch {
        // The session bar reports the failure; the queued turn still runs.
      }
      await sessionController.flushAttachments();
    },
  });
}
