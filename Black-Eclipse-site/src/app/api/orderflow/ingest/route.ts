import { NextResponse } from "next/server";
import { guardMutation } from "@/lib/api-guard";
import { prisma } from "@/lib/db";
import { dedupeTrades, type DepthSnapshotInput, type TradeTickInput } from "@/lib/orderflow/normalize";

export const dynamic = "force-dynamic";

// POST /api/orderflow/ingest — the write path for the orderflow collector.
//
// The collector (a venue WebSocket) normalizes prints and books, then posts a
// bounded batch here. JDdS writes stay in TypeScript, next to every other
// market-data write; Python/the UI read the same rows. Batches are capped and
// deduped so a reconnect cannot double-store a trade.

const MAX_TRADES = 5000;
const MAX_DEPTH = 100;

function asTrades(raw: unknown): TradeTickInput[] {
  if (!Array.isArray(raw)) return [];
  const out: TradeTickInput[] = [];
  for (const entry of raw.slice(0, MAX_TRADES)) {
    if (!entry || typeof entry !== "object") continue;
    const t = entry as Record<string, unknown>;
    const price = Number(t.price);
    const qty = Number(t.qty);
    const ts = Number(t.ts);
    const side = t.side === "sell" ? "sell" : t.side === "buy" ? "buy" : null;
    if (
      typeof t.symbol !== "string" ||
      typeof t.venue !== "string" ||
      !Number.isFinite(price) ||
      !Number.isFinite(qty) ||
      !Number.isFinite(ts) ||
      price <= 0 ||
      qty <= 0 ||
      !side
    ) {
      continue;
    }
    out.push({
      symbol: t.symbol.toUpperCase(),
      venue: t.venue,
      ts,
      price,
      qty,
      side,
      tradeId: typeof t.tradeId === "string" ? t.tradeId : undefined,
    });
  }
  return dedupeTrades(out, MAX_TRADES);
}

function asDepth(raw: unknown): DepthSnapshotInput[] {
  if (!Array.isArray(raw)) return [];
  const out: DepthSnapshotInput[] = [];
  for (const entry of raw.slice(0, MAX_DEPTH)) {
    if (!entry || typeof entry !== "object") continue;
    const d = entry as Record<string, unknown>;
    const bids = Array.isArray(d.bids) ? d.bids : [];
    const asks = Array.isArray(d.asks) ? d.asks : [];
    if (typeof d.symbol !== "string" || typeof d.venue !== "string" || bids.length === 0) continue;
    if (typeof d.ts !== "number" || !Number.isFinite(d.ts)) continue;
    out.push({
      symbol: d.symbol.toUpperCase(),
      venue: d.venue,
      ts: d.ts,
      bids: bids as Array<[number, number]>,
      asks: asks as Array<[number, number]>,
    });
  }
  return out;
}

export async function POST(request: Request) {
  const blocked = guardMutation(request, "orderflow-ingest");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  try {
    const body = (await request.json().catch(() => ({}))) as { trades?: unknown; depth?: unknown };
    const trades = asTrades(body.trades);
    const depth = asDepth(body.depth);

    if (trades.length > 0) {
      await prisma.tradeTick.createMany({
        data: trades.map((t) => ({
          symbol: t.symbol,
          venue: t.venue,
          ts: new Date(t.ts),
          price: t.price,
          qty: t.qty,
          side: t.side,
          tradeId: t.tradeId ?? null,
        })),
      });
    }
    if (depth.length > 0) {
      await prisma.depthSnapshot.createMany({
        data: depth.map((d) => ({
          symbol: d.symbol,
          venue: d.venue,
          ts: new Date(d.ts),
          bids: JSON.stringify(d.bids),
          asks: JSON.stringify(d.asks),
        })),
      });
    }
    return NextResponse.json({ success: true, trades: trades.length, depth: depth.length });
  } catch (err) {
    console.error("[api/orderflow/ingest] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to ingest orderflow" },
      { status: 500 }
    );
  }
}
