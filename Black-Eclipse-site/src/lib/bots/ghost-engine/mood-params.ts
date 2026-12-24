// ── Ghost mood visual parameters ─────────────────────────────────────────────
// Pure data mapping Black Eclipse's `GhostMood` vocabulary into rich, vivid,
// saturated shader + spring-animation targets. No React, no DOM.

import type { GhostMood } from '../ghost-mood';

export type Rgb = readonly [number, number, number];

export interface GhostMoodTarget {
  /** 3-stop saturated gradient ramp from crown to skirt hem (linear 0..1 RGB). */
  crown: Rgb;
  mid: Rgb;
  hem: Rgb;
  /** How strongly the mood ramp overrides the ghost's custom colours (0..1). */
  moodTint: number;
  eyeWide: number;
  eyeTall: number;
  eyeSize: number;
  eyeTilt: number;
  uneven: number;
  lidTop: number;
  lidTopLean: number;
  lidBottom: number;
  lidBottomLean: number;
  glow: number;
  gazeX: number;
  gazeY: number;
  wide: number;
  tall: number;
  lift: number;
  tilt: number;
  lean: number;
  /** Flowing aurora speed & swirl. */
  flowX: number;
  flowY: number;
  swirl: number;
  fur: number;
  furPace: number;
  furLength: number;
  furUp: number;
  furRag: number;
  /** 0 = ghost, 1 = liquid orb morph (working). */
  ball: number;
  /** 0 = none, 1 = angry wisps, 2 = sad drips. */
  sproutMode: number;
  sproutAmount: number;
  bounce: number;
  dart: number;
  tremble: number;
  pop: number;
}

