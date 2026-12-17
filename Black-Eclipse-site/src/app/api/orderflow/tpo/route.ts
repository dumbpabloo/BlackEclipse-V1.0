import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { buildTpo, type TradePrint } from "@/lib/orderflow/tape";

export const dynamic = "force-dynamic";

const MAX_TRADES = 120_000;

function parseTime(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// GET /api/orderflow/tpo?symbol=&from=&to=&venue=&bucketMs=&priceStep=&maxLevels=
// Time-price-opportunity profile from stored prints. Mirrors Python build_tpo.
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
    if (!symbol) return NextResponse.json({ available: false, reason: "symbol required" }, { status: 400 });
    const now = Date.now();
    const from = parseTime(searchParams.get("from"), now - 24 * 60 * 60_000);
    const to = parseTime(searchParams.get("to"), now + 60_000);
    const venue = (searchParams.get("venue") ?? "").trim();
    const bucketMs = Number(searchParams.get("bucketMs"));
    const requestedStep = Number(searchParams.get("priceStep"));
    const maxLevels = Number(searchParams.get("maxLevels"));

    const rows = await prisma.tradeTick.findMany({
      where: { symbol, ...(venue ? { venue } : {}), ts: { gte: new Date(from), lte: new Date(to) } },
      orderBy: { ts: "asc" },
      take: MAX_TRADES,
      select: { ts: true, price: true, qty: true, side: true, venue: true },
    });
    if (rows.length === 0) {
      return NextResponse.json({
        available: false, symbol, venue: venue || null, from, to,
        levels: [], periods: 0, poc: null, valueLow: null, valueHigh: null, total: 0,
        reason: "no stored prints in this window — enable the orderflow collector",
        derived: false, source: "jdds",
      });
    }
    const trades: TradePrint[] = rows.map((row) => ({
      ts: row.ts.getTime(), price: row.price, qty: row.qty, side: row.side === "sell" ? "sell" : "buy",
    }));
    const profile = buildTpo(trades, {
      ...(Number.isFinite(bucketMs) && bucketMs > 0 ? { bucketMs } : {}),
      ...(Number.isFinite(requestedStep) && requestedStep > 0 ? { step: requestedStep } : {}),
      ...(Number.isFinite(maxLevels) && maxLevels > 0 ? { maxLevels: Math.floor(maxLevels) } : {}),
    });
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
      ...profile,
      retrievedAt: new Date().toISOString(),
      freshness: "historical",
    });
  } catch (err) {
    console.error("[api/orderflow/tpo] error:", err);
    return NextResponse.json({ available: false, reason: "tpo unavailable", levels: [] }, { status: 500 });
  }
}
