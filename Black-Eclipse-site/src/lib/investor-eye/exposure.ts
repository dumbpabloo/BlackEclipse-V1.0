// ── Investor Eye — investment exposure, signals and scenarios ────────────────
// Pure, deterministic functions that turn the normalized world state into the
// three questions an investor actually asks of a map:
//
//   1. WHERE is my exposure?      → buildCountryExposure()
//   2. WHAT matters right now?    → buildSignalBoard()
//   3. WHAT IF this channel moves? → buildScenarios()
//
// Hard rules (same provenance contract as the rest of Investor Eye):
//   - Every number is derived from an observed event, market print or holding
//     weight. Nothing is fetched, inferred from nothing, or synthesized.
//   - Scores are DESCRIPTIVE: they describe observed event pressure and the
//     user's own concentration. They are never a forecast or a recommendation.
//   - A missing market or holding is `null`/0 with a driver that says so — it is
//     never filled with a plausible-looking placeholder.
//
// The functions are dependency-free (except the canonical severity weights) so
// they are node-testable and can run on the server or the client.

import { severityWeight } from './classify';
import { countryByIso2 } from './countries';
import type {
  CountrySummary, MarketObservation, NormalizedEvent,
} from './types';

export interface CountryExposure {
  iso2: string;
  name: string;
  region: string;
  lon: number | null;
  lat: number | null;
  eventCount: number;
  highCount: number;
  criticalCount: number;
  corroboratedCount: number;
  weightedSeverity: number;
  /** 0..1 saturating pressure from observed severity. */
  severityScore: number;
  /** 0..1 mean investor-relevance of participating events. */
  relevanceScore: number;
  /** Share of the user's portfolio mapped to this country (0..1). */
  portfolioWeight: number;
  marketSymbol: string | null;
  marketChangePct: number | null;
  /** 0..1 composite. Descriptive, never a forecast. */
  exposureScore: number;
  topChannels: Array<{ channel: string; count: number }>;
  drivers: string[];
}

export interface ExposureInputs {
  events: NormalizedEvent[];
  countries: CountrySummary[];
  markets: MarketObservation[];
  /** ISO2 → share of portfolio. Missing/empty means "no portfolio loaded". */
  portfolioWeights?: Record<string, number> | Map<string, number>;
}

export interface Signal {
  event: NormalizedEvent;
  /** 0..1-ish ranking score; used for ordering only. */
  score: number;
  /** Human-readable reasons, strongest first. */
  reasons: string[];
  /** Countries the event names, with the user's weight where known. */
  affected: Array<{ iso2: string; name: string; portfolioWeight: number }>;
}

export type ScenarioStatus = 'observed' | 'quiet' | 'unavailable';

export interface Scenario {
  id: string;
  label: string;
  description: string;
  status: ScenarioStatus;
  /** Events that match the scenario's types/channels/commodities. */
  matched: NormalizedEvent[];
  matchedCount: number;
  /** 0..1 saturating observed intensity (not a probability). */
  intensity: number;
  /** Countries with matching events, ranked by observed pressure. */
  affected: CountryExposure[];
  /** Sum of portfolio weights in affected countries (0..1, capped). */
  portfolioExposure: number;
  /** Short evidence lines, never a bare score. */
  drivers: string[];
  caveat: string;
}

/** One scenario definition: which observed events belong to it. */
interface ScenarioSpec {
  id: string;
  label: string;
  description: string;
  types: string[];
  channels: string[];
  commodities: string[];
}

