import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

// GET /api/orderflow/trades?symbol=AAPL&from=…&to=…&limit=600&venue=
//
// Raw stored prints for the tape/ladder/TPO dock. Newest first. This endpoint
// never invents prints: an empty window returns an empty list with a reason.

const MAX_TRADES = 5_000;

function parseTime(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
    if (!symbol) {
      return NextResponse.json({ trades: [], reason: "symbol required" }, { status: 400 });
    }
    const now = Date.now();
    const from = parseTime(searchParams.get("from"), now - 24 * 60 * 60_000);
    const to = parseTime(searchParams.get("to"), now + 60_000);
    const venue = (searchParams.get("venue") ?? "").trim();
    const requested = Number(searchParams.get("limit"));
    const limit = Number.isFinite(requested) && requested > 0
      ? Math.min(MAX_TRADES, Math.floor(requested))
      : 600;

    const rows = await prisma.tradeTick.findMany({
      where: {
        symbol,
        ...(venue ? { venue } : {}),
        ts: { gte: new Date(from), lte: new Date(to) },
      },
      orderBy: { ts: "desc" },
      take: limit,
      select: { ts: true, price: true, qty: true, side: true, venue: true },
    });

    return NextResponse.json({
      symbol,
      from,
      to,
      venue: venue || null,
      count: rows.length,
      truncated: rows.length >= limit,
      trades: rows.map((row) => ({
        ts: row.ts.getTime(),
        price: row.price,
        qty: row.qty,
        side: row.side === "sell" ? "sell" : "buy",
        venue: row.venue,
      })),
      reason:
        rows.length > 0
          ? null
          : "no stored prints in this window — enable the orderflow collector",
    });
  } catch (err) {
    console.error("[api/orderflow/trades] error:", err);
    return NextResponse.json({ trades: [], reason: "trades unavailable" }, { status: 500 });
  }
}