export const GHOST_MOOD_TARGETS: Record<GhostMood, GhostMoodTarget> = {
  idle: {
    crown: [0.43, 0.16, 0.92],
    mid: [0.76, 0.18, 0.88],
    hem: [0.06, 0.78, 0.92],
    moodTint: 0.0, // Keep the user's vivid custom palette 100% pure in idle!
    eyeWide: 1.0,
    eyeTall: 1.04,
    eyeSize: 1.02,
    eyeTilt: 0,
    uneven: 0,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 2.0,
    lidBottomLean: 0,
    glow: 1.05,
    gazeX: 0,
    gazeY: 0,
    wide: 1.0,
    tall: 1.0,
    lift: 0,
    tilt: 0,
    lean: 0,
    flowX: 0.85,
    flowY: 0.95,
    swirl: 0.65,
    fur: 0.65,
    furPace: 0.75,
    furLength: 0.62,
    furUp: 0,
    furRag: 0.9,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0,
    dart: 0,
    tremble: 0,
    pop: 0,
  },
  thinking: {
    crown: [0.56, 0.16, 0.98],
    mid: [0.12, 0.56, 0.98],
    hem: [0.06, 0.92, 0.68],
    moodTint: 0.52,
    eyeWide: 1.04,
    eyeTall: 1.12,
    eyeSize: 1.08,
    eyeTilt: -0.18,
    uneven: 0.34,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 2.0,
    lidBottomLean: 0,
    glow: 1.15,
    gazeX: 0.58,
    gazeY: 0.62,
    wide: 0.98,
    tall: 1.05,
    lift: 0.028,
    tilt: 0.17,
    lean: 0.03,
    flowX: 1.55,
    flowY: 1.1,
    swirl: 1.15,
    fur: 0.9,
    furPace: 1.25,
    furLength: 0.45,
    furUp: 0,
    furRag: 1.1,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0,
    dart: 0.25,
    tremble: 0,
    pop: 0.45,
  },
  working: {
    crown: [0.16, 0.32, 0.98],
    mid: [0.06, 0.72, 1.0],
    hem: [0.46, 0.95, 0.92],
    moodTint: 0.48,
    eyeWide: 1.08,
    eyeTall: 1.1,
    eyeSize: 1.08,
    eyeTilt: 0,
    uneven: 0,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 2.0,
    lidBottomLean: 0,
    glow: 1.32,
    gazeX: 0,
    gazeY: 0,
    wide: 1.0,
    tall: 1.0,
    lift: 0.02,
    tilt: 0,
    lean: 0.05,
    flowX: 1.45,
    flowY: 1.65,
    swirl: 1.45,
    fur: 1.15,
    furPace: 1.5,
    furLength: 0.55,
    furUp: 0,
    furRag: 1.1,
    ball: 1,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0,
    dart: 0.38,
    tremble: 0,
    pop: 0.7,
  },
  speaking: {
    crown: [0.88, 0.14, 0.72],
    mid: [0.98, 0.26, 0.48],
    hem: [1.0, 0.72, 0.08],
    moodTint: 0.46,
    eyeWide: 1.1,
    eyeTall: 1.12,
    eyeSize: 1.12,
    eyeTilt: -0.1,
    uneven: 0,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 0.82,
    lidBottomLean: 0.1,
    glow: 1.4,
    gazeX: 0,
    gazeY: 0.06,
    wide: 1.04,
    tall: 1.02,
    lift: 0.02,
    tilt: 0.05,
    lean: 0.04,
    flowX: 1.15,
    flowY: 1.85,
    swirl: 0.95,
    fur: 0.85,
    furPace: 1.25,
    furLength: 0.62,
    furUp: 1,
    furRag: 0.9,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0.42,
    dart: 0,
    tremble: 0,
    pop: 0.38,
  },
  waiting: {
    crown: [0.46, 0.36, 0.86],
    mid: [0.36, 0.56, 0.86],
    hem: [0.58, 0.76, 0.48],
    moodTint: 0.48,
    eyeWide: 1.02,
    eyeTall: 0.96,
    eyeSize: 0.98,
    eyeTilt: -0.22,
    uneven: 0.14,
    lidTop: 0.68,
    lidTopLean: -0.22,
    lidBottom: 2.0,
    lidBottomLean: 0,
    glow: 0.95,
    gazeX: 0.18,
    gazeY: 0.25,
    wide: 0.98,
    tall: 0.98,
    lift: -0.01,
    tilt: -0.08,
    lean: -0.02,
    flowX: 0.65,
    flowY: 0.55,
    swirl: 0.85,
    fur: 0.68,
    furPace: 0.75,
    furLength: 0.4,
    furUp: 0,
    furRag: 1.4,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0,
    dart: 0.55,
    tremble: 0,
    pop: -0.25,
  },
  happy: {
    crown: [0.98, 0.18, 0.58],
    mid: [1.0, 0.38, 0.14],
    hem: [1.0, 0.86, 0.08],
    moodTint: 0.66,
    eyeWide: 1.24,
    eyeTall: 1.1,
    eyeSize: 1.22,
    eyeTilt: -0.26,
    uneven: 0,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 0.14,
    lidBottomLean: 0.3,
    glow: 1.32,
    gazeX: 0,
    gazeY: 0.1,
    wide: 1.09,
    tall: 1.03,
    lift: 0.04,
    tilt: 0.06,
    lean: 0.06,
    flowX: 1.25,
    flowY: 1.8,
    swirl: 1.25,
    fur: 1.1,
    furPace: 1.55,
    furLength: 0.72,
    furUp: 1,
    furRag: 1.15,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0.95,
    dart: 0,
    tremble: 0,
    pop: 1.0,
  },
  sad: {
    crown: [0.24, 0.34, 0.72],
    mid: [0.18, 0.42, 0.68],
    hem: [0.26, 0.58, 0.78],
    moodTint: 0.68,
    eyeWide: 1.06,
    eyeTall: 0.84,
    eyeSize: 0.94,
    eyeTilt: 0.14,
    uneven: 0,
    lidTop: 0.32,
    lidTopLean: -0.38,
    lidBottom: 2.0,
    lidBottomLean: 0,
    glow: 0.85,
    gazeX: 0,
    gazeY: -0.58,
    wide: 0.96,
    tall: 0.93,
    lift: -0.055,
    tilt: 0.12,
    lean: -0.04,
    flowX: 0.25,
    flowY: -0.75,
    swirl: 0.35,
    fur: 0.35,
    furPace: 0.45,
    furLength: 0.8,
    furUp: -1,
    furRag: 0.55,
    ball: 0,
    sproutMode: 2,
    sproutAmount: 1,
    bounce: 0,
    dart: 0,
    tremble: 0.14,
    pop: -0.75,
  },
  skeptical: {
    crown: [0.92, 0.62, 0.14],
    mid: [0.78, 0.44, 0.18],
    hem: [0.58, 0.34, 0.16],
    moodTint: 0.45,
    eyeWide: 1.0,
    eyeTall: 0.78,
    eyeSize: 0.96,
    eyeTilt: 0.08,
    uneven: 0.42,
    lidTop: 0.42,
    lidTopLean: 0.22,
    lidBottom: 1.4,
    lidBottomLean: 0,
    glow: 1.02,
    gazeX: 0.22,
    gazeY: -0.06,
    wide: 1.0,
    tall: 1.0,
    lift: 0.0,
    tilt: 0.14,
    lean: -0.02,
    flowX: 0.6,
    flowY: 0.5,
    swirl: 0.55,
    fur: 0.65,
    furPace: 0.75,
    furLength: 0.85,
    furUp: 0.2,
    furRag: 0.65,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0,
    dart: 0.2,
    tremble: 0,
    pop: 0.35,
  },
  excited: {
    crown: [0.75, 0.42, 0.98],
    mid: [0.96, 0.32, 0.72],
    hem: [0.22, 0.82, 0.96],
    moodTint: 0.55,
    eyeWide: 1.18,
    eyeTall: 1.22,
    eyeSize: 1.28,
    eyeTilt: -0.18,
    uneven: 0,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 0.6,
    lidBottomLean: 0.2,
    glow: 1.48,
    gazeX: 0,
    gazeY: 0.12,
    wide: 1.12,
    tall: 1.06,
    lift: 0.06,
    tilt: -0.06,
    lean: 0.09,
    flowX: 1.65,
    flowY: 2.1,
    swirl: 1.6,
    fur: 1.35,
    furPace: 1.9,
    furLength: 0.68,
    furUp: 1,
    furRag: 1.25,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 1.25,
    dart: 0.2,
    tremble: 0,
    pop: 1.15,
  },
  smug: {
    crown: [0.16, 0.76, 0.88],
    mid: [0.28, 0.46, 0.92],
    hem: [0.46, 0.28, 0.88],
    moodTint: 0.42,
    eyeWide: 1.02,
    eyeTall: 0.72,
    eyeSize: 0.98,
    eyeTilt: -0.12,
    uneven: 0.28,
    lidTop: 0.48,
    lidTopLean: -0.14,
    lidBottom: 0.4,
    lidBottomLean: 0.16,
    glow: 1.16,
    gazeX: 0.18,
    gazeY: 0.04,
    wide: 1.04,
    tall: 1.0,
    lift: 0.02,
    tilt: -0.1,
    lean: -0.03,
    flowX: 0.75,
    flowY: 0.8,
    swirl: 0.95,
    fur: 0.72,
    furPace: 0.9,
    furLength: 0.8,
    furUp: 0.4,
    furRag: 0.75,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0.15,
    dart: 0,
    tremble: 0,
    pop: 0.48,
  },
  annoyed: {
    crown: [0.92, 0.28, 0.34],
    mid: [0.84, 0.22, 0.28],
    hem: [0.64, 0.16, 0.32],
    moodTint: 0.62,
    eyeWide: 0.96,
    eyeTall: 0.68,
    eyeSize: 0.92,
    eyeTilt: 0.22,
    uneven: 0.12,
    lidTop: 0.28,
    lidTopLean: 0.42,
    lidBottom: 1.6,
    lidBottomLean: 0,
    glow: 1.08,
    gazeX: -0.08,
    gazeY: 0.04,
    wide: 0.98,
    tall: 0.95,
    lift: -0.02,
    tilt: -0.05,
    lean: 0.03,
    flowX: 0.4,
    flowY: -0.25,
    swirl: 0.75,
    fur: 1.15,
    furPace: 1.6,
    furLength: 0.76,
    furUp: 0.8,
    furRag: 1.35,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 0,
    dart: 0,
    tremble: 0.45,
    pop: -0.55,
  },
  celebrating: {
    crown: [0.24, 0.88, 0.56],
    mid: [0.98, 0.82, 0.18],
    hem: [0.22, 0.78, 0.98],
    moodTint: 0.58,
    eyeWide: 1.15,
    eyeTall: 1.12,
    eyeSize: 1.24,
    eyeTilt: -0.3,
    uneven: 0,
    lidTop: 2.0,
    lidTopLean: 0,
    lidBottom: 0.1,
    lidBottomLean: 0.35,
    glow: 1.52,
    gazeX: 0,
    gazeY: 0.14,
    wide: 1.14,
    tall: 1.08,
    lift: 0.07,
    tilt: 0.08,
    lean: 0.1,
    flowX: 1.8,
    flowY: 2.2,
    swirl: 1.75,
    fur: 1.4,
    furPace: 1.95,
    furLength: 0.65,
    furUp: 1,
    furRag: 1.3,
    ball: 0,
    sproutMode: 0,
    sproutAmount: 0,
    bounce: 1.4,
    dart: 0,
    tremble: 0,
    pop: 1.3,
  },
};

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0.43, 0.16, 0.92];
  const n = Number.parseInt(clean, 16);
  if (!Number.isFinite(n)) return [0.43, 0.16, 0.92];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function mixRgb(a: Rgb, b: Rgb, t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * c, a[1] + (b[1] - a[1]) * c, a[2] + (b[2] - a[2]) * c];
}

