import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { hasRecentTrades } from "@/lib/orderflow/normalize";

export const dynamic = "force-dynamic";

// GET /api/orderflow/capabilities?symbol=BTCUSDT&market=CRYPTO
//
// The Charts page gates its orderflow studies on THIS answer: a study renders
// only when the vault actually holds prints/depth for the instrument. A symbol
// with no rows (every equity today) gets `false` and the rail stays hidden — no
// dead toggles, no fabricated orderflow.

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
    if (!symbol) return NextResponse.json({ trades: false, depth: false, reason: "symbol required" });

    const [tradeCount, depthCount, latestTrade, latestDepth] = await Promise.all([
      prisma.tradeTick.count({ where: { symbol } }),
      prisma.depthSnapshot.count({ where: { symbol } }),
      prisma.tradeTick.findFirst({ where: { symbol }, orderBy: { ts: "desc" }, select: { ts: true, venue: true } }),
      prisma.depthSnapshot.findFirst({ where: { symbol }, orderBy: { ts: "desc" }, select: { ts: true, venue: true } }),
    ]);

    const latestTradeTs = latestTrade?.ts?.getTime() ?? null;
    return NextResponse.json({
      symbol,
      trades: tradeCount > 0,
      depth: depthCount > 0,
      tradesFresh: hasRecentTrades(latestTradeTs),
      tradeCount,
      depthCount,
      venue: latestTrade?.venue ?? latestDepth?.venue ?? null,
      latestTradeAt: latestTrade?.ts?.toISOString() ?? null,
      latestDepthAt: latestDepth?.ts?.toISOString() ?? null,
      reason:
        tradeCount > 0
          ? null
          : "no stored prints for this symbol — enable the orderflow collector (docs/charting-and-orderflow.md §4.8 P0)",
    });
  } catch (err) {
    console.error("[api/orderflow/capabilities] error:", err);
    return NextResponse.json({ trades: false, depth: false, reason: "capabilities unavailable" });
  }
}
