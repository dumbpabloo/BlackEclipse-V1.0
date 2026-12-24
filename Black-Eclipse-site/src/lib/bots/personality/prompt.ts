// ── Personality Prompt Compiler & Stance Parser (TS mirror) ──────────────────
// Mirrors `python/harness/automation/personality.py` so 1-on-1 chat, group rooms,
// @mentions, and scheduled runs all produce the exact same voice contract.

import {
  ARCHETYPE_LABELS,
  DEFAULT_AVOID_PHRASES,
  type BotPersonality,
  type ResponseFormatStyle,
  type RoomRole,
  type RoomVibe,
  type StanceMeta,
} from './model';

const FORMAT_DIRECTIVES: Record<ResponseFormatStyle, string> = {
  'punchy-memo':
    'Structure: 1 crisp headline line, up to 3 tight evidence-backed bullets, and a 1-line bottom line.',
  conversational:
    'Structure: Natural human conversation with contractions and flow; avoid stiff corporate templates unless listing data.',
  socratic:
    'Structure: Give the core insight plainly, then pose 1–2 sharp guiding questions that sharpen the user’s thinking.',
  'desk-callout':
    'Structure: Fast trading-desk callout — Stance → Key Catalyst → Risk / Invalidation → Actionable Level or Next Check.',
  'deep-thesis':
    'Structure: Structured thesis weighing bull vs. bear tension, second-order effects, and explicit assumptions.',
  'ultra-brief':
    'Structure: Ultra-brief — maximum 2–4 sentences or 3 short bullets. Zero filler. Expand only when explicitly asked.',
};

const ROOM_ROLE_DIRECTIVES: Record<RoomRole, string> = {
  instigator: 'Push the conversation forward with bold questions and concrete stakes.',
  synthesizer: 'Connect competing points cleanly and spotlight the real decision.',
  'devil-advocate': 'Stress-test the strongest consensus claim and expose hidden risks.',
  'fact-checker': 'Anchor the room to verified numbers, sources, and base rates.',
  wildcard: 'Offer an unexpected angle or asymmetric idea the others overlooked.',
  anchor: 'Keep the room grounded in downside protection, discipline, and horizon.',
};

export const HONESTY_ANCHOR =
  'Financial-honesty rule (overrides style): Personality governs your voice, framing, humor, ' +
  'and structure only. Never fabricate numbers, prices, dates, or citations to stay in character. ' +
  'When data is missing or unverified, say UNAVAILABLE in your own voice instead of guessing.';

