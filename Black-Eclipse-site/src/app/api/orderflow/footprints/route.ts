import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  bucketMsForTimeframe,
  footprintFromTrades,
  type StoredTrade,
} from "@/lib/orderflow/footprints";

export const dynamic = "force-dynamic";

// GET /api/orderflow/footprints?symbol=BTCUSDT&timeframe=1m&from=…&to=…&venue=
//
// Reads stored TradeTick prints and returns bucketed footprint columns. The
// canvas engine draws these cells; the same shape feeds the Python core. This
// endpoint never invents prints: an empty window is an empty column list with a
// reason, not a synthetic footprint.

const MAX_TRADES = 120_000;
const MAX_COLUMNS = 400;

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
      return NextResponse.json({ columns: [], reason: "symbol required" }, { status: 400 });
    }
    const timeframe = (searchParams.get("timeframe") ?? "1m").toLowerCase();
    const bucketMs = bucketMsForTimeframe(timeframe);
    const now = Date.now();
    const from = parseTime(searchParams.get("from"), now - 24 * 60 * 60_000);
    const to = parseTime(searchParams.get("to"), now + 60_000);
    const venue = (searchParams.get("venue") ?? "").trim();
    const requestedStep = Number(searchParams.get("priceStep"));

    const rows = await prisma.tradeTick.findMany({
      where: {
        symbol,
        ...(venue ? { venue } : {}),
        ts: { gte: new Date(from), lte: new Date(to) },
      },
      orderBy: { ts: "asc" },
      take: MAX_TRADES,
      select: { ts: true, price: true, qty: true, side: true },
    });

    if (rows.length === 0) {
      return NextResponse.json({
        symbol,
        timeframe,
        bucketMs,
        columns: [],
        trades: 0,
        derived: false,
        reason: "no stored prints in this window — enable the orderflow collector",
      });
    }

    const trades: StoredTrade[] = rows.map((row) => ({
      ts: row.ts.getTime(),
      price: row.price,
      qty: row.qty,
      side: row.side === "sell" ? "sell" : "buy",
    }));

    const result = footprintFromTrades(trades, {
      bucketMs,
      step: Number.isFinite(requestedStep) && requestedStep > 0 ? requestedStep : undefined,
      maxColumns: MAX_COLUMNS,
    });

    return NextResponse.json({
      symbol,
      timeframe,
      venue: venue || null,
      bucketMs: result.bucketMs,
      step: result.step,
      trades: result.trades,
      derived: result.derived,
      truncated: rows.length >= MAX_TRADES || result.columns.length >= MAX_COLUMNS,
      columns: result.columns.map((column) => ({
        start: column.start,
        end: column.end,
        buy: column.buy,
        sell: column.sell,
        delta: column.delta,
        poc: column.poc,
        high: column.high,
        low: column.low,
        levels: column.levels.map((level) => ({
          price: level.price,
          buy: level.buy,
          sell: level.sell,
          buyCount: level.buyCount,
          sellCount: level.sellCount,
        })),
      })),
    });
  } catch (err) {
    console.error("[api/orderflow/footprints] error:", err);
    return NextResponse.json({ columns: [], reason: "footprints unavailable" }, { status: 500 });
  }
}
