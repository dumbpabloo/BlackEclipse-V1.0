// ── Orderflow ingestion: wire → stored shape ─────────────────────────────────
// Venue streams differ; the stored TradeTick/DepthSnapshot rows do not. These
// normalizers are pure so the collector and the tests agree about what a print
// becomes. They never invent a side or a timestamp: an unparseable message is
// dropped (null), not stored as a zero.

export interface TradeTickInput {
  symbol: string;
  venue: string;
  ts: number; // epoch ms
  price: number;
  qty: number;
  side: 'buy' | 'sell';
  tradeId?: string;
}

export interface DepthSnapshotInput {
  symbol: string;
  venue: string;
  ts: number;
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
}

function finite(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

/**
 * Binance `aggTrade` (combined stream payload `.data`) → a tick.
 * `m` is "buyer is maker": true means the taker sold, so the side is sell.
 */
export function normalizeBinanceAggTrade(
  raw: unknown,
  symbol: string,
  venue = 'binance'
): TradeTickInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const event = raw as Record<string, unknown>;
  const price = finite(event.p);
  const qty = finite(event.q);
  const ts = finite(event.T) ?? finite(event.E);
  if (price == null || qty == null || ts == null || price <= 0 || qty <= 0) return null;
  return {
    symbol: symbol.toUpperCase(),
    venue,
    ts,
    price,
    qty,
    side: event.m === true ? 'sell' : 'buy',
    tradeId: event.a != null ? String(event.a) : undefined,
  };
}

/** Binance `depth20@100ms` partial book → a snapshot (top N levels kept). */
export function normalizeBinanceDepth(
  raw: unknown,
  symbol: string,
  venue = 'binance',
  maxLevels = 50
): DepthSnapshotInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const event = raw as Record<string, unknown>;
  const bids = normalizeLevels(event.bids, maxLevels);
  const asks = normalizeLevels(event.asks, maxLevels);
  if (bids.length === 0 && asks.length === 0) return null;
  return {
    symbol: symbol.toUpperCase(),
    venue,
    ts: Date.now(),
    bids,
    asks,
  };
}

function normalizeLevels(raw: unknown, maxLevels: number): Array<[number, number]> {
  if (!Array.isArray(raw)) return [];
  const levels: Array<[number, number]> = [];
  for (const entry of raw.slice(0, Math.max(0, maxLevels))) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const price = finite(entry[0]);
    const qty = finite(entry[1]);
    if (price == null || qty == null || price <= 0 || qty < 0) continue;
    levels.push([price, qty]);
  }
  return levels;
}

/** Dedupe a batch by venue id, or by the full print when no id exists. */
export function dedupeTrades(trades: TradeTickInput[], limit = 5000): TradeTickInput[] {
  const seen = new Set<string>();
  const out: TradeTickInput[] = [];
  for (const trade of trades) {
    const key = trade.tradeId
      ? `${trade.venue}|${trade.symbol}|${trade.tradeId}`
      : `${trade.venue}|${trade.symbol}|${trade.ts}|${trade.price}|${trade.qty}|${trade.side}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trade);
    if (out.length >= limit) break;
  }
  return out;
}

/** True when a stored row set is fresh enough to enable orderflow panes. */
export function hasRecentTrades(latestTs: number | null, now = Date.now(), maxAgeMs = 15 * 60_000): boolean {
  return latestTs != null && Number.isFinite(latestTs) && now - latestTs <= maxAgeMs;
}
