// ─── Plan mode: the composer's Auto / Plan / Off preference ──────────────────
//
// This is a PRESENTATION preference, not a grant. "on" asks the runtime to put a
// short block in front of the model telling it to lay out a concrete plan and
// wait for approval before it starts the work. "off" suppresses that nudge.
// "auto" leaves the base guidance in charge. Nothing here widens the tool
// surface, hard-blocks a call, or authorizes an effect.
//
// The value is PER SESSION: changing it in one chat/tab never changes another.
// See `scoped-mode.ts` for the storage contract.

import { createScopedMode, type ScopedModePreference } from './scoped-mode';

export type PlanMode = 'auto' | 'on' | 'off';

const MODES: readonly PlanMode[] = ['auto', 'on', 'off'];

const preference: ScopedModePreference<PlanMode> = createScopedMode<PlanMode>({
  storageKey: 'eclipse.plan-mode',
  scopesKey: 'eclipse.plan-mode.byChat',
  changeEvent: 'eclipse.plan-mode-change',
  modes: MODES,
  fallback: 'auto',
});

/** The saved mode for `scope` (a conversation id); global default when omitted. */
export function getPlanMode(scope?: string | null): PlanMode {
  return preference.get(scope);
}

/** Persist the mode for `scope` and notify every mounted control in it. */
export function setPlanMode(mode: PlanMode, scope?: string | null): void {
  preference.set(mode, scope);
}

/** Subscribe to changes in `scope` (or the global default when omitted). */
export function subscribePlanMode(
  listener: (mode: PlanMode) => void,
  scope?: string | null,
): () => void {
  return preference.subscribe(listener, scope);
}

export function nextPlanMode(mode: PlanMode): PlanMode {
  return preference.next(mode);
}

/** Copy the landing composer's choice onto a conversation that just started. */
export function adoptPlanMode(scope: string): void {
  preference.adopt(scope);
}

export function planModeLabel(mode: PlanMode): string {
  return mode === 'on' ? 'Plan' : mode === 'off' ? 'Plan off' : 'Plan auto';
}

export function planModeTitle(mode: PlanMode): string {
  if (mode === 'on') {
    return 'Plan mode: On — Eclipse lays out a plan and waits for your approval before starting the work. Click for Off.';
  }
  if (mode === 'off') {
    return 'Plan mode: Off — Eclipse acts without presenting a plan first. Click for Auto.';
  }
  return 'Plan mode: Auto — Eclipse plans first when the work is complex enough to need it. Click for On.';
}
