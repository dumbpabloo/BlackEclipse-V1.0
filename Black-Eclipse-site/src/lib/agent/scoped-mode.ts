// ─── Scoped composer-mode preferences (Plan / Quant / Choices) ───────────────
//
// These three preferences used to be a single localStorage value, so changing
// Plan mode in one chat changed it in EVERY open chat (and every desktop tab,
// because they share one browser origin). They are per-turn presentation
// choices, so they belong to the SESSION that made the choice.
//
// This module owns the storage shape, not the vocabulary:
//   • `eclipse.<mode>`            the historical GLOBAL default (kept readable)
//   • `eclipse.<mode>.byChat`     { [scope]: value } — one entry per session
//
// `scope` is the conversation id (or the shared `__new__` slot for a chat that
// has not materialised yet). Reading falls back to `__new__` and then the
// global default, so a mode chosen on the landing composer carries into the
// conversation it starts without leaking to other conversations.

export interface ScopedModeOptions<T extends string> {
  /** Historical global key, still written when no scope is supplied. */
  storageKey: string;
  /** Per-session map key. */
  scopesKey: string;
  /** Window event dispatched on a local change. */
  changeEvent: string;
  /** The vocabulary, in cycle order. */
  modes: readonly T[];
  /** Returned when nothing is stored / storage is unavailable. */
  fallback: T;
}

export interface ScopedModePreference<T extends string> {
  get: (scope?: string | null) => T;
  set: (mode: T, scope?: string | null) => void;
  subscribe: (listener: (mode: T) => void, scope?: string | null) => () => void;
  next: (mode: T) => T;
  /**
   * Give a conversation that just materialised the mode chosen on the landing
   * composer. No-op when the conversation already has its own value.
   */
  adopt: (scope: string) => void;
}

/** The slot a brand-new, unsaved chat uses until it has a conversation id. */
export const NEW_CHAT_SCOPE = '__new__';

interface ChangeDetail<T extends string> {
  mode: T;
  scope: string | null;
}

function normalize<T extends string>(value: unknown, modes: readonly T[], fallback: T): T {
  return modes.includes(value as T) ? (value as T) : fallback;
}

function readMap<T extends string>(storage: Storage, key: string): Record<string, T> {
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, T>)
      : {};
  } catch {
    return {};
  }
}

export function createScopedMode<T extends string>(
  options: ScopedModeOptions<T>,
): ScopedModePreference<T> {
  const { storageKey, scopesKey, changeEvent, modes, fallback } = options;

  const get = (scope?: string | null): T => {
    if (typeof window === 'undefined') return fallback;
    try {
      const storage = window.localStorage;
      if (scope) {
        const map = readMap<T>(storage, scopesKey);
        if (modes.includes(map[scope])) return map[scope];
      }
      return normalize(storage.getItem(storageKey), modes, fallback);
    } catch {
      return fallback;
    }
  };

  const set = (mode: T, scope?: string | null): void => {
    if (typeof window === 'undefined') return;
    const next = normalize(mode, modes, fallback);
    try {
      const storage = window.localStorage;
      if (scope) {
        const map = readMap<T>(storage, scopesKey);
        map[scope] = next;
        storage.setItem(scopesKey, JSON.stringify(map));
      } else {
        storage.setItem(storageKey, next);
      }
    } catch {
      // A blocked localStorage must not break the composer; the control still
      // updates in memory for this mount.
    }
    window.dispatchEvent(
      new CustomEvent<ChangeDetail<T>>(changeEvent, { detail: { mode: next, scope: scope ?? null } }),
    );
  };

  const subscribe = (
    listener: (mode: T) => void,
    scope?: string | null,
  ): (() => void) => {
    if (typeof window === 'undefined') return () => undefined;
    const wanted = scope ?? null;
    const onLocal = (event: Event) => {
      const detail = (event as CustomEvent<ChangeDetail<T>>).detail;
      // A scoped control ignores a change made in another session. An
      // unscoped control keeps the historical global behaviour.
      if (scope !== undefined && (detail?.scope ?? null) !== wanted) return;
      listener(normalize(detail?.mode, modes, fallback));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey) {
        if (scope == null) listener(normalize(event.newValue, modes, fallback));
        else listener(get(scope));
        return;
      }
      if (event.key === scopesKey) listener(get(scope));
    };
    window.addEventListener(changeEvent, onLocal);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(changeEvent, onLocal);
      window.removeEventListener('storage', onStorage);
    };
  };

  const next = (mode: T): T => {
    const index = modes.indexOf(normalize(mode, modes, fallback));
    return modes[(index + 1) % modes.length];
  };

  const adopt = (scope: string): void => {
    if (typeof window === 'undefined' || !scope) return;
    try {
      const storage = window.localStorage;
      const map = readMap<T>(storage, scopesKey);
      if (modes.includes(map[scope])) return;
      const landing = map[NEW_CHAT_SCOPE];
      if (!modes.includes(landing)) return;
      map[scope] = landing;
      storage.setItem(scopesKey, JSON.stringify(map));
      window.dispatchEvent(
        new CustomEvent<ChangeDetail<T>>(changeEvent, { detail: { mode: landing, scope } }),
      );
    } catch {
      /* no storage — the landing value is only a convenience */
    }
  };

  return { get, set, subscribe, next, adopt };
}
