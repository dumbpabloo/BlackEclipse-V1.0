'use client';

// ── Per-conversation queue drain ─────────────────────────────────────────────
// A queued prompt belongs to the conversation that queued it. The drain picks
// the first prompt whose OWN conversation is idle, so a queue in chat A keeps
// moving while the user watches chat B. Extracted from the at-ratchet chat shell.

import { useEffect, useRef } from 'react';
import type { Message } from '@/types/chat';
import { runManager } from '@/lib/agent/run-manager';
import type { MessageQueue } from './use-message-queue';
import { takeNextFor } from './queue-store';
import { turnTextForHarness } from './quote';

export interface ChatQueueDrainOptions {
  messageQueue: MessageQueue;
  addMessageToChat: (targetId: string | null, message: Message) => string;
  dispatchTurn: (chatId: string, userText: string, message: Message) => Promise<void>;
  /**
   * Runs after the atomic take and before dispatch. The host uses it to flush
   * pre-chat uploads and in-flight attachment uploads so the queued turn sees
   * the same documents a typed send would have seen.
   */
  beforeDispatch?: (chatId: string) => Promise<void>;
  /** True when a delegated (@-mentioned) turn owns the runtime slot. */
  blocked: () => boolean;
  /** False while the persisted transcript list is still hydrating. */
  conversationExists?: (chatId: string) => boolean;
  /** Re-run the drain when this changes (run start/finish or queue contents). */
  revision: unknown;
}

export function useChatQueueDrain(options: ChatQueueDrainOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const drainingRef = useRef(false);
  const drainRef = useRef<() => void>(() => undefined);
  // Conversations whose queued prompt has been taken and is being prepared /
  // dispatched. Keyed by conversation so DIFFERENT conversations can drain
  // independently while the same one is never double-started.
  const startingChatsRef = useRef<Set<string>>(new Set());

  const runDrain = async (): Promise<void> => {
    const o = optionsRef.current;
    if (drainingRef.current || o.blocked()) return;
    const next = o.messageQueue.items.find(
      (item) => {
        const key = item.chatId ?? '__default__';
        return (
          !startingChatsRef.current.has(key) &&
          !runManager.isBusy(item.chatId ?? null) &&
          !o.messageQueue.paused(item.chatId) &&
          // A persisted prompt for a chat whose transcript has not hydrated yet
          // must wait; otherwise boot resume would create a duplicate chat.
          (!item.chatId || !o.conversationExists || o.conversationExists(item.chatId))
        );
      },
    );
    if (!next) return;
    drainingRef.current = true;
    // Atomic across tabs: exactly one tab takes this prompt.
    const queueKey = next.chatId ?? '__default__';
    const taken = await takeNextFor(queueKey);
    if (!taken) {
      drainingRef.current = false;
      return; // another tab took it; the store subscription re-runs us
    }
    startingChatsRef.current.add(queueKey);
    drainingRef.current = false;
    const userMsg: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: taken.text,
      ...(taken.quote ? { quote: taken.quote } : {}),
    };
    const chatId = o.addMessageToChat(taken.chatId ?? null, userMsg);
    const run = async () => {
      try {
        await o.beforeDispatch?.(chatId);
      } catch {
        // A failed flush must not strand the queue; the run proceeds and the
        // missing document is reported by the session bar, not swallowed here.
      }
      await o.dispatchTurn(chatId, turnTextForHarness(userMsg), userMsg);
    };
    void run().finally(() => {
      startingChatsRef.current.delete(queueKey);
      drainRef.current();
    });
    // Another idle conversation's queued prompt may start in parallel; one
    // slow chat must not block every other conversation's queue.
    drainRef.current();
  };

  drainRef.current = () => {
    void runDrain();
  };

  useEffect(() => {
    drainRef.current();
  }, [options.messageQueue.items, options.revision]);

  // The revision string only changes when the ACTIVE conversation's run flips.
  // A background run finishing, or `isBusy()` clearing a tick after that flip,
  // would otherwise leave a queued prompt stranded with no later trigger. Run
  // lifecycle events re-arm the drain so the queue always resumes.
  useEffect(() => {
    const off = runManager.subscribeLifecycle(() => drainRef.current());
    return () => {
      off();
    };
  }, []);

  return drainRef;
}
