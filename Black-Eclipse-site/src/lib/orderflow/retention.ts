// Raw trade-tick retention + rollup job helpers.
//
// Raw TradeTick rows older than the retention window are aggregated into
// OrderflowRollup buckets (buy/sell qty, count, vwap, high, low) and then
// deleted. DepthSnapshot rows older than the depth window are ingested into
// persisted DepthHistorySegment rows first, then pruned. Rollups and depth
// segments are retained by their own windows; any panel built from rollups
// must mark `derived: true`.

import { DEPTH_HISTORY_DEFAULT_MAX_DAYS, ingestDepthSnapshots } from './depth-history';

export interface RawTradeRow {
  id?: number;
  symbol: string;
  venue: string;
  ts: number;
  price: number;
  qty: number;
  side: string;
  tradeId?: string | null;
}

export interface RollupBucket {
  symbol: string;
  venue: string;
  ts: number;
  bucketMs: number;
  buyQty: number;
  sellQty: number;
  count: number;
  vwap: number;
  high: number;
  low: number;
}

const DAY_MS = 24 * 60 * 60_000;

export function retentionConfigFromEnv(env: Record<string, string | undefined> = process.env) {
  const num = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    tradeDays: num(env.ORDERFLOW_RETENTION_DAYS, 7),
    depthDays: num(env.ORDERFLOW_DEPTH_RETENTION_DAYS, 30),
    depthHistoryDays: num(env.ORDERFLOW_DEPTH_HISTORY_DAYS, DEPTH_HISTORY_DEFAULT_MAX_DAYS),
    depthSegmentResMs: Math.max(1_000, Math.floor(num(env.ORDERFLOW_DEPTH_SEGMENT_RES_MS, 10_000))),
    bucketMs: Math.max(1_000, Math.floor(num(env.ORDERFLOW_ROLLUP_BUCKET_MS, 60_000))),
    batchSize: Math.max(1, Math.min(20_000, Math.floor(num(env.ORDERFLOW_RETENTION_BATCH, 5_000)))),
  };
}

export function retentionCutoffs(now: number, tradeDays = 7, depthDays = 30, depthHistoryDays = DEPTH_HISTORY_DEFAULT_MAX_DAYS) {
  return {
    tradeCutoff: now - tradeDays * DAY_MS,
    depthCutoff: now - depthDays * DAY_MS,
    depthHistoryCutoff: now - depthHistoryDays * DAY_MS,
  };
}

