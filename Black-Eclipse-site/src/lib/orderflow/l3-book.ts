// Free L3 / per-order book connector (no API key).
//
// Coinbase Exchange's public REST endpoint
//   GET https://api.exchange.coinbase.com/products/{product}/book?level=3
// returns the full order book as individual resting orders `[price, size,
// order_id]` (level 3 = MBO-style). Coinbase's market-data API is public and
// does not require authentication. Other crypto venues (Binance/Bybit/OKX)
// only expose aggregated depth, so this connector explicitly names its source
// and returns unavailable if Coinbase does not list the product.
//
// Pure normalisers keep the queue inspector testable without network access.

export interface L3Order {
  price: number;
  size: number;
  orderId: string;
}

export interface L3BookSnapshot {
  available: boolean;
  source: string;
  product: string;
  ts: number;
  sequence: number | null;
  bids: L3Order[];
  asks: L3Order[];
  /** Price levels represented on each side. */
  bidLevels: number;
  askLevels: number;
  /** Individual resting orders on each side. */
  bidOrders: number;
  askOrders: number;
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  reason: string | null;
}

function num(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function parseSide(raw: unknown): L3Order[] {
  if (!Array.isArray(raw)) return [];
  const out: L3Order[] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 3) continue;
    const price = num(entry[0]);
    const size = num(entry[1]);
    const orderId = entry[2] != null ? String(entry[2]) : '';
    if (price == null || size == null || price <= 0 || size <= 0 || !orderId) continue;
    out.push({ price, size, orderId });
  }
  return out;
}

/** Resolve a chart symbol to a Coinbase Exchange USD product (BTC-USD). */
export function coinbaseProduct(symbol: string): string {
  const raw = String(symbol || '').trim().toUpperCase();
  if (/^[A-Z0-9]+-[A-Z0-9]+$/.test(raw)) return raw;
  const compact = raw.replace(/[^A-Z0-9]/g, '');
  for (const quote of ['USDT', 'USDC', 'BUSD', 'USD']) {
    if (compact.endsWith(quote) && compact.length > quote.length) {
      return `${compact.slice(0, -quote.length)}-USD`;
    }
  }
  return compact ? `${compact}-USD` : '';
}

/** Normalise Coinbase's level-3 book JSON into a queue-friendly snapshot. */
export function normalizeCoinbaseL3Book(
  raw: unknown,
  product: string,
  now = Date.now()
): L3BookSnapshot {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const bids = parseSide(body.bids).sort((a, b) => b.price - a.price);
  const asks = parseSide(body.asks).sort((a, b) => a.price - b.price);
  const bestBid = bids.length ? Math.max(...bids.map((order) => order.price)) : null;
  const bestAsk = asks.length ? Math.min(...asks.map((order) => order.price)) : null;
  const available = bids.length > 0 || asks.length > 0;
  return {
    available,
    source: 'coinbase-l3',
    product,
    ts: now,
    sequence: num(body.sequence),
    bids,
    asks,
    bidLevels: new Set(bids.map((order) => order.price)).size,
    askLevels: new Set(asks.map((order) => order.price)).size,
    bidOrders: bids.length,
    askOrders: asks.length,
    bestBid,
    bestAsk,
    spread: bestBid != null && bestAsk != null ? bestAsk - bestBid : null,
    reason: available ? null : `Coinbase returned no level-3 orders for ${product}`,
  };
}

export interface PriceQueue {
  price: number;
  size: number;
  orders: L3Order[];
}

/** Group individual orders by price (queue priority order preserved). */
export function priceQueues(orders: readonly L3Order[], side: 'bid' | 'ask'): PriceQueue[] {
  const map = new Map<number, L3Order[]>();
  for (const order of orders) {
    const list = map.get(order.price) ?? [];
    list.push(order);
    map.set(order.price, list);
  }
  return [...map.entries()]
    .map(([price, list]) => ({
      price,
      size: list.reduce((sum, order) => sum + order.size, 0),
      orders: list,
    }))
    .sort((a, b) => (side === 'bid' ? b.price - a.price : a.price - b.price));
}

/** Totals used by the L3 panel header (orders, size) at a given price. */
export function queueAtPrice(orders: readonly L3Order[], price: number): { orders: L3Order[]; size: number } {
  const matched = orders.filter((order) => order.price === price);
  return { orders: matched, size: matched.reduce((sum, order) => sum + order.size, 0) };
}

export function unavailableL3(product: string, reason: string): L3BookSnapshot {
  return {
    available: false,
    source: 'coinbase-l3',
    product,
    ts: Date.now(),
    sequence: null,
    bids: [],
    asks: [],
    bidLevels: 0,
    askLevels: 0,
    bidOrders: 0,
    askOrders: 0,
    bestBid: null,
    bestAsk: null,
    spread: null,
    reason,
  };
}
