// ─── Challenge stance: balanced / red_team / direct ──────────────────────────
//
// A PRESENTATION preference, not a grant and never a factual override.
// "balanced" (default) leaves the base honest-pushback rules in charge.
// "red_team" asks the runtime to verify every claim, present the strongest
// counter-case first and state falsification criteria. "direct" drops
// pleasantries and leads with the correction + evidence.
//
// Stored per session (localStorage, same scoped-mode contract as plan/choices)
// and sent to the runtime as `input.context.challengeStance`; the Python
// `challenge_stance.py` appends a compact L4 runtime-context block. The value
// is cache-key-neutral and grants nothing.

import { createScopedMode, type ScopedModePreference } from './scoped-mode';

export type ChallengeStance = 'balanced' | 'red_team' | 'direct';

export const CHALLENGE_STANCES: readonly ChallengeStance[] = ['balanced', 'red_team', 'direct'];

const preference: ScopedModePreference<ChallengeStance> = createScopedMode<ChallengeStance>({
  storageKey: 'eclipse.challenge-stance',
  scopesKey: 'eclipse.challenge-stance.byChat',
  changeEvent: 'eclipse.challenge-stance-change',
  modes: CHALLENGE_STANCES,
  fallback: 'balanced',
});

/** The saved stance for `scope` (a conversation id); global default when omitted. */
export function getChallengeStance(scope?: string | null): ChallengeStance {
  return preference.get(scope);
}

/** Persist the stance for `scope` and notify every mounted control in it. */
export function setChallengeStance(stance: ChallengeStance, scope?: string | null): void {
  preference.set(stance, scope);
}

/** Subscribe to changes in `scope` (or the global default when omitted). */
export function subscribeChallengeStance(
  listener: (stance: ChallengeStance) => void,
  scope?: string | null,
): () => void {
  return preference.subscribe(listener, scope);
}

export function nextChallengeStance(stance: ChallengeStance): ChallengeStance {
  return preference.next(stance);
}

/** Copy the landing composer's stance onto a conversation that just started. */
export function adoptChallengeStance(scope: string): void {
  preference.adopt(scope);
}

export function challengeStanceLabel(stance: ChallengeStance): string {
  if (stance === 'red_team') return 'Red team';
  if (stance === 'direct') return 'Direct';
  return 'Balanced';
}

export function challengeStanceTitle(stance: ChallengeStance): string {
  if (stance === 'red_team') {
    return 'Challenge stance: Red team — Eclipse verifies every claim, presents the strongest counter-case first and states what would change its mind.';
  }
  if (stance === 'direct') {
    return 'Challenge stance: Direct — no pleasantries; lead with the correction, evidence and what would change the conclusion.';
  }
  return 'Challenge stance: Balanced — correct wrong facts plainly and deliver requested work with explicit caveats.';
}
