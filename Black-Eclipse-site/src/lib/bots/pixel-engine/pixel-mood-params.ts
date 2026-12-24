// ── Pixel mood & emote visual parameters ─────────────────────────────────────
// Visi-inspired continuous spring targets for the 3D HD Pixel rig. Pure data —
// no React, no DOM — so mood physics and investor signature emotes stay testable.

import type { GhostMood } from '../ghost-mood';
import type { PixelMotionStyle } from '../pixel-model';

export type PixelFxMode =
  | 'none'
  | 'thinking'
  | 'working'
  | 'speaking'
  | 'waiting'
  | 'happy'
  | 'sad'
  | 'dizzy'
  | 'sparkle';

export type PixelEmote = 'nod' | 'wink' | 'glint' | 'poke' | 'shake' | 'signature';

export interface PixelMoodTarget {
  /** Base 3D head orientation (radians-scale normalized -1..1). */
  yaw: number;
  pitch: number;
  roll: number;
  lift: number;
  lean: number;
  /** Independent left & right brow vertical offsets (negative = raised). */
  browL: number;
  browR: number;
  /** Eyelid openness targets (0 = closed, 1 = normal, >1 = wide). */
  lidOpen: number;
  /** Eye scale multiplier (1 = neutral, 1.15 = surprised, 0.88 = focused). */
  eyeScale: number;
  /** Resting gaze bias (-1..1). */
  gazeX: number;
  gazeY: number;
  /** Dynamic energy terms. */
  bounce: number;
  dart: number;
  tremble: number;
  popImpulse: number;
  /** Mood lighting colors (CSS rgba). */
  aura: string;
  rim: string;
  fx: PixelFxMode;
}

