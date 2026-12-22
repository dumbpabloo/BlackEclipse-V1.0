// Window event so a `/research` command refreshes every mounted ResearchBar
// immediately instead of waiting for the next poll. Server state stays authoritative.

const EVENT = "be:research-changed";

export function notifyResearchChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(EVENT));
}

export function onResearchChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
