// ── Investor Eye — maritime chokepoints and ports ────────────────────────────
// Daily AIS-derived transit activity from IMF PortWatch. This is the missing
// physical-flow layer: an investor can see whether Hormuz, Suez, Malacca,
// Panama or a major container port is running above or below its recent
// baseline, and which industries depend on it.
//
// Provenance: UN Global Platform; IMF PortWatch (portwatch.imf.org).
// PortWatch is daily and trend-oriented, not minute-level AIS; crop it as an
// observed activity baseline, never as a live vessel count.
//
// All scoring here is deterministic and descriptive. Missing days are left
// missing; a baseline of zero yields `null`, not a fabricated percentage.

import { severityColor } from './layers';
import type { MapLayer, LayerDatum } from './types';

export type MaritimeKind = 'chokepoint' | 'port';
export type MaritimeStatus = 'constricted' | 'watch' | 'normal' | 'surging' | 'unavailable';

export interface MaritimeNode {
  id: string;
  kind: MaritimeKind;
  name: string;
  country?: string;
  iso3?: string;
  lon: number;
  lat: number;
  /** Latest observed daily transit calls. */
  latest: number | null;
  /** Latest observation date (YYYY-MM-DD). */
  date: string | null;
  /** Mean daily calls over the latest 7 observed days. */
  avg7: number | null;
  /** Mean daily calls over the preceding 7 observed days. */
  prior7: number | null;
  /** Percent change of avg7 vs prior7; null when prior7 is zero/unknown. */
  changePct: number | null;
  status: MaritimeStatus;
  /** Annual average vessel count from the reference layer, when present. */
  annualVessels?: number;
  /** Dominant traded industries, when the provider supplies them. */
  industries: string[];
  /** Latest day's estimated cargo capacity, when present. */
  capacity?: number | null;
  capacityTanker?: number | null;
}

export interface MaritimePayload {
  generatedAt: string;
  /** `ok` means at least one node normalized; `unavailable` means no data. */
  status: 'ok' | 'unavailable';
  source: 'IMF_PORTWATCH';
  nodes: MaritimeNode[];
  errors: string[];
  attribution: string;
  disclaimer: string;
}

export const MARITIME_ATTRIBUTION =
  'Sources: UN Global Platform; IMF PortWatch (portwatch.imf.org)';

export const MARITIME_DISCLAIMER =
  'Daily AIS-derived transit calls. PortWatch is trend-oriented, not minute-level; ' +
  'GPS jamming, transponder shutdowns and receiver coverage can bias counts. ' +
  'Status compares the latest 7 observed days with the previous 7 — it is not a forecast.';

export const MARITIME_STATUS_LABEL: Record<MaritimeStatus, string> = {
  constricted: 'CONSTRICTED',
  watch: 'WATCH',
  normal: 'NORMAL',
  surging: 'SURGING',
  unavailable: 'NO DATA',
};

export function maritimeStatus(changePct: number | null): MaritimeStatus {
  if (changePct == null) return 'unavailable';
  if (changePct <= -25) return 'constricted';
  if (changePct <= -10) return 'watch';
  if (changePct >= 20) return 'surging';
  return 'normal';
}

/** Map status to the shared event-severity vocabulary used by the map. */
export function maritimeSeverity(status: MaritimeStatus): 'critical' | 'high' | 'low' | 'medium' {
  if (status === 'constricted') return 'critical';
  if (status === 'watch') return 'high';
  if (status === 'surging') return 'medium';
  return 'low';
}

export function maritimeStatusColor(status: MaritimeStatus): string {
  return severityColor(maritimeSeverity(status));
}

/**
 * Turn normalized nodes into a map layer. Chokepoints use a diamond and ports a
 * square, so the two physical-flow roles are distinguishable without colour.
 */
export function buildMaritimeLayer(
  nodes: MaritimeNode[],
  kind: MaritimeKind,
  onSelect?: (node: MaritimeNode) => void,
): MapLayer {
  const filtered = nodes.filter((n) => n.kind === kind);
  const data: LayerDatum[] = filtered.map((node) => ({
    id: node.id,
    lon: node.lon,
    lat: node.lat,
    label: node.name,
    severity: maritimeSeverity(node.status),
    value: node.status === 'constricted' ? 1 : node.status === 'watch' ? 0.75 : node.status === 'surging' ? 0.55 : 0.3,
    data: node,
  }));

  return {
    id: kind === 'chokepoint' ? 'chokepoints' : 'ports',
    name: kind === 'chokepoint' ? 'Chokepoints' : 'Ports',
    enabled: false,
    type: 'scatter',
    zIndex: kind === 'chokepoint' ? 44 : 43,
    data: () => data,
    tooltip: (datum) => {
      const node = datum.data as MaritimeNode;
      const change = node.changePct == null
        ? '—'
        : `${node.changePct >= 0 ? '+' : ''}${node.changePct.toFixed(1)}%`;
      return {
        title: node.name,
        subtitle: [node.country, node.kind === 'chokepoint' ? 'maritime chokepoint' : 'port']
          .filter(Boolean).join(' · '),
        rows: [
          { label: 'Status', value: MARITIME_STATUS_LABEL[node.status] },
          { label: 'Latest day', value: node.latest == null ? '—' : `${node.latest} calls${node.date ? ` · ${node.date}` : ''}` },
          { label: '7-day avg', value: node.avg7 == null ? '—' : node.avg7.toFixed(1) },
          { label: 'vs prior 7d', value: change },
          ...(node.annualVessels ? [{ label: 'Annual vessels', value: node.annualVessels.toLocaleString() }] : []),
          ...(node.industries.length ? [{ label: 'Top industries', value: node.industries.join(', ') }] : []),
        ],
        note: 'IMF PortWatch daily AIS baseline. Observed activity, not a live vessel count.',
      };
    },
    onClick: onSelect ? (datum) => onSelect(datum.data as MaritimeNode) : undefined,
  };
}