export const PIXEL_MOOD_TARGETS: Record<GhostMood, PixelMoodTarget> = {
  idle: {
    yaw: 0,
    pitch: 0,
    roll: 0,
    lift: 0,
    lean: 0,
    browL: 0,
    browR: 0,
    lidOpen: 1.0,
    eyeScale: 1.0,
    gazeX: 0,
    gazeY: 0,
    bounce: 0,
    dart: 0,
    tremble: 0,
    popImpulse: 0,
    aura: 'rgba(148, 163, 184, 0.12)',
    rim: 'rgba(226, 232, 240, 0.22)',
    fx: 'none',
  },
  thinking: {
    yaw: 0.24,
    pitch: -0.18,
    roll: 0.08,
    lift: 0.02,
    lean: 0.03,
    browL: -1.8, // Skeptic raised brow!
    browR: 0.4,
    lidOpen: 1.02,
    eyeScale: 1.04,
    gazeX: 0.55,
    gazeY: -0.62,
    bounce: 0,
    dart: 0.25,
    tremble: 0,
    popImpulse: 0.42,
    aura: 'rgba(139, 92, 246, 0.30)',
    rim: 'rgba(167, 139, 250, 0.55)',
    fx: 'thinking',
  },
  working: {
    yaw: 0,
    pitch: 0.10,
    roll: 0,
    lift: 0.01,
    lean: 0.05,
    browL: 0.9,
    browR: 0.9,
    lidOpen: 0.92,
    eyeScale: 1.06,
    gazeX: 0,
    gazeY: 0.12,
    bounce: 0,
    dart: 0.95,
    tremble: 0,
    popImpulse: 0.55,
    aura: 'rgba(56, 189, 248, 0.32)',
    rim: 'rgba(56, 189, 248, 0.62)',
    fx: 'working',
  },
  speaking: {
    yaw: 0,
    pitch: -0.05,
    roll: 0.03,
    lift: 0.02,
    lean: 0.045,
    browL: -0.6,
    browR: -0.6,
    lidOpen: 1.06,
    eyeScale: 1.05,
    gazeX: 0,
    gazeY: -0.06,
    bounce: 0.35,
    dart: 0,
    tremble: 0,
    popImpulse: 0.38,
    aura: 'rgba(45, 212, 191, 0.32)',
    rim: 'rgba(94, 234, 212, 0.58)',
    fx: 'speaking',
  },
  waiting: {
    yaw: -0.14,
    pitch: 0.08,
    roll: -0.05,
    lift: -0.01,
    lean: -0.015,
    browL: -0.9,
    browR: 0.2,
    lidOpen: 0.85,
    eyeScale: 0.98,
    gazeX: 0.18,
    gazeY: -0.18,
    bounce: 0,
    dart: 0.45,
    tremble: 0,
    popImpulse: -0.22,
    aura: 'rgba(250, 204, 21, 0.28)',
    rim: 'rgba(253, 224, 71, 0.50)',
    fx: 'waiting',
  },
  happy: {
    yaw: 0,
    pitch: -0.12,
    roll: 0.04,
    lift: 0.04,
    lean: 0.07,
    browL: -1.4,
    browR: -1.4,
    lidOpen: 0.68, // Duchenne happy squint!
    eyeScale: 1.12,
    gazeX: 0,
    gazeY: -0.08,
    bounce: 0.9,
    dart: 0,
    tremble: 0,
    popImpulse: 0.95,
    aura: 'rgba(74, 222, 128, 0.34)',
    rim: 'rgba(134, 239, 172, 0.65)',
    fx: 'happy',
  },
  sad: {
    yaw: -0.08,
    pitch: 0.28,
    roll: 0.09,
    lift: -0.04,
    lean: -0.04,
    browL: 1.1,
    browR: 1.1,
    lidOpen: 0.72,
    eyeScale: 0.92,
    gazeX: 0,
    gazeY: 0.55,
    bounce: 0,
    dart: 0,
    tremble: 0.18,
    popImpulse: -0.65,
    aura: 'rgba(96, 165, 250, 0.24)',
    rim: 'rgba(147, 197, 253, 0.42)',
    fx: 'sad',
  },
  skeptical: {
    yaw: 0.16,
    pitch: -0.04,
    roll: 0.11,
    lift: 0.0,
    lean: -0.01,
    browL: -2.4,
    browR: 1.0,
    lidOpen: 0.78,
    eyeScale: 0.96,
    gazeX: 0.22,
    gazeY: -0.08,
    bounce: 0,
    dart: 0.15,
    tremble: 0,
    popImpulse: 0.35,
    aura: 'rgba(245, 158, 11, 0.28)',
    rim: 'rgba(251, 191, 36, 0.55)',
    fx: 'thinking',
  },
  excited: {
    yaw: 0,
    pitch: -0.1,
    roll: -0.05,
    lift: 0.05,
    lean: 0.09,
    browL: -2.0,
    browR: -2.0,
    lidOpen: 1.14,
    eyeScale: 1.18,
    gazeX: 0,
    gazeY: -0.04,
    bounce: 1.15,
    dart: 0.25,
    tremble: 0,
    popImpulse: 1.1,
    aura: 'rgba(192, 132, 252, 0.34)',
    rim: 'rgba(216, 180, 254, 0.68)',
    fx: 'sparkle',
  },
  smug: {
    yaw: -0.18,
    pitch: -0.08,
    roll: -0.07,
    lift: 0.02,
    lean: -0.02,
    browL: -1.1,
    browR: 0.3,
    lidOpen: 0.74,
    eyeScale: 0.95,
    gazeX: 0.12,
    gazeY: 0.04,
    bounce: 0.1,
    dart: 0,
    tremble: 0,
    popImpulse: 0.45,
    aura: 'rgba(34, 211, 238, 0.26)',
    rim: 'rgba(103, 232, 249, 0.55)',
    fx: 'sparkle',
  },
  annoyed: {
    yaw: 0.06,
    pitch: 0.12,
    roll: -0.04,
    lift: -0.02,
    lean: 0.02,
    browL: 1.9,
    browR: 1.9,
    lidOpen: 0.66,
    eyeScale: 0.9,
    gazeX: -0.08,
    gazeY: 0.08,
    bounce: 0,
    dart: 0,
    tremble: 0.45,
    popImpulse: -0.5,
    aura: 'rgba(248, 113, 113, 0.30)',
    rim: 'rgba(252, 165, 165, 0.58)',
    fx: 'dizzy',
  },
  celebrating: {
    yaw: 0,
    pitch: -0.16,
    roll: 0.07,
    lift: 0.06,
    lean: 0.1,
    browL: -1.9,
    browR: -1.9,
    lidOpen: 0.62,
    eyeScale: 1.15,
    gazeX: 0,
    gazeY: -0.1,
    bounce: 1.35,
    dart: 0,
    tremble: 0,
    popImpulse: 1.25,
    aura: 'rgba(74, 222, 128, 0.40)',
    rim: 'rgba(253, 224, 71, 0.72)',
    fx: 'happy',
  },
};

