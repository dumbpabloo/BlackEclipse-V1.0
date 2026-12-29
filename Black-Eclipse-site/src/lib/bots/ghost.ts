// ── Ghost avatar model ───────────────────────────────────────────────────────
// Every bot gets a face. Instead of a random blob of shapes, a bot's identity is
// a *ghost*: a small, hand-authored parametric SVG character. This module owns
// the model (a plain, serializable spec), the closed option counts the
// customizer renders, and the deterministic randomizer that gives a new bot a
// repeatable face.
//
// The spec is pure data — no React, no colors assumptions beyond hex strings —
// so it round-trips through JSON and can be persisted or sent over the wire.

/** One-shot gesture / accent animations inspired by visi. */
export type GhostGesture =
  | 'soft-nod'
  | 'hard-nod'
  | 'up-nod'
  | 'tilt'
  | 'shake'
  | 'glance'
  | 'hop'
  | 'wink'
  | 'double-take'
  | 'spin'
  | 'nod'; // backwards-compat alias for soft-nod

/** Continuous studio sliders (all optional, safely clamped with defaults). */
export interface GhostTuning {
  // Shape
  widthScale: number;      // 0.75..1.25
  heightScale: number;     // 0.75..1.25
  skirtFlare: number;      // 0.0..1.8 (multiplier)
  waveCount: number;       // 2..5
  waveDepth: number;       // 0.2..1.8 (multiplier)
  // Face
  eyeMode: 'glossy' | 'luminous';
  eyeSize: number;         // 0.65..1.45
  eyeSpacing: number;      // 0.7..1.35
  eyeTilt: number;         // -0.4..0.4 rad
  blushIntensity: number;  // 0.0..1.0
  // Color
  hueShift: number;        // -180..180 deg
  saturation: number;      // 0.5..1.8
  tintColor: string;       // #rrggbb
  tintStrength: number;    // 0.0..0.75
  auraGlow: number;        // 0.0..1.8
  // Motion & FX
  flowSpeed: number;       // 0.2..2.5
  swirl: number;           // 0.0..2.0
  spikiness: number;       // 0.0..1.8
  auroraIntensity: number; // 0.0..2.0
  rimIridescence: number;  // 0.0..2.0
  floatSpeed: number;      // 0.2..2.2
  floatHeight: number;     // 0.0..2.0
  gloss: number;           // 0.0..2.0
  orbSize: number;         // 0.75..1.25
  // Personality (PAD resting mood)
  pleasure: number;        // -1..1
  arousal: number;         // -1..1
  dominance: number;       // -1..1
  followPointer: boolean;
  orbWhileWorking: boolean;
}

export const DEFAULT_GHOST_TUNING: GhostTuning = {
  widthScale: 1.0,
  heightScale: 1.0,
  skirtFlare: 1.0,
  waveCount: 3,
  waveDepth: 1.0,
  eyeMode: 'glossy',
  eyeSize: 1.0,
  eyeSpacing: 1.0,
  eyeTilt: 0,
  blushIntensity: 0.42,
  hueShift: 0,
  saturation: 1.18,
  tintColor: '#6d28d9',
  tintStrength: 0,
  auraGlow: 1.0,
  flowSpeed: 1.0,
  swirl: 1.0,
  spikiness: 1.0,
  auroraIntensity: 1.25,
  rimIridescence: 1.0,
  floatSpeed: 1.0,
  floatHeight: 1.0,
  gloss: 1.0,
  orbSize: 1.0,
  pleasure: 0,
  arousal: 0,
  dominance: 0,
  followPointer: true,
  orbWhileWorking: true,
};