/** Rotate an RGB colour round the colour wheel (same YIQ math as visi). */
export function turnHue(c: Rgb, degrees: number): [number, number, number] {
  if (!degrees) return [c[0], c[1], c[2]];
  const [r, g, b] = c;
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const i = 0.596 * r - 0.274 * g - 0.322 * b;
  const q = 0.211 * r - 0.523 * g + 0.312 * b;
  const a = (degrees * Math.PI) / 180;
  const i2 = Math.cos(a) * i - Math.sin(a) * q;
  const q2 = Math.sin(a) * i + Math.cos(a) * q;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return [
    clamp(y + 0.956 * i2 + 0.621 * q2),
    clamp(y - 0.272 * i2 - 0.647 * q2),
    clamp(y - 1.106 * i2 + 1.703 * q2),
  ];
}

/** Gently boost saturation so even custom hex picks stay punchy and luminous. */
function boostSaturation(c: Rgb, factor: number): [number, number, number] {
  const lum = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  return [
    Math.max(0, Math.min(1, lum + (c[0] - lum) * factor)),
    Math.max(0, Math.min(1, lum + (c[1] - lum) * factor)),
    Math.max(0, Math.min(1, lum + (c[2] - lum) * factor)),
  ];
}

export interface GhostColorTransforms {
  saturation?: number;
  hueShift?: number;
  tintColor?: string;
  tintStrength?: number;
}

