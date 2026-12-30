'use client';

// ── Chat project actions hook ────────────────────────────────────────────────
// Keeps project-scoped new-chat creation, drag/menu re-binding, and cross-surface
// `CHAT_PROJECT_CHANGED_EVENT` synchronization out of `stock-chat.tsx`.

import { useCallback, useEffect, useRef } from 'react';
import type { Conversation } from '@/lib/chat/chat-organization';
import {
  CHAT_PROJECT_CHANGED_EVENT,
  readPendingProject,
  useWorkspaceProjectsStore,
  type ChatProjectChangedDetail,
} from './store';

export interface ChatProjectActionsOptions {
  conversationsRef: { current: Conversation[] };
  saveConversations: (updated: Conversation[]) => void;
  onNewChat: () => void;
}

export function useChatProjectActions({
  conversationsRef,
  saveConversations,
  onNewChat,
}: ChatProjectActionsOptions) {
  const saveRef = useRef(saveConversations);
  saveRef.current = saveConversations;
  const newChatRef = useRef(onNewChat);
  newChatRef.current = onNewChat;

  /** Start a fresh session pre-bound to a specific workspace project (null = Default Project). */
  const handleNewChatInProject = useCallback((rootId: string | null) => {
    const store = useWorkspaceProjectsStore.getState();
    if (rootId) {
      const root = store.roots.find((r) => r.id === rootId);
      store.setPending({ rootId, path: root?.path ?? '' });
      void store.selectGlobalProject(rootId).catch(() => undefined);
    } else {
      store.setPending(null);
      void store.selectGlobalProject(null).catch(() => undefined);
    }
    newChatRef.current();
    setTimeout(() => window.dispatchEvent(new CustomEvent('be:focus-chat')), 0);
  }, []);

  /** Re-bind an existing conversation to a workspace project (null = Default Project). */
  const handleAssignConversationProject = useCallback((chatId: string, rootId: string | null) => {
    const store = useWorkspaceProjectsStore.getState();
    const rootPath = rootId ? store.roots.find((r) => r.id === rootId)?.path ?? null : null;
    const next = conversationsRef.current.map((c) =>
      c.id === chatId ? { ...c, workspaceRootId: rootId, workspacePath: rootPath } : c,
    );
    saveRef.current(next);
    void store.bindChatProject(chatId, rootId).catch(() => undefined);
  }, [conversationsRef]);

  /** Stamp pending project fields on a newly created conversation and bind durably. */
  const applyPendingProjectToNewChat = useCallback((chatId: string): Partial<Conversation> => {
    const store = useWorkspaceProjectsStore.getState();
    const pending = store.pending ?? readPendingProject();
    if (!pending) return {};
    store.setPending(null);
    void store.bindChatProject(chatId, pending.rootId).catch(() => undefined);
    return { workspaceRootId: pending.rootId, workspacePath: pending.path };
  }, []);

  // Keep the conversation list's project bindings in sync when ProjectChip (or
  // another surface) binds a conversation to a workspace project.
  useEffect(() => {
    const onProjectChanged = (event: Event) => {
      const detail = (event as CustomEvent<ChatProjectChangedDetail>).detail;
      if (!detail?.chatId) return;
      const cur = conversationsRef.current;
      const existing = cur.find((c) => c.id === detail.chatId);
      if (
        !existing ||
        ((existing.workspaceRootId ?? null) === detail.workspaceRootId &&
          (existing.workspacePath ?? null) === detail.workspacePath)
      ) {
        return;
      }
      saveRef.current(
        cur.map((c) =>
          c.id === detail.chatId
            ? { ...c, workspaceRootId: detail.workspaceRootId, workspacePath: detail.workspacePath }
            : c,
        ),
      );
    };
    window.addEventListener(CHAT_PROJECT_CHANGED_EVENT, onProjectChanged);
    return () => window.removeEventListener(CHAT_PROJECT_CHANGED_EVENT, onProjectChanged);
  }, [conversationsRef]);

  return {
    handleNewChatInProject,
    handleAssignConversationProject,
    applyPendingProjectToNewChat,
  };
}
