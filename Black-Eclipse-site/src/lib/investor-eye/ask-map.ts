// ── Investor Eye — Ask the Map ──────────────────────────────────────────────
// The finance-appropriate answer to God's Eye's "Ask the planet". It is a
// deterministic intent parser over the data ALREADY on the workbench: events,
// exposure rows, portfolio weights, layers and satellites/flights. It never
// calls a model and never invents an observation; an unmatched question returns
// the top observed signals and says what it understood.
//
// Why not an LLM first? A map answer must be reproducible and attributable. The
// parser annotates the map immediately; "Research" remains the escape hatch for
// open-ended questions.

import { COUNTRIES } from './countries';
import { ALL_LAYER_IDS, LAYER_META, type LayerId } from './layers';
import type { NormalizedEvent } from './types';

export interface AskContext {
  events: NormalizedEvent[];
  rows: Array<{
    iso2: string;
    name: string;
    region?: string;
    eventCount: number;
    highCount: number;
    portfolioWeight: number;
    exposureScore: number;
    topChannels: Array<{ channel: string; count: number }>;
  }>;
  signals: Array<{ title: string; country?: string | null; severity?: string; reasons?: string[] }>;
  portfolioCountries: number;
  /** Book weights by country, independent of whether exposure rows loaded yet. */
  weights: Array<{ iso2: string; name: string; weight: number }>;
}

export interface AskAnswer {
  /** One-paragraph answer built only from observed counts. */
  answer: string;
  /** Country ISO2 codes to highlight on the map. */
  highlights: string[];
  /** Layers the question needs, enabled in addition to the current ones. */
  layers: LayerId[];
  /** Short label for the map annotation banner. */
  note: string;
  /** True when no specific intent was recognised. */
  fallback: boolean;
}

const LAYER_WORDS: Array<{ re: RegExp; layers: LayerId[] }> = [
  { re: /\b(?:shipping|maritime|ports?|vessels?|chokepoints?|cables?)\b/i, layers: ['shipping', 'chokepoints', 'ports', 'cables'] },
  { re: /\b(?:energy|oil|gas|power|utilit(?:y|ies))\b/i, layers: ['energy', 'commodities'] },
  { re: /\b(?:trade|tariffs?|sanctions?|exports?|imports?)\b/i, layers: ['trade'] },
  { re: /\b(?:satellites?|orbit|space|gps|starlink|comms)\b/i, layers: ['satellites'] },
  { re: /\b(?:flights?|aircraft|airspace|air freight|planes?)\b/i, layers: ['flights'] },
  { re: /\b(?:datacenters?|data centers?|dams?|infrastructure|hydro)\b/i, layers: ['datacenters', 'dams'] },
  { re: /\b(?:conflict|war|military|attack|defen[cs]e)\b/i, layers: ['conflict'] },
  { re: /\bearthquake|fire|weather|disaster|storm|flood\b/i, layers: ['weather', 'fires'] },
  { re: /\bportfolio|holding|book|position|exposure\b/i, layers: ['portfolio'] },
];

/** Country aliases that appear in natural questions but not in `name`. */
const ALIASES: Record<string, string> = {
  us: 'US', usa: 'US', 'united states': 'US', america: 'US',
  uk: 'GB', britain: 'GB', 'great britain': 'GB', england: 'GB',
  uae: 'AE', emirates: 'AE', 'south korea': 'KR', korea: 'KR',
  russia: 'RU', china: 'CN', taiwan: 'TW', japan: 'JP', india: 'IN',
  germany: 'DE', france: 'FR', italy: 'IT', spain: 'ES', brazil: 'BR',
  mexico: 'MX', canada: 'CA', australia: 'AU', iran: 'IR', israel: 'IL',
  'saudi arabia': 'SA', turkey: 'TR', egypt: 'EG', 'south africa': 'ZA',
  indonesia: 'ID', singapore: 'SG', vietnam: 'VN', thailand: 'TH',
  nigeria: 'NG', argentina: 'AR', chile: 'CL', colombia: 'CO',
};