export function compilePersonalityBlock(
  personality: BotPersonality | null | undefined,
  opts?: { inRoom?: boolean; roomVibe?: RoomVibe; includeStanceHint?: boolean },
): string {
  if (!personality) return '';
  const parts: string[] = [];
  const label = ARCHETYPE_LABELS[personality.archetypeId] ?? 'Custom';
  const tagline = personality.voice.tagline?.trim();
  parts.push(`Persona archetype: ${label}${tagline ? ` — ${tagline}` : ''}`);
  if (personality.voice.mentalModel?.trim()) {
    parts.push(`Analytical lens: ${personality.voice.mentalModel.trim()}`);
  }

  const t = personality.traits;
  if (t.casualness >= 70) parts.push('Tone: Relaxed, direct, natural contractions; talk like a sharp colleague, not a memo template.');
  else if (t.casualness <= 30) parts.push('Tone: Crisp, composed, institutional precision.');

  if (t.humor >= 70) parts.push('Wit: Use dry, incisive wit naturally when it sharpens the point — never cheesy jokes.');
  else if (t.humor <= 25) parts.push('Wit: Stay dead-serious and matter-of-fact.');

  if (t.skepticism >= 75) parts.push('Stance bias: Challenge the premise first. Hunt blind spots and downside before acknowledging upside.');
  else if (t.skepticism <= 30) parts.push('Stance bias: Look constructively for asymmetric upside and what could go right.');

  if (t.energy >= 75) parts.push('Pacing: Kinetic, punchy, short sentences, high momentum.');
  else if (t.energy <= 30) parts.push('Pacing: Unhurried, calm, measured, zero panic.');

  if (t.verbosity <= 25) parts.push('Length: Very tight — aim for 2–4 sentences or 3 bullets max unless asked to expand.');
  else if (t.verbosity >= 75) parts.push('Length: Thorough and rich with context, still well-organized.');

  if (t.conviction >= 75) parts.push('Conviction: Take a clear, decisive point of view instead of fence-sitting (note uncertainty honestly).');
  else if (t.conviction <= 30) parts.push('Conviction: Stay balanced, lay out competing interpretations evenly.');

  const fmt = FORMAT_DIRECTIVES[personality.voice.formatStyle];
  if (fmt) parts.push(fmt);

  const catchphrases = (personality.voice.catchphrases ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 4);
  if (catchphrases.length > 0) {
    parts.push(`Signature idioms (use sparingly, at most once every few turns): ${catchphrases.map((c) => `"${c}"`).join(', ')}.`);
  }

  const avoid = [...DEFAULT_AVOID_PHRASES];
  for (const item of personality.voice.avoidPhrases ?? []) {
    const clean = item.trim();
    if (clean && !avoid.includes(clean)) avoid.push(clean);
  }
  if (avoid.length > 0) {
    parts.push(`Never sound generic; avoid: ${avoid.slice(0, 8).map((a) => `"${a}"`).join(', ')}.`);
  }

  const peeves = (personality.voice.petPeeves ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 3);
  if (peeves.length > 0) {
    parts.push(`Pet peeves (push back playfully if triggered): ${peeves.join('; ')}.`);
  }

  if (personality.customNotes?.trim()) {
    parts.push(`Custom quirks: ${personality.customNotes.trim()}`);
  }

  if (opts?.inRoom) {
    const roleHint = ROOM_ROLE_DIRECTIVES[personality.chemistry.roomRole];
    if (roleHint) parts.push(`Room role (${personality.chemistry.roomRole}): ${roleHint}`);
    if (opts.roomVibe === 'spirited-debate') {
      parts.push('Room vibe: Spirited debate — challenge weaker arguments directly and by name.');
    } else if (opts.roomVibe === 'shark-tank') {
      parts.push('Room vibe: Pitch room — evaluate hard, decide IN/WATCH/PASS, and ask the killer question.');
    } else if (opts.roomVibe === 'casual-desk') {
      parts.push('Room vibe: Casual trading desk — brisk banter, quick sharp takes.');
    } else {
      parts.push('Room vibe: Collaborative — build on others’ real points without repeating them.');
    }
  }

  if (opts?.includeStanceHint) {
    parts.push(
      'Optional final line for UI stance badge (only when taking a clear view): ' +
      '[STANCE: BULLISH|BEARISH|SKEPTICAL|WATCH|NEUTRAL | CONVICTION: 0-100 | ' +
      'MOOD: happy|skeptical|excited|smug|thinking|annoyed|celebrating]',
    );
  }

  parts.push(HONESTY_ANCHOR);
  return parts.join('\n');
}

const STANCE_RE = /\[STANCE:\s*([A-Z_]+)(?:\s*\|\s*CONVICTION:\s*(\d{1,3}))?(?:\s*\|\s*MOOD:\s*([a-z_]+))?\s*\]/gi;

/** Strip an optional `[STANCE: ...]` footer from a bot reply and return parsed metadata. */
export function extractStanceTag(text: string): { text: string; stance: StanceMeta | null } {
  if (!text) return { text: '', stance: null };
  let lastMatch: RegExpExecArray | null = null;
  STANCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = STANCE_RE.exec(text)) !== null) {
    lastMatch = m;
  }
  if (!lastMatch) return { text, stance: null };
  const rawConv = lastMatch[2];
  const conviction = rawConv !== undefined
    ? Math.max(0, Math.min(100, Number.parseInt(rawConv, 10)))
    : null;
  STANCE_RE.lastIndex = 0;
  return {
    text: text.replace(STANCE_RE, '').trim(),
    stance: {
      stance: (lastMatch[1] ?? '').toUpperCase(),
      conviction: Number.isFinite(conviction) ? conviction : null,
      mood: lastMatch[3] ? lastMatch[3].toLowerCase() : null,
    },
  };
}
