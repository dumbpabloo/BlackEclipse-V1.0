// Persisted depth-history segment store.
//
// DepthSnapshot rows are batch-encoded into compact segments keyed by
// (symbol, venue, resMs, aligned segment start ts). The depth-map route reads
// segments (and lazily ingests stored raw snapshots when none exist yet); the
// retention job writes segments before pruning raw snapshots and prunes old
// segments by policy.

import type { DepthSnapshotRow } from './depth-map';

export const DEPTH_SEGMENT_FORMAT = 'lsdm-json-v1';
export const DEPTH_HISTORY_DEFAULT_RES_MS = 10_000;
export const DEPTH_HISTORY_DEFAULT_MAX_DAYS = 90;

export interface DepthHistorySnapshot {
  ts: number;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
}

export interface DecodedDepthSegment {
  version: 1;
  resMs: number;
  snapshots: DepthHistorySnapshot[];
}

export interface DepthHistoryStorageStats {
  segments: number;
  snapshots: number;
  written: number;
  skipped: number;
  /** Latest snapshot timestamp read from the raw store (null when none). */
  maxTs: number | null;
  /** True when the raw query hit maxSnapshots and more rows may remain. */
  truncated: boolean;
}

/** Segment width: 1s res -> 60s, 10s -> 10m, 60s -> 1h (at least 60s). */
export function segmentSpanMs(resMs: number): number {
  const res = Number.isFinite(resMs) && resMs > 0 ? Math.floor(resMs) : DEPTH_HISTORY_DEFAULT_RES_MS;
  return Math.max(60_000, res * 60);
}

export function segmentStart(ts: number, resMs: number): number {
  const span = segmentSpanMs(resMs);
  return Math.floor(ts / span) * span;
}

/** Parse Prisma `DepthSnapshot.bids/asks` JSON text (or an already-parsed array). */
export function parseDepthLevels(raw: unknown): Array<[number, number]> {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  const out: Array<[number, number]> = [];
  for (const entry of parsed) {
    let price: number;
    let qty: number;
    if (Array.isArray(entry) && entry.length >= 2) {
      price = Number(entry[0]);
      qty = Number(entry[1]);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      price = Number(obj.price);
      qty = Number(obj.qty ?? obj.size);
    } else continue;
    if (Number.isFinite(price) && Number.isFinite(qty) && price > 0 && qty > 0) out.push([price, qty]);
  }
  return out;
}

function normalizeSnapshots(snapshots: DepthHistorySnapshot[]): DepthHistorySnapshot[] {
  const byTs = new Map<number, DepthHistorySnapshot>();
  for (const snap of snapshots) {
    const ts = Number(snap.ts);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const bids = parseDepthLevels(snap.bids);
    const asks = parseDepthLevels(snap.asks);
    if (bids.length === 0 && asks.length === 0) continue;
    byTs.set(ts, { ts, bids, asks });
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

/** Compact versioned segment payload (JSON string). */
export function encodeDepthSegment(snapshots: DepthHistorySnapshot[], resMs: number): string {
  const normalized = normalizeSnapshots(snapshots);
  const payload = {
    v: 1,
    res: Math.max(1, Math.floor(resMs)),
    s: normalized.map((snap) => [
      snap.ts,
      snap.bids.map(([price, qty]) => [price, qty]),
      snap.asks.map(([price, qty]) => [price, qty]),
    ]),
  };
  return JSON.stringify(payload);
}

export function decodeDepthSegment(payload: string | null | undefined): DecodedDepthSegment {
  if (typeof payload !== 'string' || !payload.trim()) throw new Error('empty depth segment payload');
  let parsed: unknown;
  try { parsed = JSON.parse(payload); } catch { throw new Error('depth segment payload is not valid JSON'); }
  if (!parsed || typeof parsed !== 'object') throw new Error('depth segment payload must be an object');
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) throw new Error(`unsupported depth segment version ${String(obj.v)}`);
  const resMs = Number(obj.res);
  if (!Number.isFinite(resMs) || resMs <= 0) throw new Error('depth segment has no valid res');
  if (!Array.isArray(obj.s)) throw new Error('depth segment has no snapshot list');
  const snapshots: DepthHistorySnapshot[] = [];
  for (const row of obj.s) {
    if (!Array.isArray(row) || row.length < 3) throw new Error('malformed depth segment row');
    const ts = Number(row[0]);
    if (!Number.isFinite(ts) || ts <= 0) throw new Error('malformed depth segment timestamp');
    snapshots.push({ ts, bids: parseDepthLevels(row[1]), asks: parseDepthLevels(row[2]) });
  }
  snapshots.sort((a, b) => a.ts - b.ts);
  return { version: 1, resMs: Math.floor(resMs), snapshots };
}

export interface IngestDepthOptions {
  symbol?: string;
  venue?: string;
  from?: number;
  to?: number;
  resMs?: number;
  maxSnapshots?: number;
}

function prismaDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(Number(value) || String(value));
}