const SCENARIOS: ScenarioSpec[] = [
  {
    id: 'energy',
    label: 'Energy shock',
    description: 'Oil, gas and power events that can reprice energy inputs.',
    types: ['energy'],
    channels: ['Energy'],
    commodities: ['Crude Oil', 'Natural Gas'],
  },
  {
    id: 'shipping',
    label: 'Shipping disruption',
    description: 'Ports, straits, freight and maritime events.',
    types: ['shipping'],
    channels: ['Shipping & Logistics'],
    commodities: [],
  },
  {
    id: 'trade',
    label: 'Trade & tariffs',
    description: 'Tariffs, sanctions, export controls and trade disputes.',
    types: ['trade', 'tariff', 'sanction'],
    channels: ['Trade & Tariffs'],
    commodities: [],
  },
  {
    id: 'conflict',
    label: 'Conflict escalation',
    description: 'Armed conflict and military activity with regional reach.',
    types: ['conflict', 'military'],
    channels: [],
    commodities: [],
  },
  {
    id: 'policy',
    label: 'Rates & policy',
    description: 'Monetary, fiscal and regulatory events.',
    types: ['monetary', 'fiscal', 'regulatory'],
    channels: ['Rates & Credit', 'Currency & FX'],
    commodities: [],
  },
  {
    id: 'supply',
    label: 'Supply chain',
    description: 'Semiconductor, metals and agriculture chokepoints.',
    types: [],
    channels: ['Semiconductors', 'Metals & Mining', 'Agriculture'],
    commodities: ['Copper', 'Lithium', 'Rare Earths', 'Wheat', 'Corn'],
  },
];

const SCENARIO_CAVEAT =
  'Observed event pressure only — not a probability, forecast, or trade recommendation. Missing data is left missing.';