/** A bot's face: which authored option to draw, plus colours and optional tuning. */
export interface GhostSpec {
  /** Body silhouette (0..GHOST_VARIANT_COUNT-1). */
  variant: number;
  /** Eye style (0..GHOST_EYE_COUNT-1). */
  eyes: number;
  /** Mouth / expression (0..GHOST_MOUTH_COUNT-1). */
  mouth: number;
  /** Head accessory (0..GHOST_ACCESSORY_COUNT-1); 0 is "none". */
  accessory: number;
  /** Body pattern (0..GHOST_PATTERN_COUNT-1); 0 is "smooth aurora". */
  pattern: number;
  /** Ghost crown / primary color (hex). */
  bodyColor: string;
  /** Ghost hem / secondary accent color (hex). */
  accentColor: string;
  /** Optional middle core color (hex) for rich 3-stop aurora gradients. */
  midColor?: string;
  /** Optional fine-grained visi-style studio sliders. */
  tuning?: Partial<GhostTuning>;
}

export const GHOST_VARIANT_COUNT = 4;
export const GHOST_EYE_COUNT = 6;
export const GHOST_MOUTH_COUNT = 5;
export const GHOST_ACCESSORY_COUNT = 7;
export const GHOST_PATTERN_COUNT = 8;

/** Curated vivid, saturated aurora pairs (crown / hem / optional core).
 *  Designed to stay punchy and glowing on both dark and light glass surfaces. */
export const GHOST_PALETTE: ReadonlyArray<{ body: string; accent: string; mid?: string }> = [
  { body: '#6d28d9', mid: '#c026d3', accent: '#06b6d4' }, // electric violet / magenta / cyan
  { body: '#1d4ed8', mid: '#0ea5e9', accent: '#2dd4bf' }, // cobalt / sky / aqua
  { body: '#db2777', mid: '#f43f5e', accent: '#f59e0b' }, // hot pink / coral / amber
  { body: '#059669', mid: '#14b8a6', accent: '#38bdf8' }, // emerald / teal / sky
  { body: '#7c3aed', mid: '#ec4899', accent: '#fb7185' }, // indigo / fuchsia / rose
  { body: '#ea580c', mid: '#f97316', accent: '#facc15' }, // flame / tangerine / gold
  { body: '#2563eb', mid: '#6366f1', accent: '#e879f9' }, // royal blue / indigo / orchid
  { body: '#dc2626', mid: '#f43f5e', accent: '#fbbf24' }, // crimson / rose / solar
  { body: '#0891b2', mid: '#3b82f6', accent: '#a855f7' }, // cyan / azure / violet
  { body: '#4f46e5', mid: '#8b5cf6', accent: '#22d3ee' }, // indigo / violet / neon cyan
  { body: '#be185d', mid: '#9333ea', accent: '#38bdf8' }, // berry / purple / ice
  { body: '#10b981', mid: '#22c55e', accent: '#eab308' }, // jade / mint / lime gold
  { body: '#0f172a', mid: '#334155', accent: '#94a3b8' }, // graphite / slate / silver
  { body: '#f8fafc', mid: '#cbd5e1', accent: '#38bdf8' }, // frost / ice / sky
  { body: '#65a30d', mid: '#a3e635', accent: '#22d3ee' }, // lime / neon / cyan
  { body: '#0e7490', mid: '#06b6d4', accent: '#67e8f9' }, // deep ocean / teal / aqua
  { body: '#c2410c', mid: '#ea580c', accent: '#fb7185' }, // copper / ember / rose
  { body: '#a16207', mid: '#eab308', accent: '#fef08a' }, // bronze / gold / light gold
  { body: '#4338ca', mid: '#7c3aed', accent: '#c084fc' }, // royal / violet / lavender
  { body: '#9d174d', mid: '#db2777', accent: '#f9a8d4' }, // wine / pink / blush
  { body: '#166534', mid: '#16a34a', accent: '#86efac' }, // forest / green / mint
  { body: '#1e3a8a', mid: '#2563eb', accent: '#93c5fd' }, // navy / blue / ice blue
  { body: '#b91c1c', mid: '#ef4444', accent: '#fca5a5' }, // ruby / red / soft red
  { body: '#0f766e', mid: '#2dd4bf', accent: '#a7f3d0' }, // sea / aqua / seafoam
];