/**
 * Persist stored DepthSnapshot rows into DepthHistorySegment batches. Existing
 * segments are merged and de-duplicated by snapshot timestamp, so incremental
 * ingestion over the same window is idempotent.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function ingestDepthSnapshots(prisma: any, options: IngestDepthOptions = {}): Promise<DepthHistoryStorageStats> {
  const resMs = Number.isFinite(options.resMs) && (options.resMs as number) > 0
    ? Math.floor(options.resMs as number) : DEPTH_HISTORY_DEFAULT_RES_MS;
  const where: Record<string, unknown> = {};
  if (options.symbol) where.symbol = options.symbol.toUpperCase();
  if (options.venue) where.venue = options.venue;
  if (options.from != null || options.to != null) {
    where.ts = {
      ...(options.from != null ? { gte: new Date(options.from) } : {}),
      ...(options.to != null ? { lte: new Date(options.to) } : {}),
    };
  }
  const maxSnapshots = Math.max(1, Math.min(50_000, Math.floor(options.maxSnapshots ?? 20_000)));
  const rows = await prisma.depthSnapshot.findMany({
    where,
    orderBy: { ts: 'asc' },
    take: maxSnapshots,
    select: { symbol: true, venue: true, ts: true, bids: true, asks: true },
  });
  const stats: DepthHistoryStorageStats = { segments: 0, snapshots: 0, written: 0, skipped: 0, maxTs: null, truncated: false };
  if (!rows || rows.length === 0) return stats;
  stats.truncated = rows.length >= maxSnapshots;

  type Group = { symbol: string; venue: string; start: number; snapshots: DepthHistorySnapshot[] };
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const ts = prismaDate(row.ts).getTime();
    if (!Number.isFinite(ts)) { stats.skipped += 1; continue; }
    stats.maxTs = stats.maxTs == null ? ts : Math.max(stats.maxTs, ts);
    const symbol = String(row.symbol || '').toUpperCase();
    const venue = String(row.venue || '');
    if (!symbol || !venue) { stats.skipped += 1; continue; }
    const start = segmentStart(ts, resMs);
    const key = `${symbol}\u0000${venue}\u0000${start}`;
    let group = groups.get(key);
    if (!group) {
      group = { symbol, venue, start, snapshots: [] };
      groups.set(key, group);
    }
    const snap: DepthHistorySnapshot = { ts, bids: parseDepthLevels(row.bids), asks: parseDepthLevels(row.asks) };
    if (snap.bids.length === 0 && snap.asks.length === 0) { stats.skipped += 1; continue; }
    group.snapshots.push(snap);
    stats.snapshots += 1;
  }

  for (const group of groups.values()) {
    stats.segments += 1;
    const key = {
      symbol_venue_resMs_ts: {
        symbol: group.symbol, venue: group.venue, resMs, ts: new Date(group.start),
      },
    };
    const existing = await prisma.depthHistorySegment.findUnique({ where: key });
    let merged: DepthHistorySnapshot[] = group.snapshots;
    if (existing?.payload) {
      try {
        merged = [...decodeDepthSegment(existing.payload).snapshots, ...group.snapshots];
      } catch {
        merged = group.snapshots;
      }
    }
    merged = normalizeSnapshots(merged);
    if (merged.length === 0) continue;
    const payload = encodeDepthSegment(merged, resMs);
    const latest = merged[merged.length - 1].ts;
    const data = {
      symbol: group.symbol,
      venue: group.venue,
      ts: new Date(group.start),
      resMs,
      priceStep: Number(existing?.priceStep) > 0 ? Number(existing.priceStep) : 0,
      knownUntil: new Date(latest),
      format: DEPTH_SEGMENT_FORMAT,
      payload,
    };
    if (existing) {
      await prisma.depthHistorySegment.update({ where: key, data });
    } else {
      await prisma.depthHistorySegment.create({ data });
    }
    stats.written += 1;
  }
  return stats;
}

export interface ReadDepthHistoryOptions {
  symbol: string;
  venue?: string;
  from: number;
  to: number;
  resMs?: number;
}

export interface ReadDepthHistoryResult {
  snapshots: DepthSnapshotRow[];
  segments: number;
  latestKnownUntil: number | null;
  venues: string[];
}

/** Read and decode persisted segments covering [from, to] for a symbol. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readDepthHistory(prisma: any, options: ReadDepthHistoryOptions): Promise<ReadDepthHistoryResult> {
  const symbol = String(options.symbol || '').toUpperCase();
  const resMs = Number.isFinite(options.resMs) && (options.resMs as number) > 0
    ? Math.floor(options.resMs as number) : DEPTH_HISTORY_DEFAULT_RES_MS;
  const span = segmentSpanMs(resMs);
  const firstStart = Math.floor(options.from / span) * span;
  const lastStart = Math.floor(options.to / span) * span;
  const where: Record<string, unknown> = {
    symbol,
    resMs,
    ts: { gte: new Date(firstStart), lte: new Date(lastStart) },
  };
  if (options.venue) where.venue = options.venue;
  const rows = await prisma.depthHistorySegment.findMany({ where, orderBy: { ts: 'asc' } });
  const snapshots: DepthSnapshotRow[] = [];
  const venues = new Set<string>();
  let latestKnownUntil: number | null = null;
  let segments = 0;
  for (const row of rows ?? []) {
    let decoded: DecodedDepthSegment;
    try { decoded = decodeDepthSegment(row.payload); } catch { continue; }
    if (decoded.resMs !== resMs) continue;
    segments += 1;
    venues.add(String(row.venue));
    const known = prismaDate(row.knownUntil).getTime();
    if (Number.isFinite(known)) latestKnownUntil = Math.max(latestKnownUntil ?? 0, known);
    for (const snap of decoded.snapshots) {
      if (snap.ts < options.from || snap.ts > options.to) continue;
      snapshots.push({
        ts: snap.ts,
        bids: snap.bids.map(([price, qty]) => [price, qty] as [number, number]),
        asks: snap.asks.map(([price, qty]) => [price, qty] as [number, number]),
      });
    }
  }
  snapshots.sort((a, b) => a.ts - b.ts);
  return { snapshots, segments, latestKnownUntil, venues: [...venues] };
}
