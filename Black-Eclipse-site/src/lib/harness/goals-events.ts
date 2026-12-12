// ── Goal change notifications ────────────────────────────────────────────────
// The goal strip reads the front door's list endpoint, while a `/goal` command
// and a background turn both mutate the goal elsewhere. Without a signal the
// strip only learns about a new goal on its next poll, which used to be up to
// 30s — long enough for "I started a goal and nothing appeared".
//
// This is a browser-only notification, not a data path: the strip still reads
// the runtime, which remains authoritative. It just refreshes immediately.

export const GOALS_CHANGED_EVENT = 'be:goals-changed';

/** Tell any mounted goal strip to re-read the front door right away. */
export function notifyGoalsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(GOALS_CHANGED_EVENT));
  }
}

/** Subscribe to goal mutations; returns the unsubscribe function. */
export function onGoalsChanged(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(GOALS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(GOALS_CHANGED_EVENT, listener);
}
