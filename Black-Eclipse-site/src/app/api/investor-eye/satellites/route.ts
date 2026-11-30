import { NextResponse } from 'next/server';
import {
  SATELLITE_ATTRIBUTION, SATELLITE_DISCLAIMER,
  type SatelliteCategory, type SatellitePayload, type SatelliteTle,
} from '@/lib/investor-eye/satellites';

export const dynamic = 'force-dynamic';

// CelesTrak GP data: public TLEs, no key. One request per group, cached for two
// hours. The route returns ELEMENTS, not positions — the browser propagates them
// with SGP4 so the map updates every few seconds without polling the provider.
const BASE = 'https://celestrak.org/NORAD/elements/gp.php';
const CACHE_TTL_MS = 2 * 60 * 60 * 1000;

interface GroupSpec {
  group: string;
  category: SatelliteCategory;
  limit: number;
}

const GROUPS: GroupSpec[] = [
  { group: 'stations', category: 'stations', limit: 24 },
  { group: 'gps-ops', category: 'gps', limit: 31 },
  { group: 'weather', category: 'weather', limit: 30 },
  { group: 'science', category: 'science', limit: 40 },
  { group: 'geo', category: 'comms', limit: 40 },
  { group: 'starlink', category: 'comms', limit: 80 },
];

interface CacheEntry {
  at: number;
  payload: SatellitePayload;
}
let cache: CacheEntry | null = null;
let pending: Promise<SatellitePayload> | null = null;

function parseTle(text: string, category: SatelliteCategory, limit: number): SatelliteTle[] {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const out: SatelliteTle[] = [];
  for (let i = 0; i + 2 < lines.length && out.length < limit; i += 3) {
    const name = lines[i].trim();
    const line1 = lines[i + 1];
    const line2 = lines[i + 2];
    if (!name || !line1?.startsWith('1 ') || !line2?.startsWith('2 ')) {
      // Be forgiving about a stray blank line: advance one and retry the triple.
      i -= 2;
      continue;
    }
    const id = line1.slice(2, 7).trim() || name;
    out.push({ id, name, category, line1, line2 });
  }
  return out;
}

async function fetchGroup(spec: GroupSpec): Promise<SatelliteTle[]> {
  const url = `${BASE}?GROUP=${encodeURIComponent(spec.group)}&FORMAT=TLE`;
  const res = await fetch(url, {
    headers: { Accept: 'text/plain', 'User-Agent': 'BlackEclipse/0.4 (investor-eye)' },
    signal: AbortSignal.timeout(25_000),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`${spec.group}: HTTP ${res.status}`);
  return parseTle(await res.text(), spec.category, spec.limit);
}

async function load(): Promise<SatellitePayload> {
  const errors: string[] = [];
  const groups = await Promise.all(GROUPS.map(async (spec) => {
    try {
      return await fetchGroup(spec);
    } catch (err) {
      errors.push(String(err instanceof Error ? err.message : err));
      return [] as SatelliteTle[];
    }
  }));
  const satellites = groups.flat();
  return {
    generatedAt: new Date().toISOString(),
    status: satellites.length > 0 ? 'ok' : 'unavailable',
    source: 'CELESTRAK',
    satellites,
    errors,
    attribution: SATELLITE_ATTRIBUTION,
    disclaimer: SATELLITE_DISCLAIMER,
  };
}

export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return NextResponse.json(cache.payload, { headers: { 'Cache-Control': 'private, max-age=900' } });
  }
  if (!pending) {
    pending = load()
      .then((payload) => {
        if (payload.status === 'ok') cache = { at: Date.now(), payload };
        return payload;
      })
      .finally(() => { pending = null; });
  }
  const payload = await pending;
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, max-age=900' } });
}
