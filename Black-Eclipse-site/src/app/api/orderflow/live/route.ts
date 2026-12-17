import { NextResponse } from "next/server";
import { fetchVenueDepth, fetchVenueTrades, resolveVenueTarget } from "@/lib/orderflow/venues";

export const dynamic = "force-dynamic";

// GET /api/orderflow/live?symbol=BTCUSDT&limit=200&venue=binance|bybit|okx|mexc
//
// Public book and tape snapshot from the selected venue adapter (no key).
// Only listed pairs are answered; everything else is explicitly unavailable.
// This endpoint is read-only and never stores anything.

const MAX_TRADES = 500;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
  const venueParam = (searchParams.get("venue") ?? "").trim().toLowerCase();
  const target = resolveVenueTarget(symbol, venueParam || null);
  if (!target) {
    return NextResponse.json({
      available: false,
      reason: venueParam
        ? `no live orderflow for ${symbol} on ${venueParam} — supported public venues: binance, bybit, okx, mexc`
        : "no live book for this symbol — Binance lists crypto pairs only (or select venue=bybit|okx|mexc)",
      trades: [],
      depth: null,
    });
  }
  const limit = Math.min(MAX_TRADES, Math.max(20, Number(searchParams.get("limit")) || 200));
  try {
    const [trades, depth] = await Promise.all([
      fetchVenueTrades(target.venue, target.ticker, limit),
      fetchVenueDepth(target.venue, target.ticker, 100),
    ]);
    return NextResponse.json({
      available: trades.length > 0,
      symbol,
      ticker: target.ticker,
      venue: target.venue,
      ts: Date.now(),
      trades,
      depth,
      reason: trades.length ? null : `${target.venue} returned no prints for ${target.ticker}`,
    });
  } catch (err) {
    console.error("[api/orderflow/live] error:", err);
    return NextResponse.json({
      available: false,
      symbol,
      venue: target.venue,
      reason: `${target.venue} live orderflow unavailable${err instanceof Error ? ` (${err.message})` : ""}`,
      trades: [],
      depth: null,
    });
  }
}