export interface MotionMultipliers {
  parallax: number;
  springEnergy: number;
  idleLife: number;
  particles: boolean;
}

export const PIXEL_MOTION_MULTIPLIERS: Record<PixelMotionStyle, MotionMultipliers> = {
  calm: { parallax: 0.58, springEnergy: 0.72, idleLife: 0.55, particles: true },
  lively: { parallax: 1.0, springEnergy: 1.0, idleLife: 1.0, particles: true },
  expressive: { parallax: 1.42, springEnergy: 1.32, idleLife: 1.35, particles: true },
  minimal: { parallax: 0.25, springEnergy: 0.45, idleLife: 0.2, particles: false },
};

export interface SignatureEmoteSpec {
  label: string;
  accent: string;
  browSkew: number;
  glint: boolean;
  nod: number;
  wink: boolean;
  pop: number;
  fx: PixelFxMode;
}

/** Curated signature double-click emotes for famous investor legends. */
export function signatureEmoteForLikeness(likenessId?: string): SignatureEmoteSpec {
  switch (likenessId) {
    case 'charlie-munger':
      return { label: 'Skeptic Brow', accent: '#fbbf24', browSkew: -3.2, glint: true, nod: 0.2, wink: false, pop: 5.5, fx: 'sparkle' };
    case 'warren-buffett':
      return { label: 'Oracle Chuckle', accent: '#4ade80', browSkew: -0.8, glint: true, nod: 1.0, wink: false, pop: 8.5, fx: 'happy' };
    case 'jim-simons':
      return { label: 'Quant Signal', accent: '#38bdf8', browSkew: -1.0, glint: true, nod: 0.8, wink: false, pop: 6.0, fx: 'working' };
    case 'elon-musk':
      return { label: 'Cyber Flash', accent: '#22d3ee', browSkew: -1.6, glint: true, nod: 0.4, wink: true, pop: 9.0, fx: 'sparkle' };
    case 'cathie-wood':
      return { label: 'Innovation Spark', accent: '#c084fc', browSkew: -1.4, glint: true, nod: 0.9, wink: false, pop: 8.8, fx: 'sparkle' };
    case 'jensen-huang':
      return { label: 'Green Flare', accent: '#76b900', browSkew: -0.5, glint: true, nod: 1.0, wink: false, pop: 7.5, fx: 'working' };
    case 'jerome-powell':
      return { label: 'FOMC Nod', accent: '#a78bfa', browSkew: 0, glint: true, nod: 1.2, wink: false, pop: 4.5, fx: 'sparkle' };
    case 'christine-lagarde':
    case 'janet-yellen':
      return { label: 'Diplomatic Nod', accent: '#2dd4bf', browSkew: -0.6, glint: false, nod: 1.1, wink: false, pop: 5.0, fx: 'sparkle' };
    case 'ray-dalio':
      return { label: 'Cycle Check', accent: '#3b82f6', browSkew: -1.4, glint: false, nod: 0.9, wink: false, pop: 5.5, fx: 'thinking' };
    case 'george-soros':
      return { label: 'Reflexive Glance', accent: '#94a3b8', browSkew: -2.2, glint: true, nod: 0.3, wink: false, pop: 6.0, fx: 'sparkle' };
    case 'jamie-dimon':
      return { label: 'Fortress Nod', accent: '#ef4444', browSkew: 0.8, glint: false, nod: 1.3, wink: false, pop: 6.5, fx: 'working' };
    case 'stanley-druckenmiller':
      return { label: 'Liquidity Flash', accent: '#2563eb', browSkew: -1.2, glint: false, nod: 0.7, wink: true, pop: 8.0, fx: 'working' };
    case 'peter-lynch':
    case 'jack-bogle':
      return { label: 'Warm Chuckle', accent: '#60a5fa', browSkew: -0.5, glint: false, nod: 1.0, wink: true, pop: 7.2, fx: 'happy' };
    case 'bill-ackman':
    case 'chamath-palihapitiya':
      return { label: 'Bold Smirk', accent: '#38bdf8', browSkew: -2.0, glint: true, nod: 0.5, wink: true, pop: 8.2, fx: 'sparkle' };
    default:
      return { label: 'Cheerful Wink', accent: '#facc15', browSkew: -1.2, glint: true, nod: 0.7, wink: true, pop: 7.5, fx: 'happy' };
  }
}