/** Aggregate raw prints into rollup buckets (pure; ids are not needed). */
export function aggregateTradeRollups(rows: readonly RawTradeRow[], bucketMs = 60_000): RollupBucket[] {
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) throw new Error('invalid bucketMs');
  const buckets = new Map<string, {
    symbol: string; venue: string; ts: number; buyQty: number; sellQty: number;
    count: number; notional: number; high: number; low: number;
  }>();
  for (const row of rows) {
    if (!(row.qty > 0) || !Number.isFinite(row.price) || !Number.isFinite(row.ts)) continue;
    const ts = Math.floor(row.ts / bucketMs) * bucketMs;
    const key = `${row.symbol}\u0000${row.venue}\u0000${ts}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        symbol: row.symbol, venue: row.venue, ts, buyQty: 0, sellQty: 0,
        count: 0, notional: 0, high: row.price, low: row.price,
      };
      buckets.set(key, bucket);
    }
    const qty = row.qty;
    if (row.side === 'sell') bucket.sellQty += qty; else bucket.buyQty += qty;
    bucket.count += 1;
    bucket.notional += row.price * qty;
    bucket.high = Math.max(bucket.high, row.price);
    bucket.low = Math.min(bucket.low, row.price);
  }
  return [...buckets.values()]
    .sort((a, b) => a.ts - b.ts || a.symbol.localeCompare(b.symbol) || a.venue.localeCompare(b.venue))
    .map((bucket) => ({
      symbol: bucket.symbol,
      venue: bucket.venue,
      ts: bucket.ts,
      bucketMs,
      buyQty: bucket.buyQty,
      sellQty: bucket.sellQty,
      count: bucket.count,
      vwap: bucket.count > 0 ? bucket.notional / (bucket.buyQty + bucket.sellQty || 1) : 0,
      high: bucket.high,
      low: bucket.low,
    }));
}

/** Merge two rollup buckets for the same key (used when a bucket spans batches). */
export function mergeRollup(existing: RollupBucket, incoming: RollupBucket): RollupBucket {
  const count = existing.count + incoming.count;
  const totalQty = existing.buyQty + existing.sellQty + incoming.buyQty + incoming.sellQty;
  const existingNotional = existing.vwap * (existing.buyQty + existing.sellQty);
  const incomingNotional = incoming.vwap * (incoming.buyQty + incoming.sellQty);
  return {
    ...existing,
    buyQty: existing.buyQty + incoming.buyQty,
    sellQty: existing.sellQty + incoming.sellQty,
    count,
    vwap: totalQty > 0 ? (existingNotional + incomingNotional) / totalQty : 0,
    high: Math.max(existing.high, incoming.high),
    low: Math.min(existing.low, incoming.low),
  };
}

export interface RetentionOptions {
  now?: number;
  tradeDays?: number;
  depthDays?: number;
  depthHistoryDays?: number;
  segmentResMs?: number;
  bucketMs?: number;
  batchSize?: number;
  maxDepthIngest?: number;
  dryRun?: boolean;
}

export interface RetentionResult {
  dryRun: boolean;
  tradeCutoff: number;
  depthCutoff: number;
  depthHistoryCutoff: number;
  batches: number;
  rolledTrades: number;
  rollupsWritten: number;
  depthIngestedSnapshots: number;
  depthSegmentsWritten: number;
  depthPruned: number;
  depthSegmentsPruned: number;
}

/** Run the retention/rollup job against a PrismaClient-like object. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function runOrderflowRetention(prisma: any, options: RetentionOptions = {}): Promise<RetentionResult> {
  const env = retentionConfigFromEnv();
  const now = options.now ?? Date.now();
  const tradeDays = options.tradeDays ?? env.tradeDays;
  const depthDays = options.depthDays ?? env.depthDays;
  const depthHistoryDays = options.depthHistoryDays ?? env.depthHistoryDays;
  const segmentResMs = options.segmentResMs ?? env.depthSegmentResMs;
  const bucketMs = options.bucketMs ?? env.bucketMs;
  const batchSize = options.batchSize ?? env.batchSize;
  const dryRun = options.dryRun === true;
  const { tradeCutoff, depthCutoff, depthHistoryCutoff } = retentionCutoffs(now, tradeDays, depthDays, depthHistoryDays);
  const result: RetentionResult = {
    dryRun, tradeCutoff, depthCutoff, depthHistoryCutoff,
    batches: 0, rolledTrades: 0, rollupsWritten: 0,
    depthIngestedSnapshots: 0, depthSegmentsWritten: 0, depthPruned: 0, depthSegmentsPruned: 0,
  };

  // Process in bounded batches so a large backlog never loads the whole table.
  for (let safety = 0; safety < 10_000; safety += 1) {
    const rows = await prisma.tradeTick.findMany({
      where: { ts: { lt: new Date(tradeCutoff) } },
      orderBy: { ts: 'asc' },
      take: batchSize,
      select: { id: true, symbol: true, venue: true, ts: true, price: true, qty: true, side: true },
    });
    if (rows.length === 0) break;
    result.batches += 1;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw: RawTradeRow[] = rows.map((row: any) => ({
      id: row.id, symbol: row.symbol, venue: row.venue,
      ts: row.ts instanceof Date ? row.ts.getTime() : Number(row.ts),
      price: row.price, qty: row.qty, side: row.side,
    }));
    result.rolledTrades += raw.length;
    if (!dryRun) {
      const buckets = aggregateTradeRollups(raw, bucketMs);
      for (const bucket of buckets) {
        const ts = new Date(bucket.ts);
        const key = {
          symbol_venue_bucketMs_ts: {
            symbol: bucket.symbol, venue: bucket.venue, bucketMs: bucket.bucketMs, ts,
          },
        };
        const existing = await prisma.orderflowRollup.findUnique({ where: key });
        if (existing) {
          const merged = mergeRollup({
            symbol: existing.symbol, venue: existing.venue,
            ts: existing.ts instanceof Date ? existing.ts.getTime() : Number(existing.ts),
            bucketMs: existing.bucketMs, buyQty: existing.buyQty, sellQty: existing.sellQty,
            count: existing.count, vwap: existing.vwap, high: existing.high, low: existing.low,
          }, bucket);
          await prisma.orderflowRollup.update({
            where: key,
            data: {
              buyQty: merged.buyQty, sellQty: merged.sellQty, count: merged.count,
              vwap: merged.vwap, high: merged.high, low: merged.low,
            },
          });
        } else {
          await prisma.orderflowRollup.create({
            data: {
              symbol: bucket.symbol, venue: bucket.venue, ts, bucketMs: bucket.bucketMs,
              buyQty: bucket.buyQty, sellQty: bucket.sellQty, count: bucket.count,
              vwap: bucket.vwap, high: bucket.high, low: bucket.low,
            },
          });
        }
        result.rollupsWritten += 1;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await prisma.tradeTick.deleteMany({ where: { id: { in: rows.map((row: any) => row.id) } } });
    }
    if (rows.length < batchSize) break;
  }

  // Depth history: persist segments from raw snapshots older than the depth
  // window, then prune the raw rows. When ingestion is truncated (more rows
  // than a single bounded query), only prune up to the last ingested timestamp
  // so no snapshot is deleted before its segment is durable.
  let pruneBefore = new Date(depthCutoff);
  if (!dryRun) {
    const ingest = await ingestDepthSnapshots(prisma, {
      to: depthCutoff,
      resMs: segmentResMs,
      maxSnapshots: options.maxDepthIngest ?? 50_000,
    });
    result.depthIngestedSnapshots = ingest.snapshots;
    result.depthSegmentsWritten = ingest.written;
    if (ingest.truncated && ingest.maxTs != null) pruneBefore = new Date(ingest.maxTs);
    const pruned = await prisma.depthSnapshot.deleteMany({ where: { ts: { lt: pruneBefore } } });
    result.depthPruned = Number(pruned?.count ?? 0);
    const prunedSegments = await prisma.depthHistorySegment.deleteMany({
      where: { ts: { lt: new Date(depthHistoryCutoff) } },
    });
    result.depthSegmentsPruned = Number(prunedSegments?.count ?? 0);
  } else {
    result.depthPruned = await prisma.depthSnapshot.count({ where: { ts: { lt: new Date(depthCutoff) } } });
    result.depthSegmentsPruned = await prisma.depthHistorySegment.count({
      where: { ts: { lt: new Date(depthHistoryCutoff) } },
    });
  }
  return result;
}
