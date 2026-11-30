// ── Investor Eye — live aircraft sample ─────────────────────────────────────
// Air-freight and airspace context from the OpenSky Network (keyless, ADS-B).
// This is a SAMPLE, not radar: coverage is receiver-dependent, military and
// private traffic is often absent, and OpenSky rate-limits anonymous clients.
// The map and panel say so.

import type { LayerDatum, MapLayer } from './types';

export interface FlightState {
  icao24: string;
  callsign: string;
  originCountry: string;
  lon: number;
  lat: number;
  /** Barometric altitude, metres. */
  altitudeM: number | null;
  /** Ground speed, m/s. */
  velocityMs: number | null;
  /** True track, degrees clockwise from north. */
  heading: number | null;
  onGround: boolean;
  observedAt: number | null;
}

export interface FlightsPayload {
  generatedAt: string;
  status: 'ok' | 'unavailable';
  source: 'OPENSKY';
  flights: FlightState[];
  sampledFrom: number;
  error: string | null;
  attribution: string;
  disclaimer: string;
}

export const FLIGHTS_ATTRIBUTION = 'Live aircraft: OpenSky Network (opensky-network.org), ADS-B sample.';

export const FLIGHTS_DISCLAIMER =
  'A sampled ADS-B picture, not radar. Coverage is uneven; military/private traffic may be absent. Not for navigation or flight planning.';

export function buildFlightsLayer(flights: FlightState[]): MapLayer {
  const data: LayerDatum[] = flights.map((f) => ({
    id: f.icao24,
    lon: f.lon,
    lat: f.lat,
    label: f.callsign || f.icao24,
    color: f.altitudeM != null && f.altitudeM > 10_000 ? '#f8fafc' : '#a1a1aa',
    severity: f.altitudeM != null && f.altitudeM > 10_000 ? 'medium' : 'low',
    value: f.altitudeM ?? 0,
    data: f,
  }));

  return {
    id: 'flights',
    name: 'Flights',
    enabled: false,
    type: 'scatter',
    zIndex: 60,
    data: () => data,
    tooltip: (datum) => {
      const f = datum.data as FlightState;
      return {
        title: f.callsign || f.icao24,
        subtitle: `Aircraft · ${f.originCountry}`,
        rows: [
          { label: 'Altitude', value: f.altitudeM == null ? '—' : `${Math.round(f.altitudeM).toLocaleString()} m` },
          { label: 'Speed', value: f.velocityMs == null ? '—' : `${Math.round(f.velocityMs * 3.6)} km/h` },
          { label: 'Heading', value: f.heading == null ? '—' : `${Math.round(f.heading)}°` },
          { label: 'ICAO24', value: f.icao24 },
        ],
        note: FLIGHTS_DISCLAIMER,
      };
    },
  };
}
