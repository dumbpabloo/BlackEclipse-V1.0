// ─── Choices mode: the composer's Auto / Choices / Off preference ────────────
//
// This is a PRESENTATION preference, not a grant. "on" asks the runtime to put a
// short block in front of the model telling it to use the existing `clarify` tool
// (one question, 2–4 clickable options) before it starts an ambiguous turn. "off"
// suppresses that nudge. "auto" leaves the base act-don't-ask guidance in charge.
// Nothing here widens the tool surface or authorizes an effect.
//
// The value is PER SESSION: changing it in one chat/tab never changes another.

import { createScopedMode, type ScopedModePreference } from './scoped-mode';

export type ChoicesMode = 'auto' | 'on' | 'off';

const MODES: readonly ChoicesMode[] = ['auto', 'on', 'off'];

const preference: ScopedModePreference<ChoicesMode> = createScopedMode<ChoicesMode>({
  storageKey: 'eclipse.choices-mode',
  scopesKey: 'eclipse.choices-mode.byChat',
  changeEvent: 'eclipse.choices-mode-change',
  modes: MODES,
  fallback: 'auto',
});

/** The saved mode for `scope` (a conversation id); global default when omitted. */
export function getChoicesMode(scope?: string | null): ChoicesMode {
  return preference.get(scope);
}

/** Persist the mode for `scope` and notify every mounted control in it. */
export function setChoicesMode(mode: ChoicesMode, scope?: string | null): void {
  preference.set(mode, scope);
}

/** Subscribe to changes in `scope` (or the global default when omitted). */
export function subscribeChoicesMode(
  listener: (mode: ChoicesMode) => void,
  scope?: string | null,
): () => void {
  return preference.subscribe(listener, scope);
}

export function nextChoicesMode(mode: ChoicesMode): ChoicesMode {
  return preference.next(mode);
}

/** Copy the landing composer's choice onto a conversation that just started. */
export function adoptChoicesMode(scope: string): void {
  preference.adopt(scope);
}

export function choicesModeLabel(mode: ChoicesMode): string {
  return mode === 'on' ? 'Choices' : mode === 'off' ? 'Choices off' : 'Choices auto';
}

export function choicesModeTitle(mode: ChoicesMode): string {
  if (mode === 'on') {
    return 'Choices mode: On — Eclipse asks one short question with clickable options when a request is ambiguous. Click for Off.';
  }
  if (mode === 'off') {
    return 'Choices mode: Off — Eclipse acts on its best interpretation. Click for Auto.';
  }
  return 'Choices mode: Auto — Eclipse asks only when the choice genuinely changes what it will produce. Click for On.';
}