/** Blend a mood's vivid ramp with the ghost's custom 3-stop identity colours
 *  and optional visi-style saturation / hue-wheel turn / tint transforms. */
export function resolveGhostRamp(
  mood: GhostMood,
  bodyHex: string,
  accentHex: string,
  midHex?: string,
  transforms?: GhostColorTransforms,
): { crown: [number, number, number]; mid: [number, number, number]; hem: [number, number, number] } {
  const target = GHOST_MOOD_TARGETS[mood];
  const sat = transforms?.saturation ?? 1.18;
  const hue = transforms?.hueShift ?? 0;
  const tintStrength = transforms?.tintStrength ?? 0;
  const tintRgb = tintStrength > 0 && transforms?.tintColor ? hexToRgb(transforms.tintColor) : null;

  const apply = (c: Rgb): [number, number, number] => {
    let out = boostSaturation(c, sat);
    if (hue) out = turnHue(out, hue);
    if (tintRgb) out = mixRgb(out, tintRgb, tintStrength);
    return out;
  };

  const body = hexToRgb(bodyHex);
  const accent = hexToRgb(accentHex);
  const mid = midHex ? hexToRgb(midHex) : mixRgb(body, accent, 0.52);
  const t = target.moodTint;
  return {
    crown: apply(mixRgb(body, target.crown, t)),
    mid: apply(mixRgb(mid, target.mid, t)),
    hem: apply(mixRgb(accent, target.hem, t)),
  };
}

