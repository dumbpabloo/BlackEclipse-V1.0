// Live venue stream → JDdS persistence buffer.
//
// The SSE `/api/orderflow/stream` route feeds every venue (Binance, Bybit, OKX,
// MEXC, Hyperliquid) into this buffer. Trades and depth snapshots are
// normalized to the `TradeTick` / `DepthSnapshot` shapes, deduped across
// reconnects and overlapping SSE clients, and flushed in small batches so the
// retention job can roll them up and build depth-history segments.
//
// Pure buffer logic lives here so it is testable without Prisma; the route
// injects the actual writer.

import type { DepthSnapshotInput, TradeTickInput } from '@/lib/orderflow/normalize';
import { dedupeTrades } from '@/lib/orderflow/normalize';
import type { VenueDepth, VenueTrade } from '@/lib/orderflow/venues';

export interface StreamPersistBuffer {
  trades: TradeTickInput[];
  depth: DepthSnapshotInput[];
  /** Bounded LRU of recently seen trade keys (shared across flushes). */
  seen: Set<string>;
  seenOrder: string[];
  droppedSeen: number;
}

const SEEN_LIMIT = 50_000;
const MAX_BUFFER = 5_000;

export function createStreamPersistBuffer(): StreamPersistBuffer {
  return { trades: [], depth: [], seen: new Set(), seenOrder: [], droppedSeen: 0 };
}

function rememberSeen(buffer: StreamPersistBuffer, key: string): boolean {
  if (buffer.seen.has(key)) return false;
  buffer.seen.add(key);
  buffer.seenOrder.push(key);
  if (buffer.seenOrder.length > SEEN_LIMIT) {
    const old = buffer.seenOrder.shift();
    if (old) buffer.seen.delete(old);
  }
  return true;
}

/** Normalize venue trades into stored ticks, skipping duplicates. */
export function bufferVenueTrades(
  buffer: StreamPersistBuffer,
  trades: readonly VenueTrade[],
  symbol: string
): number {
  const upper = symbol.trim().toUpperCase();
  let added = 0;
  for (const trade of trades) {
    if (!Number.isFinite(trade.ts) || !Number.isFinite(trade.price) || !Number.isFinite(trade.qty)) continue;
    if (trade.price <= 0 || trade.qty <= 0) continue;
    const tradeId = trade.tradeId ? String(trade.tradeId) : undefined;
    const key = tradeId
      ? `${trade.venue}|${upper}|${tradeId}`
      : `${trade.venue}|${upper}|${trade.ts}|${trade.price}|${trade.qty}|${trade.side}`;
    if (!rememberSeen(buffer, key)) continue;
    buffer.trades.push({
      symbol: upper,
      venue: trade.venue,
      ts: trade.ts,
      price: trade.price,
      qty: trade.qty,
      side: trade.side,
      tradeId,
    });
    added += 1;
  }
  if (buffer.trades.length > MAX_BUFFER) {
    buffer.trades.splice(0, buffer.trades.length - MAX_BUFFER);
  }
  return added;
}

/** Normalize a venue depth snapshot into a stored snapshot. */
export function bufferVenueDepth(
  buffer: StreamPersistBuffer,
  depth: VenueDepth | null | undefined,
  symbol: string
): boolean {
  if (!depth || !depth.available) return false;
  const upper = symbol.trim().toUpperCase();
  const asLevels = (rows: Array<{ price: number; qty: number }>): Array<[number, number]> =>
    rows
      .filter((r) => Number.isFinite(r.price) && Number.isFinite(r.qty) && r.price > 0 && r.qty >= 0)
      .slice(0, 100)
      .map((r) => [r.price, r.qty] as [number, number]);
  const bids = asLevels(depth.bids);
  const asks = asLevels(depth.asks);
  if (bids.length === 0 && asks.length === 0) return false;
  const ts = Number.isFinite(depth.ts) ? depth.ts : Date.now();
  // Throttle identical-second snapshots from overlapping streams.
  const key = `depth|${depth.venue}|${upper}|${ts}`;
  if (!rememberSeen(buffer, key)) return false;
  buffer.depth.push({ symbol: upper, venue: depth.venue, ts, bids, asks });
  if (buffer.depth.length > 500) buffer.depth.splice(0, buffer.depth.length - 500);
  return true;
}

/** Drain buffered rows for one write; trades are deduped one last time. */
export function drainStreamPersistBuffer(buffer: StreamPersistBuffer): {
  trades: TradeTickInput[];
  depth: DepthSnapshotInput[];
} {
  const trades = dedupeTrades(buffer.trades.splice(0, buffer.trades.length));
  const depth = buffer.depth.splice(0, buffer.depth.length);
  return { trades, depth };
}

/** Enabled by default; set ORDERFLOW_STREAM_PERSIST=0 to keep the stream read-only. */
export function streamPersistenceEnabled(): boolean {
  return process.env.ORDERFLOW_STREAM_PERSIST !== '0';
}
