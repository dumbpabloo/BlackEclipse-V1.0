// ─── YOLO mode: the composer's On / Off auto-approval preference ──────────────
//
// This is NOT a grant and it is NOT "security off". When ON, the runtime still
// creates a single-use, digest-bound approval for every effectful call — but it
// auto-approves that request (`decidedBy="yolo"`) instead of pausing for the
// operator's click. Hard denials, the security floor/hardline floor, deny-class
// commands, money-guardrail typed confirmations and critical-risk approvals are
// NEVER auto-approved; those still surface a card.
//
// The value is PER SESSION: turning YOLO on in one chat never changes another.

import { createScopedMode, type ScopedModePreference } from './scoped-mode';

export type YoloMode = 'on' | 'off';

const MODES: readonly YoloMode[] = ['on', 'off'];

const preference: ScopedModePreference<YoloMode> = createScopedMode<YoloMode>({
  storageKey: 'eclipse.yolo-mode',
  scopesKey: 'eclipse.yolo-mode.byChat',
  changeEvent: 'eclipse.yolo-mode-change',
  modes: MODES,
  fallback: 'off',
});

/** The saved mode for `scope` (a conversation id); global default when omitted. */
export function getYoloMode(scope?: string | null): YoloMode {
  return preference.get(scope);
}

/** Persist the mode for `scope` and notify every mounted control in it. */
export function setYoloMode(mode: YoloMode, scope?: string | null): void {
  preference.set(mode, scope);
}

/** Subscribe to changes in `scope` (or the global default when omitted). */
export function subscribeYoloMode(
  listener: (mode: YoloMode) => void,
  scope?: string | null,
): () => void {
  return preference.subscribe(listener, scope);
}

export function nextYoloMode(mode: YoloMode): YoloMode {
  return preference.next(mode);
}

/** Copy the landing composer's choice onto a conversation that just started. */
export function adoptYoloMode(scope: string): void {
  preference.adopt(scope);
}

export function yoloModeLabel(mode: YoloMode): string {
  return mode === 'on' ? 'YOLO' : 'YOLO off';
}

export function yoloModeTitle(mode: YoloMode): string {
  if (mode === 'on') {
    return 'YOLO mode: On — Eclipse auto-approves routine single-use approvals in this chat. Hard denials, the security floor and money confirmations still require you. Click for Off.';
  }
  return 'YOLO mode: Off — Eclipse asks before effectful actions in this chat. Click for On.';
}
