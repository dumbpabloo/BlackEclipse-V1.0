import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { buildDepthGrid, type DepthSnapshotRow } from "@/lib/orderflow/depth-map";
import { ingestDepthSnapshots, readDepthHistory } from "@/lib/orderflow/depth-history";

export const dynamic = "force-dynamic";

// GET /api/orderflow/depth-map?symbol=&from=&to=&res=10&venue=&priceStep=&source=
// Time x price depth history grid. Reads persisted DepthHistorySegment rows;
// when a window has no segments yet it lazily ingests stored DepthSnapshot
// rows into segments and reads them back (forced raw fallback via
// `source=snapshots`). Unknown columns are null, never 0.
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
    if (!symbol) return NextResponse.json({ available: false, reason: "symbol required" }, { status: 400 });
    const now = Date.now();
    const from = parseTime(searchParams.get("from"), now - 60 * 60_000);
    const to = parseTime(searchParams.get("to"), now + 60_000);
    const venue = (searchParams.get("venue") ?? "").trim();
    const resSeconds = Number(searchParams.get("res"));
    const res = Number.isFinite(resSeconds) && resSeconds > 0 ? Math.min(60, Math.max(1, Math.floor(resSeconds))) * 1000 : 10_000;
    const requestedStep = Number(searchParams.get("priceStep"));
    const source = (searchParams.get("source") ?? "").trim().toLowerCase();

    let snapshots: DepthSnapshotRow[] = [];
    let segmentCount = 0;
    let latestKnownUntil: number | null = null;
    let venues: string[] = [];
    let ingested = 0;
    let ingestedSegments = 0;

    if (source !== "snapshots") {
      const read = await readDepthHistory(prisma, { symbol, venue: venue || undefined, from, to, resMs: res });
      snapshots = read.snapshots;
      segmentCount = read.segments;
      latestKnownUntil = read.latestKnownUntil;
      venues = read.venues;
      if (snapshots.length === 0) {
        const stats = await ingestDepthSnapshots(prisma, {
          symbol, venue: venue || undefined, from, to, resMs: res,
        });
        ingested = stats.snapshots;
        ingestedSegments = stats.written;
        if (stats.written > 0) {
          const reread = await readDepthHistory(prisma, { symbol, venue: venue || undefined, from, to, resMs: res });
          snapshots = reread.snapshots;
          segmentCount = reread.segments;
          latestKnownUntil = reread.latestKnownUntil;
          venues = reread.venues;
        }
      }
    }

    if (snapshots.length === 0) {
      return NextResponse.json({
        available: false, symbol, venue: venue || venues[0] || null, from, to, res,
        reason: source === "snapshots" || ingested === 0
          ? "no stored depth history in this window — enable the orderflow collector"
          : "stored depth snapshots produced no persisted depth-history segments",
        source: "jdds", derived: false, freshness: "unavailable",
        segments: segmentCount, ingested, ingestedSegments,
      });
    }

    const grid = buildDepthGrid(snapshots, {
      from, to, res,
      ...(Number.isFinite(requestedStep) && requestedStep > 0 ? { priceStep: requestedStep } : {}),
    });
    return NextResponse.json({
      available: grid.rows > 0,
      symbol,
      venue: venue || venues[0] || null,
      venues: venues.length ? venues : undefined,
      source: segmentCount > 0 ? "depth-history" : "snapshots",
      derived: false,
      freshness: "historical",
      retrievedAt: new Date().toISOString(),
      snapshots: snapshots.length,
      segments: segmentCount,
      ingested,
      ingestedSegments,
      ...(ingested > 0 ? { ingestedAt: new Date().toISOString() } : {}),
      ...grid,
      ...(grid.knownUntil == null && latestKnownUntil != null ? { knownUntil: latestKnownUntil } : {}),
      ...(grid.reason ? { reason: grid.reason } : {}),
    });
  } catch (err) {
    console.error("[api/orderflow/depth-map] error:", err);
    return NextResponse.json({ available: false, reason: "depth map unavailable" }, { status: 500 });
  }
}
