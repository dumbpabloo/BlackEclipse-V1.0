import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { volumeProfile } from "@/lib/chart/orderflow/profile";
import { derivePriceStep, type StoredTrade } from "@/lib/orderflow/footprints";

export const dynamic = "force-dynamic";

const MAX_TRADES = 120_000;

function parseTime(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// GET /api/orderflow/profile?symbol=&from=&to=&venue=&mode=visible|session|anchored&step=&valueAreaPercent=
// Volume profile over stored trade prints (exact, derived:false). Empty window
// returns an explicit unavailable reason, never a synthetic profile.
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
    if (!symbol) return NextResponse.json({ available: false, reason: "symbol required" }, { status: 400 });
    const now = Date.now();
    const from = parseTime(searchParams.get("from"), now - 24 * 60 * 60_000);
    const to = parseTime(searchParams.get("to"), now + 60_000);
    const venue = (searchParams.get("venue") ?? "").trim();
    const mode = searchParams.get("mode") || "visible";
    const requestedStep = Number(searchParams.get("priceStep"));
    const valueAreaPercent = Number(searchParams.get("valueAreaPercent"));

    const rows = await prisma.tradeTick.findMany({
      where: { symbol, ...(venue ? { venue } : {}), ts: { gte: new Date(from), lte: new Date(to) } },
      orderBy: { ts: "asc" },
      take: MAX_TRADES,
      select: { ts: true, price: true, qty: true, side: true, venue: true },
    });
    if (rows.length === 0) {
      return NextResponse.json({
        available: false, symbol, venue: venue || null, from, to, mode,
        levels: [], reason: "no stored prints in this window — enable the orderflow collector",
        derived: false, source: "jdds",
      });
    }
    const stored: StoredTrade[] = rows.map((row) => ({
      ts: row.ts.getTime(), price: row.price, qty: row.qty, side: row.side === "sell" ? "sell" : "buy",
    }));
    const step = Number.isFinite(requestedStep) && requestedStep > 0 ? requestedStep : derivePriceStep(stored);
    const profile = volumeProfile(
      stored.map((t) => ({ time: t.ts, price: t.price, qty: t.qty, side: t.side })),
      {
        step,
        from,
        to,
        ...(Number.isFinite(valueAreaPercent) && valueAreaPercent > 0 ? { valueAreaPercent } : {}),
      }
    );
    return NextResponse.json({
      available: true,
      symbol,
      venue: rows[0]?.venue ?? venue ?? null,
      from,
      to,
      mode,
      derived: false,
      source: "jdds",
      step,
      trades: rows.length,
      truncated: rows.length >= MAX_TRADES,
      levels: profile.levels,
      buy: profile.buy,
      sell: profile.sell,
      total: profile.total,
      poc: profile.poc,
      valueArea: profile.valueArea,
      retrievedAt: new Date().toISOString(),
      freshness: "historical",
    });
  } catch (err) {
    console.error("[api/orderflow/profile] error:", err);
    return NextResponse.json({ available: false, reason: "profile unavailable", levels: [] }, { status: 500 });
  }
}
