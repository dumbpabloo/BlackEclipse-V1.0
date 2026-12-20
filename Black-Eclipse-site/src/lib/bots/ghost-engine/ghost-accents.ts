// ── Ghost multi-beat Accent, Follow-Through & Speech engine ──────────────────
// Inspired by `visi`'s `accents.ts` & `follow-through.ts`:
//   - Anticipation -> Stroke -> Overshoot -> Settle keyframed spring accents
//   - 10 expressive gestures (soft-nod, hard-nod, up-nod, tilt, shake, glance,
//     hop, wink, double-take, spin)
//   - Follow-through spring that sloshes internal aurora colours behind head moves
//   - 3-layer speech cadence ("babble"): syllable shimmer (6 Hz), word pitch nod
//     (2.2 Hz), and alternating phrase tilts (0.9 Hz with 0.5s breaths)
// No React, no DOM.

import type { GhostGesture } from '../ghost';

export interface AccentOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  lift: number;
  sway: number;
  gazeX: number;
  gazeY: number;
  pop: number;
  sloshX: number;
  sloshY: number;
  wink: boolean;
  sparkle: number;
  speechFlow: number;
}

interface ActiveAccent {
  kind: GhostGesture;
  age: number;
  duration: number;
}

export interface GhostAccentState {
  active: ActiveAccent | null;
  followX: number;
  followXV: number;
  followY: number;
  followYV: number;
  lastHeadX: number;
  lastHeadY: number;
  /** Speech babble state */
  phrasePhase: number;
  phraseDir: number;
  phraseAmp: number;
  wordNod: number;
  wordNodV: number;
  /** Dizzy timer (rapid-poke combo) */
  dizzy: number;
  /** Petting glow (0..1) */
  pet: number;
  /** Burst sparkle timer (0..1) */
  sparkle: number;
}

export function createAccentState(): GhostAccentState {
  return {
    active: null,
    followX: 0,
    followXV: 0,
    followY: 0,
    followYV: 0,
    lastHeadX: 0,
    lastHeadY: 0,
    phrasePhase: 0,
    phraseDir: 1,
    phraseAmp: 0,
    wordNod: 0,
    wordNodV: 0,
    dizzy: 0,
    pet: 0,
    sparkle: 0,
  };
}

const DURATIONS: Record<GhostGesture, number> = {
  nod: 0.62,
  'soft-nod': 0.62,
  'hard-nod': 0.72,
  'up-nod': 0.70,
  tilt: 0.85,
  shake: 0.78,
  glance: 0.80,
  hop: 0.74,
  wink: 0.45,
  'double-take': 0.92,
  spin: 0.95,
};

export function triggerGhostAccent(state: GhostAccentState, kind: GhostGesture): void {
  state.active = { kind, age: 0, duration: DURATIONS[kind] ?? 0.7 };
  if (kind === 'hop' || kind === 'spin' || kind === 'up-nod') {
    state.sparkle = Math.max(state.sparkle, 0.9);
  }
}

function stepSpring(
  val: number,
  vel: number,
  target: number,
  hz: number,
  damping: number,
  dt: number,
): [number, number] {
  const w = 2 * Math.PI * hz;
  const nv = (vel + w * w * (target - val) * dt) / (1 + 2 * damping * w * dt);
  return [val + nv * dt, nv];
}

