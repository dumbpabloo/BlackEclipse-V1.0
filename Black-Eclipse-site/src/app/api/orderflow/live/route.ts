import { NextResponse } from "next/server";
import { binanceSymbol } from "@/lib/chart/providers/binance-klines";

export const dynamic = "force-dynamic";

// GET /api/orderflow/live?symbol=BTCUSDT&limit=200
//
// A live public book and tape straight from Binance (no key): the DOM and tape
// panels work on a fresh install without the opt-in collector. Only Binance-
// listed pairs are answered; everything else is explicitly unavailable. This
// endpoint is read-only and never stores anything.

const MAX_TRADES = 500;

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
  const ticker = binanceSymbol(symbol);
  if (!ticker) {
    return NextResponse.json({
      available: false,
      reason: "no live book for this symbol — Binance lists crypto pairs only",
      trades: [],
      depth: null,
    });
  }
  const limit = Math.min(MAX_TRADES, Math.max(20, Number(searchParams.get("limit")) || 200));
  try {
    const [tapeRes, bookRes] = await Promise.all([
      fetch(`https://api.binance.com/api/v3/trades?symbol=${ticker}&limit=${limit}`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      }),
      fetch(`https://api.binance.com/api/v3/depth?symbol=${ticker}&limit=100`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      }),
    ]);
    if (!tapeRes.ok || !bookRes.ok) {
      return NextResponse.json({
        available: false,
        reason: `Binance returned ${tapeRes.status}/${bookRes.status}`,
        trades: [],
        depth: null,
      });
    }
    const tape = (await tapeRes.json()) as Array<Record<string, unknown>>;
    const book = (await bookRes.json()) as { bids?: unknown; asks?: unknown; lastUpdateId?: number };
    const trades = (Array.isArray(tape) ? tape : []).map((row) => ({
      ts: num(row.time),
      price: num(row.price),
      qty: num(row.qty),
      // isBuyerMaker = the buyer was passive, so the taker sold into the bid.
      side: row.isBuyerMaker === true ? ("sell" as const) : ("buy" as const),
      tradeId: String(row.id ?? ""),
      venue: "binance",
    }));
    const levels = (raw: unknown): Array<{ price: number; qty: number }> =>
      (Array.isArray(raw) ? raw : [])
        .map((level) => (Array.isArray(level) ? { price: num(level[0]), qty: num(level[1]) } : null))
        .filter((level): level is { price: number; qty: number } => Boolean(level) && level!.price > 0);
    return NextResponse.json({
      available: trades.length > 0,
      symbol,
      ticker,
      venue: "binance",
      ts: Date.now(),
      trades,
      depth: {
        available: true,
        ts: Date.now(),
        venue: "binance",
        bids: levels(book.bids),
        asks: levels(book.asks),
      },
      reason: trades.length ? null : "Binance returned no prints",
    });
  } catch (err) {
    console.error("[api/orderflow/live] error:", err);
    return NextResponse.json({ available: false, reason: "live orderflow unavailable", trades: [], depth: null });
  }
}
