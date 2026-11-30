// ── Investor Eye — live AIS vessels ─────────────────────────────────────────
// Optional live vessel positions via AISStream. The key is operator-supplied in
// Settings and stored in the existing encrypted vault; no key is bundled.
//
// The server samples a short WebSocket window around the tracked chokepoints and
// ports, dedupes by MMSI, and returns a bounded snapshot. It is explicitly a
// SAMPLE, not a complete global AIS picture: AISStream's free tier and receiver
// coverage are partial, and vessels can go dark.

import type { MapLayer, LayerDatum } from './types';

export interface AisNode {
  mmsi: string;
  name: string;
  lat: number;
  lon: number;
  /** Speed over ground, knots. */
  sog: number | null;
  /** Course over ground, degrees. */
  cog: number | null;
  /** True heading, degrees. */
  heading: number | null;
  /** AIS navigational status code, when supplied. */
  navStatus: number | null;
  /** Provider observation time (ISO). */
  time: string | null;
}

export interface AisPayload {
  generatedAt: string;
  status: 'ok' | 'unavailable' | 'key_required';
  source: 'AISSTREAM';
  nodes: AisNode[];
  error: string | null;
  attribution: string;
  disclaimer: string;
}

export const AIS_ATTRIBUTION =
  'Live AIS sample via AISStream (aisstream.io). Coverage is partial; vessels can go dark.';

export const AIS_DISCLAIMER =
  'A short live sample around key chokepoints/ports, deduped by MMSI. It is not a complete global vessel picture and is not for navigation.';

export const AIS_NAV_STATUS: Record<number, string> = {
  0: 'Under way using engine',
  1: 'At anchor',
  2: 'Not under command',
  3: 'Restricted manoeuvrability',
  4: 'Constrained by draught',
  5: 'Moored',
  6: 'Aground',
  7: 'Fishing',
  8: 'Under way sailing',
  9: 'Reserved',
  10: 'Reserved',
  11: 'Towing astern',
  12: 'Pushing ahead',
  13: 'Reserved',
  14: 'AIS-SART',
  15: 'Undefined',
};

export function aisStatusLabel(code: number | null): string {
  if (code == null) return 'Unknown';
  return AIS_NAV_STATUS[code] ?? `Status ${code}`;
}

export function buildAisLayer(
  nodes: AisNode[],
  onSelect?: (node: AisNode) => void,
): MapLayer {
  const data: LayerDatum[] = nodes
    .filter((n) => Number.isFinite(n.lat) && Number.isFinite(n.lon)
      && n.lat >= -90 && n.lat <= 90 && n.lon >= -180 && n.lon <= 180)
    .map((node) => ({
      id: node.mmsi,
      lon: node.lon,
      lat: node.lat,
      label: node.name || node.mmsi,
      // Moving vessels read brighter; moored/anchor are low.
      severity: (node.sog ?? 0) >= 8 ? 'high' : (node.sog ?? 0) >= 2 ? 'medium' : 'low',
      value: Math.min(1, (node.sog ?? 0) / 20),
      data: node,
    }));

  return {
    id: 'ais',
    name: 'Live AIS',
    enabled: false,
    type: 'scatter',
    zIndex: 58,
    data: () => data,
    tooltip: (datum) => {
      const node = datum.data as AisNode;
      return {
        title: node.name || `MMSI ${node.mmsi}`,
        subtitle: `MMSI ${node.mmsi} · live AIS sample`,
        rows: [
          { label: 'Speed', value: node.sog == null ? '—' : `${node.sog.toFixed(1)} kn` },
          { label: 'Course', value: node.cog == null ? '—' : `${Math.round(node.cog)}°` },
          { label: 'Heading', value: node.heading == null ? '—' : `${Math.round(node.heading)}°` },
          { label: 'Status', value: aisStatusLabel(node.navStatus) },
          { label: 'Observed', value: node.time ?? '—' },
        ],
        note: 'AISStream sample. Partial coverage; not for navigation.',
      };
    },
    onClick: onSelect ? (datum) => onSelect(datum.data as AisNode) : undefined,
  };
}
