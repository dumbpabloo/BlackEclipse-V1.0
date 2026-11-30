import { prisma } from "@/lib/db";
import type { DepthSnapshotInput, TradeTickInput } from "@/lib/orderflow/normalize";

/**
 * Persist one collector batch. JDdS is the only writer of raw orderflow, and a
 * batch is small (≤5k prints, ≤100 books) so two inserts are enough.
 */
export async function writeOrderflowBatch(batch: {
  trades?: TradeTickInput[];
  depth?: DepthSnapshotInput[];
}): Promise<{ trades: number; depth: number }> {
  const trades = batch.trades ?? [];
  const depth = batch.depth ?? [];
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
  return { trades: trades.length, depth: depth.length };
}