/** 3D PAD resting mood cube (inverse-distance weighting, POWER=4, matching visi). */
const PAD_ARCHETYPES: ReadonlyArray<{
  p: number;
  a: number;
  d: number;
  eyeSize: number;
  lidTop: number;
  lidTopLean: number;
  lidBottom: number;
  lidBottomLean: number;
  tilt: number;
  flowMul: number;
  floatMul: number;
  bounce: number;
}> = [
  // neutral
  { p: 0, a: 0, d: 0, eyeSize: 1.0, lidTop: 2.0, lidTopLean: 0, lidBottom: 2.0, lidBottomLean: 0, tilt: 0, flowMul: 1.0, floatMul: 1.0, bounce: 0 },
  // calm
  { p: 0.7, a: -1, d: 0.4, eyeSize: 0.96, lidTop: 1.45, lidTopLean: 0, lidBottom: 2.0, lidBottomLean: 0, tilt: 0.02, flowMul: 0.75, floatMul: 0.8, bounce: 0 },
  // warm
  { p: 0.5, a: 0.1, d: 0.25, eyeSize: 1.08, lidTop: 2.0, lidTopLean: 0, lidBottom: 0.45, lidBottomLean: 0.16, tilt: 0.06, flowMul: 1.05, floatMul: 1.0, bounce: 0.12 },
  // curious
  { p: 1, a: 1, d: -1, eyeSize: 1.12, lidTop: 2.0, lidTopLean: 0, lidBottom: 2.0, lidBottomLean: 0, tilt: 0.18, flowMul: 1.4, floatMul: 1.25, bounce: 0.15 },
  // delighted
  { p: 1, a: 1, d: 1, eyeSize: 1.2, lidTop: 2.0, lidTopLean: 0, lidBottom: 0.15, lidBottomLean: 0.25, tilt: 0.05, flowMul: 1.6, floatMul: 1.3, bounce: 0.6 },
  // sleepy / deflated
  { p: -1, a: -1, d: -1, eyeSize: 0.9, lidTop: 0.42, lidTopLean: -0.32, lidBottom: 2.0, lidBottomLean: 0, tilt: 0.1, flowMul: 0.45, floatMul: 0.6, bounce: 0 },
  // stern / angry
  { p: -1, a: 1, d: 1, eyeSize: 1.1, lidTop: 0.45, lidTopLean: 0.36, lidBottom: 2.0, lidBottomLean: 0, tilt: -0.04, flowMul: 1.65, floatMul: 1.2, bounce: 0 },
];

export interface PadOffsets {
  eyeSize: number;
  lidTop: number;
  lidTopLean: number;
  lidBottom: number;
  lidBottomLean: number;
  tilt: number;
  flowMul: number;
  floatMul: number;
  bounce: number;
}

export function padBlend(pleasure: number, arousal: number, dominance: number): PadOffsets {
  let sumW = 0;
  const out: PadOffsets = {
    eyeSize: 0, lidTop: 0, lidTopLean: 0, lidBottom: 0, lidBottomLean: 0,
    tilt: 0, flowMul: 0, floatMul: 0, bounce: 0,
  };
  for (const pt of PAD_ARCHETYPES) {
    const dist = Math.hypot(pleasure - pt.p, arousal - pt.a, dominance - pt.d);
    if (dist < 1e-4) {
      return {
        eyeSize: pt.eyeSize, lidTop: pt.lidTop, lidTopLean: pt.lidTopLean,
        lidBottom: pt.lidBottom, lidBottomLean: pt.lidBottomLean,
        tilt: pt.tilt, flowMul: pt.flowMul, floatMul: pt.floatMul, bounce: pt.bounce,
      };
    }
    const w = 1 / Math.pow(dist, 4);
    sumW += w;
    out.eyeSize += pt.eyeSize * w;
    out.lidTop += pt.lidTop * w;
    out.lidTopLean += pt.lidTopLean * w;
    out.lidBottom += pt.lidBottom * w;
    out.lidBottomLean += pt.lidBottomLean * w;
    out.tilt += pt.tilt * w;
    out.flowMul += pt.flowMul * w;
    out.floatMul += pt.floatMul * w;
    out.bounce += pt.bounce * w;
  }
  const inv = 1 / Math.max(sumW, 1e-6);
  out.eyeSize *= inv;
  out.lidTop *= inv;
  out.lidTopLean *= inv;
  out.lidBottom *= inv;
  out.lidBottomLean *= inv;
  out.tilt *= inv;
  out.flowMul *= inv;
  out.floatMul *= inv;
  out.bounce *= inv;
  return out;
}