/** A stable default face used before a bot has been customized. */
export const DEFAULT_GHOST_SPEC: GhostSpec = {
  variant: 0,
  eyes: 0,
  mouth: 0,
  accessory: 0,
  pattern: 0,
  bodyColor: GHOST_PALETTE[0].body,
  accentColor: GHOST_PALETTE[0].accent,
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** FNV-1a — a tiny, stable string hash. Not cryptographic; only used to seed a
 *  bot's deterministic face from its id. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32 — a compact, deterministic PRNG. Same seed → same sequence, so a
 *  bot's random face is reproducible across reloads and machines. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return function next(): number {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random RNG suitable for the interactive "Randomize" button. */
export function createRng(seed?: number): () => number {
  const s = seed ?? (Date.now() ^ Math.floor(Math.random() * 0xffffffff));
  return mulberry32(s >>> 0);
}

function pickIndex(rng: () => number, count: number): number {
  return Math.floor(rng() * count) % count;
}

/** A fresh random face. Pass a seeded RNG for deterministic output. */
export function randomGhostSpec(rng: () => number = createRng()): GhostSpec {
  const palette = GHOST_PALETTE[pickIndex(rng, GHOST_PALETTE.length)];
  return {
    variant: pickIndex(rng, GHOST_VARIANT_COUNT),
    eyes: pickIndex(rng, GHOST_EYE_COUNT),
    mouth: pickIndex(rng, GHOST_MOUTH_COUNT),
    // ~1 in 3 faces gets an accessory; ~1 in 4 gets a pattern.
    accessory: rng() < 0.55 ? pickIndex(rng, GHOST_ACCESSORY_COUNT) : 0,
    pattern: rng() < 0.4 ? pickIndex(rng, GHOST_PATTERN_COUNT) : 0,
    bodyColor: palette.body,
    accentColor: palette.accent,
    ...(palette.mid ? { midColor: palette.mid } : {}),
  };
}

/** The deterministic face for a bot id — same id always yields the same ghost.
 *  Cached by id so Zustand selectors calling `ghostFor()` stay referentially stable. */
const ID_GHOST_CACHE = new Map<string, GhostSpec>();

export function ghostSpecFromId(id: string): GhostSpec {
  if (!id) return DEFAULT_GHOST_SPEC;
  const cached = ID_GHOST_CACHE.get(id);
  if (cached) return cached;
  const spec = randomGhostSpec(mulberry32(hashString(id)));
  if (ID_GHOST_CACHE.size >= 512) ID_GHOST_CACHE.clear();
  ID_GHOST_CACHE.set(id, spec);
  return spec;
}

function clampIndex(value: unknown, count: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  if (n < 0 || n >= count) return fallback;
  return n;
}

function clampHex(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_RE.test(value) ? value.toLowerCase() : fallback;
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, n));
}