/** Step active accent, follow-through aurora slosh, dizzy/pet decay, and 3-layer speech. */
export function stepGhostAccents(
  state: GhostAccentState,
  dt: number,
  clock: number,
  speaking: boolean,
  headX: number,
  headY: number,
): AccentOffsets {
  const out: AccentOffsets = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    lift: 0,
    sway: 0,
    gazeX: 0,
    gazeY: 0,
    pop: 0,
    sloshX: 0,
    sloshY: 0,
    wink: false,
    sparkle: 0,
    speechFlow: 0,
  };

  // Multi-beat accent keyframes (anticipation -> stroke -> overshoot -> settle)
  if (state.active) {
    state.active.age += dt;
    const { kind, age, duration } = state.active;
    const u = Math.min(1, age / duration);
    const env = Math.sin(u * Math.PI);

    switch (kind) {
      case 'nod':
      case 'soft-nod':
        // gentle lift anticipation then soft downward dip
        out.pitch = -0.14 * Math.sin(u * Math.PI * 2) * env;
        out.lift = -0.032 * Math.sin(u * Math.PI * 2) * env;
        out.pop = -0.06 * env;
        break;
      case 'hard-nod': {
        // bigger lift anticipation -> forceful downward stroke -> rebound
        const s = u < 0.25 ? -0.35 * Math.sin((u / 0.25) * Math.PI * 0.5) : Math.sin(((u - 0.25) / 0.75) * Math.PI * 1.45) * (1 - u * 0.35);
        out.pitch = -0.34 * s;
        out.lift = -0.055 * s;
        out.pop = -0.14 * Math.max(0, s);
        break;
      }
      case 'up-nod': {
        const s = u < 0.22 ? -0.25 * Math.sin((u / 0.22) * Math.PI * 0.5) : Math.sin(((u - 0.22) / 0.78) * Math.PI);
        out.pitch = 0.28 * s;
        out.lift = 0.055 * s;
        out.roll = 0.1 * s;
        out.gazeY = 0.45 * s;
        out.pop = 0.12 * s;
        break;
      }
      case 'tilt':
        out.roll = 0.34 * Math.sin(u * Math.PI);
        out.yaw = 0.14 * Math.sin(u * Math.PI);
        out.gazeX = 0.25 * Math.sin(u * Math.PI);
        break;
      case 'shake':
        out.yaw = 0.42 * Math.sin(u * Math.PI * 4) * (1 - u * 0.4);
        out.sway = 0.032 * Math.sin(u * Math.PI * 4) * env;
        out.gazeX = 0.35 * Math.sin(u * Math.PI * 4) * env;
        break;
      case 'glance':
        out.gazeX = 0.95 * Math.sin(u * Math.PI);
        out.yaw = 0.32 * Math.sin(u * Math.PI);
        out.roll = -0.08 * Math.sin(u * Math.PI);
        break;
      case 'hop':
        out.lift = Math.abs(Math.sin(u * Math.PI * 2)) * 0.095 * (1 - u * 0.25);
        out.pop = Math.sin(u * Math.PI * 2.5) * 0.14;
        out.roll = 0.08 * Math.sin(u * Math.PI * 2);
        break;
      case 'wink':
        out.wink = u > 0.12 && u < 0.85;
        out.roll = 0.12 * env;
        out.pop = 0.08 * env;
        break;
      case 'double-take': {
        const s = u < 0.35 ? Math.sin((u / 0.35) * Math.PI) : -Math.sin(((u - 0.35) / 0.65) * Math.PI);
        out.yaw = 0.52 * s;
        out.gazeX = 0.78 * s;
        out.pop = u > 0.35 && u < 0.65 ? 0.16 : 0;
        break;
      }
      case 'spin':
        out.yaw = u * Math.PI * 2;
        out.lift = Math.sin(u * Math.PI) * 0.065;
        out.pop = 0.12 * Math.sin(u * Math.PI);
        break;
    }

    if (age >= duration) state.active = null;
  }

  // 3-layer speech cadence (syllables 6 Hz, word pitch nods 2.2 Hz, phrase tilt 0.9 Hz)
  if (speaking) {
    state.phrasePhase += dt;
    const cycle = state.phrasePhase % 2.9;
    const inPhrase = cycle < 2.25;
    if (cycle < dt * 1.2) state.phraseDir = -state.phraseDir;
    const targetPhrase = inPhrase ? 1 : 0;
    state.phraseAmp += (targetPhrase - state.phraseAmp) * Math.min(1, dt * 4);
    const syl = inPhrase ? 0.5 + 0.5 * Math.sin(clock * 14.5) * (0.65 + 0.35 * Math.sin(clock * 4.3)) : 0;
    [state.wordNod, state.wordNodV] = stepSpring(state.wordNod, state.wordNodV, syl * 0.09, 2.2, 0.58, dt);
    out.pitch -= state.wordNod;
    out.roll += state.phraseDir * 0.075 * state.phraseAmp;
    out.lift += 0.014 * state.phraseAmp;
    out.speechFlow = syl * 1.45;
  } else {
    state.phraseAmp *= Math.exp(-dt * 5);
    [state.wordNod, state.wordNodV] = stepSpring(state.wordNod, state.wordNodV, 0, 2.2, 0.8, dt);
  }

  // Liquid aurora follow-through spring chases head velocity
  const velX = (headX + out.yaw - state.lastHeadX) / Math.max(dt, 0.008);
  const velY = (headY + out.pitch - state.lastHeadY) / Math.max(dt, 0.008);
  state.lastHeadX = headX + out.yaw;
  state.lastHeadY = headY + out.pitch;
  [state.followX, state.followXV] = stepSpring(state.followX, state.followXV, Math.max(-2, Math.min(2, velX * 0.14)), 2.0, 0.48, dt);
  [state.followY, state.followYV] = stepSpring(state.followY, state.followYV, Math.max(-2, Math.min(2, velY * 0.14)), 2.0, 0.48, dt);
  out.sloshX = state.followX;
  out.sloshY = state.followY;

  // Dizzy & sparkle decay
  state.dizzy = Math.max(0, state.dizzy - dt * 0.36);
  state.sparkle = Math.max(0, state.sparkle - dt * 1.25);
  state.pet = Math.max(0, state.pet - dt * 0.85);
  out.sparkle = state.sparkle;

  return out;
}
