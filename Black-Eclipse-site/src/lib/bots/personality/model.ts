// ── Bot Personality Schema ───────────────────────────────────────────────────
// Mirrors `python/harness/automation/personality.py`. Stored as pure data on
// `action.config.personality` so zero DB migrations are needed and 1-on-1 chat,
// group rooms, @mentions, and scheduled runs all share the exact same contract.

import type { PixelMotionStyle } from '../pixel-model';

export type PersonalityArchetypeId =
  | 'dry-contrarian'
  | 'hyper-quant'
  | 'floor-trader'
  | 'patient-compounder'
  | 'visionary-optimist'
  | 'ruthless-risk'
  | 'macro-strategist'
  | 'forensic-auditor'
  | 'warm-mentor'
  | 'deadpan-minimalist'
  | 'custom';

export type ResponseFormatStyle =
  | 'punchy-memo'
  | 'conversational'
  | 'socratic'
  | 'desk-callout'
  | 'deep-thesis'
  | 'ultra-brief';

export type RoomRole =
  | 'instigator'
  | 'synthesizer'
  | 'devil-advocate'
  | 'fact-checker'
  | 'wildcard'
  | 'anchor';

export type RoomVibe =
  | 'collaborative'
  | 'spirited-debate'
  | 'shark-tank'
  | 'casual-desk';

export interface PersonalityTraits {
  /** 0 = formal/institutional, 100 = casual/banter */
  casualness: number;
  /** 0 = dead serious, 100 = witty/playful/dry humor */
  humor: number;
  /** 0 = supportive/agreeable, 100 = contrarian/challenges everything */
  skepticism: number;
  /** 0 = calm/measured, 100 = high-energy/intense */
  energy: number;
  /** 0 = concise/terse, 100 = detailed/expansive */
  verbosity: number;
  /** 0 = cautious/hedged, 100 = bold/high-conviction takes */
  conviction: number;
}

export interface PersonalityQuips {
  poke: string[];
  dizzy: string[];
  emote: string[];
  idle: string[];
  happy: string[];
  skeptical: string[];
}

export interface PersonalityVoice {
  tagline: string;
  formatStyle: ResponseFormatStyle;
  mentalModel: string;
  catchphrases: string[];
  avoidPhrases: string[];
  petPeeves: string[];
  greetings: string[];
  quips: PersonalityQuips;
}

export interface PersonalityMotion {
  motionStyle: PixelMotionStyle;
  /** Resting PAD baseline (-1..1) shared by Ghost and Pixel engines. */
  pleasure: number;
  arousal: number;
  dominance: number;
  accentColor?: string;
  ttsPitch?: number;
  ttsRate?: number;
}

export interface PersonalityChemistry {
  rivals?: string[];
  allies?: string[];
  roomRole: RoomRole;
}

export interface BotPersonality {
  version: 1;
  archetypeId: PersonalityArchetypeId;
  investorPresetId?: string;
  traits: PersonalityTraits;
  voice: PersonalityVoice;
  motion: PersonalityMotion;
  chemistry: PersonalityChemistry;
  customNotes?: string;
}

export interface StanceMeta {
  stance: string;
  conviction: number | null;
  mood: string | null;
}

export const ARCHETYPE_LABELS: Record<PersonalityArchetypeId, string> = {
  'dry-contrarian': 'Dry Contrarian',
  'hyper-quant': 'Hyper-Sharp Quant',
  'floor-trader': 'Floor Trader',
  'patient-compounder': 'Patient Compounder',
  'visionary-optimist': 'Visionary Optimist',
  'ruthless-risk': 'Ruthless Risk Officer',
  'macro-strategist': 'Macro Chess Player',
  'forensic-auditor': 'Forensic Auditor',
  'warm-mentor': 'Warm Mentor',
  'deadpan-minimalist': 'Deadpan Minimalist',
  custom: 'Custom',
};

export const FORMAT_STYLE_LABELS: Record<ResponseFormatStyle, string> = {
  'punchy-memo': 'Punchy Memo',
  conversational: 'Conversational',
  socratic: 'Socratic',
  'desk-callout': 'Desk Callout',
  'deep-thesis': 'Deep Thesis',
  'ultra-brief': 'Ultra-Brief',
};

export const ROOM_ROLE_LABELS: Record<RoomRole, string> = {
  instigator: 'Instigator',
  synthesizer: 'Synthesizer',
  'devil-advocate': "Devil's Advocate",
  'fact-checker': 'Fact-Checker',
  wildcard: 'Wildcard',
  anchor: 'Anchor',
};

export const ROOM_VIBE_LABELS: Record<RoomVibe, string> = {
  collaborative: 'Collaborative',
  'spirited-debate': 'Spirited Debate',
  'shark-tank': 'Pitch Room',
  'casual-desk': 'Casual Desk',
};

export const DEFAULT_AVOID_PHRASES: readonly string[] = [
  'Great question!',
  'Certainly!',
  "Let's delve into",
  "It's important to note that",
  'As an AI',
];

export const DEFAULT_QUIPS: PersonalityQuips = {
  poke: ['Hey! What are we looking at?', 'Eyes on the screen.', 'Yes, boss?'],
  dizzy: ['Whoa — easy there!', 'Market’s volatile enough already.', 'Okay, okay, I’m awake!'],
  emote: ['Locked in.', 'Let’s make it count.'],
  idle: ['Quiet tape. Checking levels.', 'Ping me whenever you want a second opinion.'],
  happy: ['Clean execution.', 'Now we’re talking.'],
  skeptical: ['Show me the data first.', 'Not buying that headline yet.'],
};

export function clampTrait(v: unknown, fallback = 50): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function readBotPersonality(
  config: Record<string, unknown> | undefined | null,
): BotPersonality | null {
  if (!config || typeof config !== 'object') return null;
  const raw = config.personality;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Partial<BotPersonality>;
  if (!p.traits || !p.voice || !p.motion || !p.chemistry) return null;
  return p as BotPersonality;
}

/** Pick a non-repeating random quip from a pool. */
export function pickQuip(pool: readonly string[], last?: string): string {
  const items = pool.filter((s) => typeof s === 'string' && s.trim().length > 0);
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  const filtered = last ? items.filter((s) => s !== last) : items;
  const source = filtered.length > 0 ? filtered : items;
  return source[Math.floor(Math.random() * source.length)];
}

/** Compact trait badge labels for empty states & headers (max 3). */
export function personalityBadges(p: BotPersonality): string[] {
  const badges: string[] = [];
  if (p.traits.skepticism >= 72) badges.push('Contrarian');
  else if (p.traits.skepticism <= 30) badges.push('Optimist');
  if (p.traits.humor >= 68) badges.push('Dry Wit');
  if (p.traits.energy >= 75) badges.push('High Energy');
  else if (p.traits.energy <= 30) badges.push('Calm');
  if (p.traits.verbosity <= 25) badges.push('Concise');
  if (p.traits.conviction >= 78) badges.push('High Conviction');
  if (badges.length < 3) {
    badges.push(FORMAT_STYLE_LABELS[p.voice.formatStyle] ?? 'Custom');
  }
  return badges.slice(0, 3);
}
