// Client-side persistence for the chat composer draft.
//
// Desktop tabs unmount the inactive tab's ChatPane, so the composer's in-memory
// `query` state was lost on every tab switch. Persist the draft per pane id
// (the stable tab identity) so returning to a tab — or reloading the app —
// restores exactly what the user was writing.

export const CHAT_DRAFT_PREFIX = 'be_chat_draft_v1:';

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function chatDraftKey(paneId: string): string {
  return `${CHAT_DRAFT_PREFIX}${paneId}`;
}

export function readChatDraft(paneId: string, storage: Storage | null = defaultStorage()): string {
  if (!paneId || !storage) return '';
  try {
    return storage.getItem(chatDraftKey(paneId)) ?? '';
  } catch {
    return '';
  }
}

export function writeChatDraft(
  paneId: string,
  text: string,
  storage: Storage | null = defaultStorage(),
): void {
  if (!paneId || !storage) return;
  try {
    if (text) storage.setItem(chatDraftKey(paneId), text);
    else storage.removeItem(chatDraftKey(paneId));
  } catch {
    // Quota / private mode — the in-memory draft still works for this mount.
  }
}
