import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { bigPrints, buildLadder, buildTape, summarizeFlow, valueArea, type TradePrint } from "@/lib/orderflow/tape";

export const dynamic = "force-dynamic";

const MAX_TRADES = 120_000;

function parseTime(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// GET /api/orderflow/tape?symbol=&from=&to=&venue=&limit=&minNotional=
// Recent prints (newest first), ladder, big prints, value area and flow summary.
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
    if (!symbol) return NextResponse.json({ available: false, reason: "symbol required", trades: [] }, { status: 400 });
    const now = Date.now();
    const from = parseTime(searchParams.get("from"), now - 24 * 60 * 60_000);
    const to = parseTime(searchParams.get("to"), now + 60_000);
    const venue = (searchParams.get("venue") ?? "").trim();
    const requestedLimit = Number(searchParams.get("limit"));
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.min(10_000, Math.floor(requestedLimit)) : 500;
    const requestedMin = Number(searchParams.get("minNotional"));
    const minNotional = Number.isFinite(requestedMin) && requestedMin >= 0 ? requestedMin : 100_000;

    const rows = await prisma.tradeTick.findMany({
      where: { symbol, ...(venue ? { venue } : {}), ts: { gte: new Date(from), lte: new Date(to) } },
      orderBy: { ts: "asc" },
      take: MAX_TRADES,
      select: { ts: true, price: true, qty: true, side: true, venue: true },
    });
    if (rows.length === 0) {
      return NextResponse.json({
        available: false, symbol, venue: venue || null, from, to, tape: [], bigPrints: [],
        ladder: buildLadder([], {}), valueArea: valueArea(buildLadder([], {})),
        flow: summarizeFlow([]), reason: "no stored prints in this window — enable the orderflow collector",
        derived: false, source: "jdds",
      });
    }
    const trades: TradePrint[] = rows.map((row) => ({
      ts: row.ts.getTime(), price: row.price, qty: row.qty, side: row.side === "sell" ? "sell" : "buy",
    }));
    const ladder = buildLadder(trades, { maxLevels: 200 });
    return NextResponse.json({
      available: true,
      symbol,
      venue: rows[0]?.venue ?? venue ?? null,
      from,
      to,
      derived: false,
      source: "jdds",
      trades: rows.length,
      truncated: rows.length >= MAX_TRADES,
      tape: buildTape(trades, limit),
      bigPrints: bigPrints(trades, minNotional, 100),
      ladder,
      valueArea: valueArea(ladder),
      flow: summarizeFlow(trades),
      retrievedAt: new Date().toISOString(),
      freshness: "historical",
    });
  } catch (err) {
    console.error("[api/orderflow/tape] error:", err);
    return NextResponse.json({ available: false, reason: "tape unavailable", tape: [] }, { status: 500 });
  }
}
