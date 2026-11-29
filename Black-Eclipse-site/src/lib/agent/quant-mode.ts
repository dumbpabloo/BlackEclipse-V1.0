// ─── Quant mode: the composer's Auto / Quant / Off preference ────────────────
//
// This is a PRESENTATION preference, not a grant. The runtime's deterministic
// classifier still decides what a turn is; "on" only opts that turn into the
// quant protocol, and "off" only suppresses it. The server validates the value
// and the Python quant layer grants nothing it did not already have.
//
// The value is PER SESSION: changing it in one chat/tab never changes another.

import { createScopedMode, type ScopedModePreference } from './scoped-mode';

export type QuantMode = 'auto' | 'on' | 'off';

const MODES: readonly QuantMode[] = ['auto', 'on', 'off'];

const preference: ScopedModePreference<QuantMode> = createScopedMode<QuantMode>({
  storageKey: 'eclipse.quant-mode',
  scopesKey: 'eclipse.quant-mode.byChat',
  changeEvent: 'eclipse.quant-mode-change',
  modes: MODES,
  fallback: 'auto',
});

/** The saved mode for `scope` (a conversation id); global default when omitted. */
export function getQuantMode(scope?: string | null): QuantMode {
  return preference.get(scope);
}

/** Persist the mode for `scope` and notify every mounted control in it. */
export function setQuantMode(mode: QuantMode, scope?: string | null): void {
  preference.set(mode, scope);
}

/** Subscribe to changes in `scope` (or the global default when omitted). */
export function subscribeQuantMode(
  listener: (mode: QuantMode) => void,
  scope?: string | null,
): () => void {
  return preference.subscribe(listener, scope);
}

export function nextQuantMode(mode: QuantMode): QuantMode {
  return preference.next(mode);
}

/** Copy the landing composer's choice onto a conversation that just started. */
export function adoptQuantMode(scope: string): void {
  preference.adopt(scope);
}

export function quantModeLabel(mode: QuantMode): string {
  return mode === 'on' ? 'Quant' : mode === 'off' ? 'Quant off' : 'Quant auto';
}

export function quantModeTitle(mode: QuantMode): string {
  if (mode === 'on') {
    return 'Quant mode: On — every run gets the quant protocol. Click for Off.';
  }
  if (mode === 'off') {
    return 'Quant mode: Off — the quant protocol is never added. Click for Auto.';
  }
  return 'Quant mode: Auto — the runtime classifier decides when quant methods help. Click for On.';
}
