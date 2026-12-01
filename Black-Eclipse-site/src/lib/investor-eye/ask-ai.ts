// ── Investor Eye — AI analyst bridge ────────────────────────────────────────
// The LLM receives a compact, server-built context of OBSERVED events plus the
// same read-only Investor Eye tools the dossier explainer uses. It never gets
// raw client text as "evidence", and every citation is resolved back to a real
// event id before the UI renders it.
//
// Distinct from `ask-map.ts`, which is the instant deterministic parser. This
// module is only used by the AI Analyst tab.

import type { NormalizedEvent } from './types';

export interface AskAiContextEvent {
  ref: string;
  id: string;
  title: string;
  severity: string;
  eventType: string;
  countries: string[];
  publishedAt: string;
  sourceCount: number;
  sources: Array<{ name: string; url?: string }>;
}

export interface AskAiCitation {
  id: string;
  title: string;
  source: string;
  url?: string;
}

export interface AskAiRequestContext {
  question: string;
  windowHours: number;
  iso2?: string | null;
  portfolioWeights?: Array<{ iso2: string; name: string; weight: number }>;
}

const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };

/**
 * Pick the events the model is allowed to cite. Bounded and deterministic so a
 * 30-day window cannot blow the prompt budget or hide the strongest events.
 */
export function selectAskEvents(
  events: NormalizedEvent[],
  { iso2, limit = 30 }: { iso2?: string | null; limit?: number },
): NormalizedEvent[] {
  const scoped = iso2
    ? events.filter((e) => e.countries?.includes(iso2))
    : events;
  return [...scoped]
    .sort((a, b) => {
      const sev = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
      if (sev !== 0) return sev;
      const src = (b.sourceCount ?? 0) - (a.sourceCount ?? 0);
      if (src !== 0) return src;
      return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
    })
    .slice(0, Math.max(1, limit));
}

export function toAskContextEvents(events: NormalizedEvent[]): AskAiContextEvent[] {
  return events.map((e, i) => ({
    ref: `E${i + 1}`,
    id: String(e.id ?? e.dedupKey),
    title: e.headline || e.title,
    severity: e.severity,
    eventType: e.eventType,
    countries: e.countries ?? [],
    publishedAt: e.publishedAt,
    sourceCount: e.sourceCount ?? 0,
    sources: (e.sources ?? []).slice(0, 3).map((s) => ({ name: s.name, url: s.url })),
  }));
}

export const ASK_AI_SYSTEM_PROMPT = `You are the Investor Eye analyst answering a conflict / world-state question for an investor.

You receive OBSERVED event records built by the application, each with a reference like [E1], plus read-only tools (world events, country intelligence, markets, risk, relationships, portfolio exposure, web search).

Rules, without exception:
- Ground claims about what happened in the supplied records or a tool result. Cite with the exact reference, e.g. [E3]. Never cite a reference that is not in the context.
- Clearly separate OBSERVED (from the records/tools) from BACKGROUND (general knowledge) and INFERRED (potential transmission). Label inference with "potential" or "could".
- Never invent an event, headline, number, source, date or actor.
- If the records/tools do not support an answer, say what is missing. An absence of observation is not an all-clear.
- No forecasts, price targets, trade recommendations or advice. Say "not a forecast / not advice" only where relevant.
- Be concise and investor-useful: what is happening, who is involved, which channels could transmit it, what the book exposure is, and what is uncertain.
- Work efficiently: use at most 4 tool calls, then answer. If the records are thin, say so and answer from what you have; do not keep searching for a perfect source.

Answer in this shape:
1. Bottom line — 1–2 sentences.
2. Observed — bullets with [E#] citations.
3. Why it could matter — potential channels, explicitly marked.
4. What is uncertain — named gaps.
5. Sources — the citations used.`;

export function buildAskPrompt(ctx: AskAiRequestContext, events: AskAiContextEvent[]): string {
  const windowLabel = ctx.windowHours >= 24
    ? `the last ${Math.round(ctx.windowHours / 24)} day(s)`
    : `the last ${ctx.windowHours} hours`;
  const weights = (ctx.portfolioWeights ?? [])
    .slice(0, 8)
    .map((w) => `${w.name} (${w.iso2}) ${(w.weight * 100).toFixed(1)}%`)
    .join(', ');
  const lines = events.map((e) => (
    `[${e.ref}] ${e.publishedAt.slice(0, 10)} | ${e.severity.toUpperCase()} | ${e.eventType} | ` +
    `${e.countries.join(',') || '—'} | ${e.title} | sources: ${e.sources.map((s) => s.name).join(', ') || '—'}`
  ));
  return [
    `QUESTION: ${ctx.question}`,
    `SCOPE: ${windowLabel}${ctx.iso2 ? `, country ${ctx.iso2}` : ''}.`,
    weights ? `BOOK WEIGHTS (user-supplied): ${weights}.` : 'BOOK WEIGHTS: none loaded.',
    '',
    'OBSERVED EVENT RECORDS (the only events you may cite):',
    lines.length > 0 ? lines.join('\n') : '(none in scope)',
    '',
    'Answer the question using only these records and the tools. Use [E#] citations.',
  ].join('\n');
}

/** References the answer actually cited, in first-appearance order. */
export function citedRefs(answer: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /\[E(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(answer)) !== null) {
    const ref = `E${m[1]}`;
    if (!seen.has(ref)) { seen.add(ref); out.push(ref); }
  }
  return out;
}

/**
 * Resolve only references that exist in the context. A model-invented [E99] is
 * dropped, not shown as a source.
 */
export function citationsFor(
  answer: string,
  events: AskAiContextEvent[],
): AskAiCitation[] {
  const byRef = new Map(events.map((e) => [e.ref, e]));
  return citedRefs(answer)
    .map((ref) => byRef.get(ref))
    .filter((e): e is AskAiContextEvent => Boolean(e))
    .map((e) => ({
      id: e.id,
      title: e.title,
      source: e.sources[0]?.name ?? 'Investor Eye feed',
      url: e.sources[0]?.url,
    }));
}
