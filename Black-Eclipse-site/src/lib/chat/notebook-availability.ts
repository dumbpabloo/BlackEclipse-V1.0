// ── Notebook availability ───────────────────────────────────────────────────
//
// Conversation-scoped opt-in on top of the derived code-session classifier.
// A conversation becomes notebook-enabled when it has code activity OR when the
// user explicitly opens the notebook for it (chart "Edit code", the quant CTA,
// the workbench button in a code conversation). Explicit opt-ins live only for
// the current app session; the transcript remains the durable source of truth.

import { create } from 'zustand';

interface NotebookAvailabilityStore {
  /** Chats where the user explicitly opened/used the notebook this session. */
  forced: Record<string, true>;
  markEnabled: (chatId: string | null | undefined) => void;
}

export const useNotebookAvailability = create<NotebookAvailabilityStore>((set) => ({
  forced: {},
  markEnabled: (chatId) => {
    if (!chatId) return;
    set((state) => (state.forced[chatId] ? state : { forced: { ...state.forced, [chatId]: true } }));
  },
}));

export function markNotebookEnabled(chatId: string | null | undefined): void {
  useNotebookAvailability.getState().markEnabled(chatId);
}

export function useNotebookForced(chatId: string | null | undefined): boolean {
  return useNotebookAvailability((state) => (chatId ? Boolean(state.forced[chatId]) : false));
}