function findCountries(query: string): Array<{ iso2: string; name: string }> {
  const q = ` ${query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const found = new Map<string, string>();
  for (const [alias, iso2] of Object.entries(ALIASES)) {
    if (q.includes(` ${alias} `)) {
      const c = COUNTRIES.find((x) => x.iso2 === iso2);
      if (c) found.set(c.iso2, c.name);
    }
  }
  for (const c of COUNTRIES) {
    if (q.includes(` ${c.name.toLowerCase()} `)) found.set(c.iso2, c.name);
  }
  return [...found.entries()].map(([iso2, name]) => ({ iso2, name }));
}

function topRows(ctx: AskContext, iso?: string, limit = 3) {
  return ctx.rows
    .filter((r) => (iso ? r.iso2 === iso : true) && r.eventCount > 0)
    .sort((a, b) => b.exposureScore - a.exposureScore)
    .slice(0, limit);
}

export function answerMapQuestion(query: string, ctx: AskContext): AskAnswer {
  const text = query.trim();
  const lower = text.toLowerCase();
  if (!text) {
    return {
      answer: 'Ask about a country, a channel, your portfolio, or a layer — for example “shipping risk in the Red Sea” or “what is my portfolio exposed to?”.',
      highlights: [],
      layers: [],
      note: 'ASK THE MAP · TYPE A QUESTION',
      fallback: true,
    };
  }

  const countries = findCountries(text);
  const layers = new Set<LayerId>();
  for (const rule of LAYER_WORDS) if (rule.re.test(text)) rule.layers.forEach((l) => layers.add(l));

  // Portfolio intent.
  if (/\b(?:portfolio|holdings?|book|positions?|my exposure)\b/i.test(text)) {
    const top = ctx.rows.filter((r) => r.portfolioWeight > 0).sort((a, b) => b.portfolioWeight - a.portfolioWeight).slice(0, 3);
    const weighted = (top.length > 0 ? top.map((r) => ({ iso2: r.iso2, name: r.name, weight: r.portfolioWeight })) : ctx.weights)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3);
    const iso = weighted.map((r) => r.iso2);
    const named = weighted.map((w) => {
      const row = ctx.rows.find((r) => r.iso2 === w.iso2);
      return `${w.name} ${(w.weight * 100).toFixed(1)}%${row ? `, ${row.eventCount} observed` : ''}`;
    });
    layers.add('portfolio');
    return {
      answer: ctx.portfolioCountries === 0
        ? 'No portfolio weights are loaded, so there is nothing to overlay. Add holdings in Portfolio, then ask again.'
        : `${ctx.portfolioCountries} countries carry book weight. The largest are ${named.join(', ')}. ${top.length > 0 ? `Across those countries, ${top.reduce((n, r) => n + r.eventCount, 0)} observed events are in the current window, ${top.reduce((n, r) => n + r.highCount, 0)} of them high or critical.` : 'Exposure rows are still loading; the weights above are the live book.'}`,
      highlights: iso,
      layers: [...layers],
      note: 'PORTFOLIO EXPOSURE · OBSERVED EVENTS ONLY',
      fallback: false,
    };
  }

  // Country-specific questions.
  if (countries.length > 0) {
    const primary = countries[0];
    const row = ctx.rows.find((r) => r.iso2 === primary.iso2);
    const related = ctx.events.filter((e) => e.countries?.includes(primary.iso2));
    const top = topRows(ctx, primary.iso2, 2);
    const severity = related.filter((e) => e.severity === 'high' || e.severity === 'critical').length;
    const channel = row?.topChannels?.[0]?.channel ?? top[0]?.topChannels?.[0]?.channel ?? null;
    const parts = [
      `${primary.name}: ${row?.eventCount ?? related.length} observed events in the window`,
      `${severity} high/critical`,
      channel ? `dominant channel ${channel}` : null,
      row?.portfolioWeight ? `book weight ${(row.portfolioWeight * 100).toFixed(1)}%` : null,
    ].filter(Boolean);
    const signal = ctx.signals.find((s) => s.country === primary.iso2 || s.title.toLowerCase().includes(primary.name.toLowerCase()));
    if (layers.has('satellites') || layers.has('flights')) {
      return {
        answer: `${primary.name}: ${row?.eventCount ?? related.length} observed events in the window, ${severity} high/critical. ${layers.has('satellites') ? 'Satellite layer enabled — overhead positions come from public CelesTrak TLEs, propagated in the browser.' : 'Flight layer enabled — OpenSky ADS-B sample.'} Use the Space & Air pane for the live list and recent imagery.`,
        highlights: countries.map((c) => c.iso2),
        layers: [...layers],
        note: `ASK · ${primary.name.toUpperCase()} · ORBITAL`,
        fallback: false,
      };
    }
    return {
      answer: `${parts.join(' · ')}.${signal ? ` Top signal: “${signal.title}”.` : ''} ${related.length === 0 ? 'No geolocated event is attributed to this country in the window — that is an absence of observation, not an all-clear.' : ''}`.trim(),
      highlights: countries.map((c) => c.iso2),
      layers: [...layers],
      note: `ASK · ${primary.name.toUpperCase()}`,
      fallback: false,
    };
  }

  // Channel / "what changed" questions.
  if (/\b(?:shipping|maritime|ports?|vessels?|chokepoints?|cables?)\b/i.test(text)) {
    const top = ctx.rows.filter((r) => r.eventCount > 0).sort((a, b) => b.exposureScore - a.exposureScore).slice(0, 3);
    const signal = ctx.signals.find((s) => /shipping|port|vessel|maritime|trade/i.test(s.title));
    return {
      answer: `Shipping/trade layers enabled. The highest observed country pressure is ${top.map((r) => `${r.name} (${r.eventCount})`).join(', ') || 'not present in this window'}.${signal ? ` Top related signal: “${signal.title}”.` : ''} PortWatch flow and live AIS are in the Maritime pane; this answer is event pressure, not a freight rate.`,
      highlights: top.map((r) => r.iso2),
      layers: [...layers],
      note: 'ASK · SHIPPING & TRADE',
      fallback: false,
    };
  }

  if (/\b(?:satellites?|orbit|space|gps|starlink|comms)\b/i.test(text)) {
    return {
      answer: 'Satellite layer enabled. Positions are propagated from public CelesTrak TLEs in the browser; use the Space & Air pane for live overhead assets, aircraft and recent imagery. Orbital position is not a signal by itself — pair it with cable, datacenter or conflict exposure.',
      highlights: [],
      layers: [...layers, 'satellites'],
      note: 'ASK · ORBITAL CONTEXT',
      fallback: false,
    };
  }

  if (/\b(?:flights?|aircraft|airspace|air freight|planes?)\b/i.test(text)) {
    return {
      answer: 'Flight layer enabled. The sample comes from OpenSky ADS-B (5-minute cache). Coverage is uneven; treat it as air-freight/airspace context, not a complete traffic count.',
      highlights: [],
      layers: [...layers, 'flights'],
      note: 'ASK · AIR TRAFFIC',
      fallback: false,
    };
  }

  if (/\bwhat changed|biggest|top|most important|summary|brief\b/i.test(text)) {
    const top = ctx.signals.slice(0, 3);
    return {
      answer: top.length > 0
        ? `Top observed signals: ${top.map((s, i) => `${i + 1}) ${s.title}${s.country ? ` (${s.country})` : ''}`).join('; ')}. Ranking uses severity, independent sources, portfolio overlap and channel — not a forecast.`
        : 'No ranked signals in this window.',
      highlights: top.map((s) => s.country).filter((c): c is string => Boolean(c)),
      layers: [...layers],
      note: 'ASK · WHAT CHANGED',
      fallback: false,
    };
  }

  // Fallback: still annotate the strongest observed pressure and be explicit
  // that the intent was not recognised.
  const top = topRows(ctx, undefined, 3);
  return {
    answer: `I did not map that to a specific country or channel. Strongest observed pressure right now: ${top.map((r) => `${r.name} (${r.eventCount} events, ${r.highCount} high/critical)`).join(', ') || 'none in this window'}. Try a country, “my portfolio”, “shipping”, “energy”, “satellites” or “what changed”.`,
    highlights: top.map((r) => r.iso2),
    layers: [...layers],
    note: 'ASK · UNMATCHED',
    fallback: true,
  };
}

/** Every layer id the parser can request (keeps the UI honest about coverage). */
export const ASK_LAYER_IDS = ALL_LAYER_IDS.filter((id) => LAYER_META[id]);