function weightOf(
  weights: ExposureInputs['portfolioWeights'],
  iso2: string,
): number {
  if (!weights) return 0;
  const raw = weights instanceof Map ? weights.get(iso2) : weights[iso2];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(1, n) : 0;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/**
 * Build one explainable row per country that has events, a market, or a
 * portfolio weight. Countries with none of the three are omitted — never
 * fabricated.
 */
export function buildCountryExposure({
  events,
  countries,
  markets,
  portfolioWeights,
}: ExposureInputs): CountryExposure[] {
  interface Agg {
    count: number;
    high: number;
    critical: number;
    corroborated: number;
    weighted: number;
    relevanceSum: number;
    relevanceSamples: number;
    channels: Map<string, number>;
  }
  const byIso = new Map<string, Agg>();
  const aggFor = (iso2: string): Agg => {
    let cur = byIso.get(iso2);
    if (!cur) {
      cur = {
        count: 0, high: 0, critical: 0, corroborated: 0, weighted: 0,
        relevanceSum: 0, relevanceSamples: 0, channels: new Map(),
      };
      byIso.set(iso2, cur);
    }
    return cur;
  };

  for (const e of events) {
    for (const iso2 of new Set(e.countries)) {
      const cur = aggFor(iso2);
      cur.count += 1;
      cur.weighted += severityWeight(e.severity);
      if (e.severity === 'critical') cur.critical += 1;
      if (e.severity === 'critical' || e.severity === 'high') cur.high += 1;
      if (e.sourceCount > 1) cur.corroborated += 1;
      if (Number.isFinite(e.relevance)) {
        cur.relevanceSum += e.relevance as number;
        cur.relevanceSamples += 1;
      }
      for (const channel of new Set(e.channels)) {
        cur.channels.set(channel, (cur.channels.get(channel) ?? 0) + 1);
      }
    }
  }

  // Seed the universe: state countries (events or markets), portfolio-only
  // countries, and any event country the state summary missed.
  const summaryByIso = new Map(countries.map((c) => [c.iso2, c]));
  const marketByIso = new Map<string, MarketObservation>();
  for (const m of markets) {
    if (!m.iso2 || marketByIso.has(m.iso2)) continue;
    marketByIso.set(m.iso2, m);
  }
  const universe = new Set<string>([
    ...summaryByIso.keys(),
    ...marketByIso.keys(),
    ...byIso.keys(),
  ]);
  if (portfolioWeights) {
    const entries = portfolioWeights instanceof Map
      ? [...portfolioWeights.keys()]
      : Object.keys(portfolioWeights);
    for (const iso2 of entries) if (weightOf(portfolioWeights, iso2) > 0) universe.add(iso2);
  }

  const rows: CountryExposure[] = [];
  for (const iso2 of universe) {
    const def = countryByIso2(iso2);
    if (!def) continue; // never invent a country identity
    const agg = byIso.get(iso2);
    const market = marketByIso.get(iso2) ?? summaryByIso.get(iso2)?.markets?.[0] ?? null;
    const portfolioWeight = weightOf(portfolioWeights, iso2);
    const count = agg?.count ?? 0;
    const weighted = agg?.weighted ?? 0;
    const severityScore = count === 0 ? 0 : 1 - Math.exp(-weighted / 4);
    const relevanceScore = agg && agg.relevanceSamples > 0
      ? clamp01(agg.relevanceSum / agg.relevanceSamples)
      : 0;
    const marketChangePct = market && Number.isFinite(market.changePct)
      ? market.changePct
      : null;
    const eventShare = Math.min(1, count / 10);
    const changeShare = marketChangePct == null
      ? 0
      : Math.min(1, Math.abs(marketChangePct) / 5);
    const exposureScore = clamp01(
      0.5 * severityScore
      + 0.2 * eventShare
      + 0.2 * Math.min(1, portfolioWeight * 2)
      + 0.1 * changeShare,
    );
    const topChannels = agg
      ? [...agg.channels.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([channel, n]) => ({ channel, count: n }))
      : [];
    const drivers: string[] = [];
    if (count === 0) drivers.push('No events in this window');
    else {
      drivers.push(`${count} event${count === 1 ? '' : 's'}`);
      if (agg && agg.high > 0) drivers.push(`${agg.high} high/critical`);
      if (agg && agg.corroborated > 0) drivers.push(`${agg.corroborated} corroborated`);
    }
    if (topChannels[0]) drivers.push(topChannels[0].channel);
    if (portfolioWeight > 0) drivers.push(`${(portfolioWeight * 100).toFixed(1)}% of portfolio`);
    if (marketChangePct != null) {
      drivers.push(`${market?.symbol ?? 'Market'} ${marketChangePct >= 0 ? '+' : ''}${marketChangePct.toFixed(2)}%`);
    }

    rows.push({
      iso2,
      name: def.name,
      region: def.region,
      lon: def.lon,
      lat: def.lat,
      eventCount: count,
      highCount: agg?.high ?? 0,
      criticalCount: agg?.critical ?? 0,
      corroboratedCount: agg?.corroborated ?? 0,
      weightedSeverity: Number(weighted.toFixed(3)),
      severityScore: Number(severityScore.toFixed(3)),
      relevanceScore: Number(relevanceScore.toFixed(3)),
      portfolioWeight: Number(portfolioWeight.toFixed(4)),
      marketSymbol: marketSymbolOf(market),
      marketChangePct,
      exposureScore: Number(exposureScore.toFixed(3)),
      topChannels,
      drivers,
    });
  }

  return rows.sort(
    (a, b) => b.exposureScore - a.exposureScore || b.eventCount - a.eventCount,
  );
}

function marketSymbolOf(market: MarketObservation | null): string | null {
  if (!market) return null;
  const symbol = String(market.symbol ?? market.marketId ?? '').trim();
  return symbol || null;
}

/**
 * De-duplication key for the signal board. GDELT and the news corpus can carry
 * the same story under several provider titles ("DENVER — Houston, Texas,
 * United States" vs "UNITED STATES — Houston, Texas, United States"). The
 * place prefix is not the story, so the key uses the text after the last em
 * dash and strips punctuation.
 */
function signalKey(event: NormalizedEvent): string {
  const raw = String(event.headline || event.title || '').trim();
  const core = raw.includes('—') ? raw.slice(raw.lastIndexOf('—') + 1) : raw;
  const normalized = core.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const countries = [...new Set(event.countries)].sort().join(',');
  return `${countries}|${normalized.slice(0, 96) || raw.toLowerCase().slice(0, 96)}`;
}

/**
 * Rank the events a decision-maker should look at first.
 *
 * Ranking = observed severity × investor relevance × corroboration × recency,
 * plus a bounded boost when the event touches the user's portfolio. All factors
 * are visible in `reasons`, so the order is explainable.
 */
export function buildSignalBoard(
  events: NormalizedEvent[],
  rows: CountryExposure[],
  { limit = 6, now = Date.now() }: { limit?: number; now?: number } = {},
): Signal[] {
  const byIso = new Map(rows.map((r) => [r.iso2, r]));  const scored: Signal[] = events.map((event) => {
    const severity = severityWeight(event.severity);
    const relevance = Number.isFinite(event.relevance)
      ? clamp01(event.relevance as number)
      : 0.5;
    const corroboration = 1 + 0.15 * Math.min(3, Math.max(0, (event.sourceCount || 1) - 1));
    const published = Date.parse(event.publishedAt);
    const ageHours = Number.isFinite(published)
      ? Math.max(0, (now - published) / 36e5)
      : 0;
    const recency = Math.exp(-ageHours / 36);
    const affected = [...new Set(event.countries)]
      .map((iso2) => {
        const row = byIso.get(iso2);
        const def = countryByIso2(iso2);
        if (!def) return null;
        return {
          iso2,
          name: def.name,
          portfolioWeight: row?.portfolioWeight ?? 0,
        };
      })
      .filter((v): v is NonNullable<typeof v> => Boolean(v));
    const heldWeight = Math.min(1, affected.reduce((sum, a) => sum + a.portfolioWeight, 0));
    const score = severity * (0.55 + 0.45 * relevance) * corroboration * recency
      + 0.25 * heldWeight;

    const reasons: string[] = [];
    reasons.push(`${event.severity} severity`);
    if (event.sourceCount > 1) reasons.push(`${event.sourceCount} independent sources`);
    if (heldWeight > 0) reasons.push(`${(heldWeight * 100).toFixed(1)}% portfolio overlap`);
    if (event.channels[0]) reasons.push(event.channels[0]);
    if (affected[0]) reasons.push(affected[0].name);
    if (event.relevanceReasons?.[0]) reasons.push(event.relevanceReasons[0]);

    return {
      event,
      score: Number(score.toFixed(4)),
      reasons: reasons.slice(0, 4),
      affected,
    };
  });

  return scored
    .sort((a, b) => b.score - a.score || Date.parse(b.event.publishedAt) - Date.parse(a.event.publishedAt))
    .reduce<Signal[]>((kept, signal) => {
      const key = signalKey(signal.event);
      if (kept.some((s) => signalKey(s.event) === key)) return kept;
      kept.push(signal);
      return kept;
    }, [])
    .slice(0, Math.max(0, limit));
}

/** Does this event belong to the scenario? Type OR channel OR commodity. */
function matchesScenario(event: NormalizedEvent, spec: ScenarioSpec): boolean {
  return spec.types.includes(event.eventType)
    || spec.channels.some((c) => event.channels.includes(c))
    || spec.commodities.some((c) => event.commodities.includes(c));
}

/**
 * Build one panel per transmission channel from the events observed in the
 * window. `unavailable` means there is no event feed at all; `quiet` means the
 * feed is healthy but this channel observed nothing (an honest zero).
 */
export function buildScenarios(
  events: NormalizedEvent[],
  rows: CountryExposure[],
): Scenario[] {
  const byIso = new Map(rows.map((r) => [r.iso2, r]));
  const unavailable = events.length === 0;

  return SCENARIOS.map((spec) => {
    const matched = events.filter((e) => matchesScenario(e, spec));
    const weighted = matched.reduce((sum, e) => sum + severityWeight(e.severity), 0);
    const intensity = matched.length === 0 ? 0 : clamp01(1 - Math.exp(-weighted / 4));
    const isoCounts = new Map<string, number>();
    for (const e of matched) {
      for (const iso2 of new Set(e.countries)) {
        isoCounts.set(iso2, (isoCounts.get(iso2) ?? 0) + 1);
      }
    }
    const affected = [...isoCounts.entries()]
      .map(([iso2, count]) => {
        const row = byIso.get(iso2);
        if (row) return { ...row, eventCount: count };
        const def = countryByIso2(iso2);
        if (!def) return null;
        return {
          iso2, name: def.name, region: def.region, lon: def.lon, lat: def.lat,
          eventCount: count, highCount: 0, criticalCount: 0, corroboratedCount: 0,
          weightedSeverity: 0, severityScore: 0, relevanceScore: 0,
          portfolioWeight: 0, marketSymbol: null, marketChangePct: null,
          exposureScore: 0, topChannels: [], drivers: [],
        } satisfies CountryExposure;
      })
      .filter((v): v is CountryExposure => Boolean(v))
      .sort((a, b) => b.eventCount - a.eventCount);
    const portfolioExposure = clamp01(
      affected.reduce((sum, row) => sum + row.portfolioWeight, 0),
    );
    const drivers: string[] = [];
    if (unavailable) drivers.push('Event feed unavailable — no scenario can be read');
    else if (matched.length === 0) drivers.push('No matching events in this window');
    else {
      drivers.push(`${matched.length} matching event${matched.length === 1 ? '' : 's'}`);
      const severe = matched.filter((e) => e.severity === 'critical' || e.severity === 'high').length;
      if (severe > 0) drivers.push(`${severe} high/critical`);
      if (affected[0]) drivers.push(`most active: ${affected[0].name} (${affected[0].eventCount})`);
      if (portfolioExposure > 0) drivers.push(`${(portfolioExposure * 100).toFixed(1)}% portfolio overlap`);
    }

    return {
      id: spec.id,
      label: spec.label,
      description: spec.description,
      status: (unavailable ? 'unavailable' : matched.length === 0 ? 'quiet' : 'observed') as ScenarioStatus,
      matched,
      matchedCount: matched.length,
      intensity: Number(intensity.toFixed(3)),
      affected,
      portfolioExposure: Number(portfolioExposure.toFixed(4)),
      drivers,
      caveat: SCENARIO_CAVEAT,
    };
  }).sort((a, b) => b.intensity - a.intensity || b.matchedCount - a.matchedCount);
}

/**
 * Aggregate holdings into country weights using a caller-supplied symbol →
 * ISO2 resolver. Unmapped holdings are excluded and the weights are renormalized
 * across mapped value only, matching the server's `computeExposure` rule.
 */
export function buildCountryWeights(
  holdings: Array<{ symbol: string; valueUsd?: number | null }>,
  countryForSymbol: (symbol: string) => string | undefined,
): Map<string, number> {
  const weights = new Map<string, number>();
  let mapped = 0;
  for (const holding of holdings) {
    const value = Number(holding.valueUsd);
    if (!Number.isFinite(value) || value <= 0) continue;
    const iso2 = countryForSymbol(holding.symbol);
    if (!iso2 || !/^[A-Z]{2}$/.test(iso2)) continue;
    weights.set(iso2, (weights.get(iso2) ?? 0) + value);
    mapped += value;
  }
  if (mapped <= 0) return new Map();
  for (const [iso2, value] of weights) weights.set(iso2, value / mapped);
  return weights;
}

/** Great-circle distance in kilometres (haversine, mean Earth radius). */
export function distanceKm(
  a: { lon: number; lat: number },
  b: { lon: number; lat: number },
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Events whose own coordinates fall inside the radius (no coordinates → out). */
export function eventsWithinRadius(
  events: NormalizedEvent[],
  center: { lon: number; lat: number },
  radiusKm: number,
): NormalizedEvent[] {
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) return events;
  return events.filter((e) => {
    if (typeof e.lon !== 'number' || typeof e.lat !== 'number') return false;
    return distanceKm(center, { lon: e.lon, lat: e.lat }) <= radiusKm;
  });
}

/**
 * A closed ring of `steps` coordinates for the focus-radius overlay.
 * Longitude is normalized to -180..180 so the ring does not jump at the date
 * line when ECharts draws the polyline.
 */
export function focusRing(
  center: { lon: number; lat: number },
  radiusKm: number,
  steps = 72,
): Array<[number, number]> {
  const R = 6371;
  const angular = radiusKm / R;
  const lat1 = (center.lat * Math.PI) / 180;
  const lon1 = (center.lon * Math.PI) / 180;
  const points: Array<[number, number]> = [];
  const safeSteps = Math.max(8, Math.round(steps));
  for (let i = 0; i <= safeSteps; i++) {
    const bearing = (2 * Math.PI * i) / safeSteps;
    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(angular)
      + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing),
    );
    const lon2 = lon1 + Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );
    let lonDeg = (lon2 * 180) / Math.PI;
    lonDeg = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
    points.push([Number(lonDeg.toFixed(4)), Number(((lat2 * 180) / Math.PI).toFixed(4))]);
  }
  return points;
}

/** Sum of portfolio weights for a set of ISO2 codes (capped at 1). */
export function portfolioOverlap(
  iso2s: string[],
  weights: Record<string, number> | Map<string, number>,
): number {
  let total = 0;
  for (const iso2 of new Set(iso2s)) total += weightOf(weights, iso2);
  return clamp01(total);
}
