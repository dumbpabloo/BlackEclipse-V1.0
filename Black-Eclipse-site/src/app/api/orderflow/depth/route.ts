import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

// GET /api/orderflow/depth?symbol=BTCUSDT&levels=50&venue=
//
// The latest stored book snapshot for the ladder pane. No snapshot means the
// ladder is explicitly unavailable (never a synthesised book from trades).

type Level = [number, number];

function parseLevels(raw: string, limit: number): Array<{ price: number; qty: number }> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, limit)
      .map((entry) => (Array.isArray(entry) ? [Number(entry[0]), Number(entry[1])] as Level : null))
      .filter((entry): entry is Level => Boolean(entry) && Number.isFinite(entry![0]) && Number.isFinite(entry![1]))
      .map(([price, qty]) => ({ price, qty }));
  } catch {
    return [];
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
    if (!symbol) {
      return NextResponse.json({ available: false, reason: "symbol required" }, { status: 400 });
    }
    const venue = (searchParams.get("venue") ?? "").trim();
    const requested = Number(searchParams.get("levels"));
    const levels = Number.isFinite(requested) && requested > 0 ? Math.min(200, Math.floor(requested)) : 50;

    const snapshot = await prisma.depthSnapshot.findFirst({
      where: { symbol, ...(venue ? { venue } : {}) },
      orderBy: { ts: "desc" },
      select: { ts: true, bids: true, asks: true, venue: true },
    });

    if (!snapshot) {
      return NextResponse.json({
        symbol,
        available: false,
        reason: "no stored depth for this symbol — the venue does not stream a book",
      });
    }

    const bids = parseLevels(snapshot.bids, levels);
    const asks = parseLevels(snapshot.asks, levels);
    const bestBid = bids[0]?.price ?? null;
    const bestAsk = asks[0]?.price ?? null;
    return NextResponse.json({
      symbol,
      available: true,
      ts: snapshot.ts.getTime(),
      venue: snapshot.venue,
      bids,
      asks,
      spread: bestBid != null && bestAsk != null ? bestAsk - bestBid : null,
      mid: bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null,
    });
  } catch (err) {
    console.error("[api/orderflow/depth] error:", err);
    return NextResponse.json({ available: false, reason: "depth unavailable" }, { status: 500 });
  }
}
