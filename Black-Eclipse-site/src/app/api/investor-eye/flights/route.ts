import { NextResponse } from 'next/server';
import {
  FLIGHTS_ATTRIBUTION, FLIGHTS_DISCLAIMER,
  type FlightState, type FlightsPayload,
} from '@/lib/investor-eye/flights';

export const dynamic = 'force-dynamic';

// OpenSky's anonymous `states/all` is rate-limited, so this route makes ONE
// global request every five minutes and returns a bounded sample. The browser
// never talks to OpenSky directly.
const URL = 'https://opensky-network.org/api/states/all';
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_FLIGHTS = 600;

interface CacheEntry {
  at: number;
  payload: FlightsPayload;
}
let cache: CacheEntry | null = null;
let pending: Promise<FlightsPayload> | null = null;

type StateVector = [
  string, string | null, string, number | null, number | null,
  number | null, number | null, number | null, boolean | null,
  number | null, number | null, number | null, number[] | null,
  number | null, string | null, boolean | null, number | null,
];

function toFlight(s: StateVector): FlightState | null {
  const [icao24, callsign, originCountry, , , lon, lat, altitudeM, onGround, velocityMs, heading, , , observedAt] = s;
  if (!icao24 || typeof lon !== 'number' || typeof lat !== 'number') return null;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
  if (onGround) return null;
  return {
    icao24,
    callsign: (callsign ?? '').trim() || icao24.toUpperCase(),
    originCountry: originCountry || 'Unknown',
    lon,
    lat,
    altitudeM: typeof altitudeM === 'number' ? altitudeM : null,
    velocityMs: typeof velocityMs === 'number' ? velocityMs : null,
    heading: typeof heading === 'number' ? heading : null,
    onGround: Boolean(onGround),
    observedAt: typeof observedAt === 'number' ? observedAt : null,
  };
}

function sample<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const stride = items.length / limit;
  return Array.from({ length: limit }, (_, i) => items[Math.floor(i * stride)]);
}

async function load(): Promise<FlightsPayload> {
  try {
    const res = await fetch(URL, {
      headers: { Accept: 'application/json', 'User-Agent': 'BlackEclipse/0.4 (investor-eye)' },
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`OpenSky HTTP ${res.status}`);
    const json = (await res.json()) as { states?: StateVector[] | null; time?: number };
    const all = (json.states ?? [])
      .map(toFlight)
      .filter((f): f is FlightState => Boolean(f))
      .sort((a, b) => (b.altitudeM ?? 0) - (a.altitudeM ?? 0));
    const flights = sample(all, MAX_FLIGHTS);
    return {
      generatedAt: new Date().toISOString(),
      status: flights.length > 0 ? 'ok' : 'unavailable',
      source: 'OPENSKY',
      flights,
      sampledFrom: all.length,
      error: flights.length === 0 ? 'OpenSky returned no airborne states.' : null,
      attribution: FLIGHTS_ATTRIBUTION,
      disclaimer: FLIGHTS_DISCLAIMER,
    };
  } catch (err) {
    return {
      generatedAt: new Date().toISOString(),
      status: 'unavailable',
      source: 'OPENSKY',
      flights: [],
      sampledFrom: 0,
      error: String(err instanceof Error ? err.message : err),
      attribution: FLIGHTS_ATTRIBUTION,
      disclaimer: FLIGHTS_DISCLAIMER,
    };
  }
}

export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return NextResponse.json(cache.payload, { headers: { 'Cache-Control': 'private, max-age=120' } });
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
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, max-age=120' } });
}