export function resolveGhostTuning(input?: Partial<GhostTuning>): GhostTuning {
  const r = input ?? {};
  const d = DEFAULT_GHOST_TUNING;
  return {
    widthScale: clampNum(r.widthScale, 0.75, 1.25, d.widthScale),
    heightScale: clampNum(r.heightScale, 0.75, 1.25, d.heightScale),
    skirtFlare: clampNum(r.skirtFlare, 0, 1.8, d.skirtFlare),
    waveCount: Math.round(clampNum(r.waveCount, 2, 5, d.waveCount)),
    waveDepth: clampNum(r.waveDepth, 0.2, 1.8, d.waveDepth),
    eyeMode: r.eyeMode === 'luminous' ? 'luminous' : 'glossy',
    eyeSize: clampNum(r.eyeSize, 0.65, 1.45, d.eyeSize),
    eyeSpacing: clampNum(r.eyeSpacing, 0.7, 1.35, d.eyeSpacing),
    eyeTilt: clampNum(r.eyeTilt, -0.4, 0.4, d.eyeTilt),
    blushIntensity: clampNum(r.blushIntensity, 0, 1, d.blushIntensity),
    hueShift: clampNum(r.hueShift, -180, 180, d.hueShift),
    saturation: clampNum(r.saturation, 0.5, 1.8, d.saturation),
    tintColor: clampHex(r.tintColor, d.tintColor),
    tintStrength: clampNum(r.tintStrength, 0, 0.75, d.tintStrength),
    auraGlow: clampNum(r.auraGlow, 0, 1.8, d.auraGlow),
    flowSpeed: clampNum(r.flowSpeed, 0.2, 2.5, d.flowSpeed),
    swirl: clampNum(r.swirl, 0, 2, d.swirl),
    spikiness: clampNum(r.spikiness, 0, 1.8, d.spikiness),
    auroraIntensity: clampNum(r.auroraIntensity, 0, 2, d.auroraIntensity),
    rimIridescence: clampNum(r.rimIridescence, 0, 2, d.rimIridescence),
    floatSpeed: clampNum(r.floatSpeed, 0.2, 2.2, d.floatSpeed),
    floatHeight: clampNum(r.floatHeight, 0, 2, d.floatHeight),
    gloss: clampNum(r.gloss, 0, 2, d.gloss),
    orbSize: clampNum(r.orbSize, 0.75, 1.25, d.orbSize),
    pleasure: clampNum(r.pleasure, -1, 1, d.pleasure),
    arousal: clampNum(r.arousal, -1, 1, d.arousal),
    dominance: clampNum(r.dominance, -1, 1, d.dominance),
    followPointer: typeof r.followPointer === 'boolean' ? r.followPointer : d.followPointer,
    orbWhileWorking: typeof r.orbWhileWorking === 'boolean' ? r.orbWhileWorking : d.orbWhileWorking,
  };
}

/** Coerce any (untrusted, possibly partial) stored value into a valid spec.
 *  Unknown indices fall back to the default face instead of throwing. */
export function normalizeGhostSpec(input: unknown): GhostSpec {
  if (!input || typeof input !== 'object') return { ...DEFAULT_GHOST_SPEC };
  const raw = input as Partial<GhostSpec>;
  return {
    variant: clampIndex(raw.variant, GHOST_VARIANT_COUNT, DEFAULT_GHOST_SPEC.variant),
    eyes: clampIndex(raw.eyes, GHOST_EYE_COUNT, DEFAULT_GHOST_SPEC.eyes),
    mouth: clampIndex(raw.mouth, GHOST_MOUTH_COUNT, DEFAULT_GHOST_SPEC.mouth),
    accessory: clampIndex(raw.accessory, GHOST_ACCESSORY_COUNT, DEFAULT_GHOST_SPEC.accessory),
    pattern: clampIndex(raw.pattern, GHOST_PATTERN_COUNT, DEFAULT_GHOST_SPEC.pattern),
    bodyColor: clampHex(raw.bodyColor, DEFAULT_GHOST_SPEC.bodyColor),
    accentColor: clampHex(raw.accentColor, DEFAULT_GHOST_SPEC.accentColor),
    ...(typeof raw.midColor === 'string' && HEX_RE.test(raw.midColor)
      ? { midColor: raw.midColor.toLowerCase() }
      : {}),
    ...(raw.tuning && typeof raw.tuning === 'object'
      ? { tuning: resolveGhostTuning(raw.tuning) }
      : {}),
  };
}

/** Stable string key for a spec, so the store can dedupe / detect changes. */
export function ghostSpecKey(spec: GhostSpec): string {
  const t = spec.tuning ? JSON.stringify(resolveGhostTuning(spec.tuning)) : '';
  return [
    spec.variant,
    spec.eyes,
    spec.mouth,
    spec.accessory,
    spec.pattern,
    spec.bodyColor,
    spec.accentColor,
    spec.midColor ?? '',
    t,
  ].join(':');
}
