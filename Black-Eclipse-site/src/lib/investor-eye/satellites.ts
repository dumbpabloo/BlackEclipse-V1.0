// ── Investor Eye — live satellite positions ─────────────────────────────────
// God's Eye-class orbital context for a finance workbench: which satellites are
// overhead right now, at what altitude, and what they are for. Positions come
// from public CelesTrak TLEs, propagated with SGP4 (satellite.js) in the
// browser. This is an orbital picture, not a sensor feed.
//
// HONESTY: TLEs are a mean-element snapshot; SGP4 drifts slowly after the epoch.
// The panel says "approximate" and shows the catalog age. No pass prediction is
// claimed.

import * as satellite from 'satellite.js';
import type { LayerDatum, MapLayer } from './types';

export type SatelliteCategory = 'stations' | 'gps' | 'weather' | 'science' | 'comms' | 'other';

export interface SatelliteTle {
  id: string;
  name: string;
  category: SatelliteCategory;
  line1: string;
  line2: string;
}

export interface SatellitePayload {
  generatedAt: string;
  status: 'ok' | 'unavailable';
  source: 'CELESTRAK';
  satellites: SatelliteTle[];
  errors: string[];
  attribution: string;
  disclaimer: string;
}

export interface SatellitePosition {
  id: string;
  name: string;
  category: SatelliteCategory;
  lon: number;
  lat: number;
  altitudeKm: number;
  velocityKmS: number;
  periodMin: number | null;
}

export const SATELLITE_ATTRIBUTION =
  'TLEs: CelesTrak (celestrak.org). Propagation: SGP4 via satellite.js.';

export const SATELLITE_DISCLAIMER =
  'Orbital positions are approximate (TLE mean elements, SGP4 drift). This is not a sensor feed or a collision warning.';

export const SATELLITE_CATEGORY_LABEL: Record<SatelliteCategory, string> = {
  stations: 'Stations',
  gps: 'Navigation',
  weather: 'Weather',
  science: 'Science',
  comms: 'Comms',
  other: 'Other',
};

/** Non-blue accents: the map stays black; satellites are data, not decoration. */
export const SATELLITE_CATEGORY_COLOR: Record<SatelliteCategory, string> = {
  stations: '#f8fafc',
  gps: '#34d399',
  weather: '#a3e635',
  science: '#f472b6',
  comms: '#fbbf24',
  other: '#d4d4d8',
};

function toDegrees(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Normalize a longitude to [-180, 180]. */
function wrapLon(lon: number): number {
  return ((lon + 540) % 360) - 180;
}

/**
 * Propagate one TLE to a ground sub-point. Returns null when the element set
 * cannot be parsed or the propagation fails — never a made-up position.
 */
export function satellitePosition(tle: SatelliteTle, at: Date): SatellitePosition | null {
  try {
    const satrec = satellite.twoline2satrec(tle.line1, tle.line2);
    const state = satellite.propagate(satrec, at);
    if (!state) return null;
    const pos = state.position;
    const vel = state.velocity;
    if (!pos || !vel || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
      return null;
    }
    const gmst = satellite.gstime(at);
    const geo = satellite.eciToGeodetic(pos, gmst);
    const lat = toDegrees(geo.latitude);
    const lon = wrapLon(toDegrees(geo.longitude));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    const speed = Math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z);
    const periodMin = Number.isFinite(satrec.no) && satrec.no > 0 ? (2 * Math.PI) / satrec.no : null;
    return {
      id: tle.id,
      name: tle.name,
      category: tle.category,
      lon,
      lat,
      altitudeKm: Math.max(0, geo.height),
      velocityKmS: Number.isFinite(speed) ? speed : 0,
      periodMin,
    };
  } catch {
    return null;
  }
}

export function buildSatellitePositions(
  tles: SatelliteTle[],
  at: Date = new Date(),
): SatellitePosition[] {
  const out: SatellitePosition[] = [];
  for (const tle of tles) {
    const pos = satellitePosition(tle, at);
    if (pos) out.push(pos);
  }
  return out;
}

/**
 * One scatter layer for every category, with a per-point colour. The category
 * filter lives in the panel; the map should not need four near-identical series
 * to answer "what is overhead?".
 */
export function buildSatelliteLayer(positions: SatellitePosition[]): MapLayer {
  const data: LayerDatum[] = positions.map((p) => ({
    id: p.id,
    lon: p.lon,
    lat: p.lat,
    label: p.name,
    color: SATELLITE_CATEGORY_COLOR[p.category],
    // Altitude is real; severity is only a visual weight tier, never a threat.
    severity: p.altitudeKm > 20_000 ? 'high' : p.altitudeKm > 1_000 ? 'medium' : 'low',
    value: p.altitudeKm,
    data: p,
  }));

  return {
    id: 'satellites',
    name: 'Satellites',
    enabled: false,
    type: 'scatter',
    zIndex: 62,
    data: () => data,
    tooltip: (datum) => {
      const p = datum.data as SatellitePosition;
      return {
        title: p.name,
        subtitle: `Satellite · ${SATELLITE_CATEGORY_LABEL[p.category]}`,
        rows: [
          { label: 'Altitude', value: `${Math.round(p.altitudeKm).toLocaleString()} km` },
          { label: 'Velocity', value: `${p.velocityKmS.toFixed(2)} km/s` },
          { label: 'Period', value: p.periodMin == null ? '—' : `${p.periodMin.toFixed(1)} min` },
          { label: 'Sub-point', value: `${p.lat.toFixed(2)}°, ${p.lon.toFixed(2)}°` },
        ],
        note: SATELLITE_DISCLAIMER,
      };
    },
  };
}
