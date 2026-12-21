/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import {
  aggregateTradeRollups, mergeRollup, retentionConfigFromEnv, retentionCutoffs,
  runOrderflowRetention, type RawTradeRow, type RollupBucket,
} from './retention';

const DAY = 24 * 60 * 60_000;

describe('orderflow retention pure helpers', () => {
  it('reads windows and bucket from env with safe defaults', () => {
    expect(retentionConfigFromEnv({})).toMatchObject({ tradeDays: 7, depthDays: 30, bucketMs: 60_000 });
    expect(retentionConfigFromEnv({
      ORDERFLOW_RETENTION_DAYS: '3', ORDERFLOW_DEPTH_RETENTION_DAYS: '14', ORDERFLOW_ROLLUP_BUCKET_MS: '5000',
    })).toMatchObject({ tradeDays: 3, depthDays: 14, bucketMs: 5_000 });
    expect(retentionConfigFromEnv({ ORDERFLOW_RETENTION_DAYS: 'nope' }).tradeDays).toBe(7);
    const cut = retentionCutoffs(10 * DAY, 2, 5, 90);
    expect(cut).toEqual({ tradeCutoff: 8 * DAY, depthCutoff: 5 * DAY, depthHistoryCutoff: -80 * DAY });
  });

  it('aggregates prints into bucket rollups with buy/sell split, vwap and high/low', () => {
    const rows: RawTradeRow[] = [
      { symbol: 'BTCUSDT', venue: 'binance', ts: 1000, price: 100, qty: 2, side: 'buy' },
      { symbol: 'BTCUSDT', venue: 'binance', ts: 1500, price: 110, qty: 1, side: 'sell' },
      { symbol: 'BTCUSDT', venue: 'binance', ts: 5000, price: 120, qty: 3, side: 'buy' },
      { symbol: 'ETHUSDT', venue: 'binance', ts: 1000, price: 10, qty: 4, side: 'buy' },
    ];
    const buckets = aggregateTradeRollups(rows, 1000);
    expect(buckets).toHaveLength(3);
    const first = buckets.find((b) => b.symbol === 'BTCUSDT' && b.ts === 1000)!;
    expect(first).toMatchObject({
      buyQty: 2, sellQty: 1, count: 2, high: 110, low: 100,
    });
    expect(first.vwap).toBeCloseTo((100 * 2 + 110 * 1) / 3, 10);
    const second = buckets.find((b) => b.symbol === 'BTCUSDT' && b.ts === 5000)!;
    expect(second).toMatchObject({ buyQty: 3, sellQty: 0, count: 1, vwap: 120 });
  });

  it('merges rollups arriving in separate batches with weighted vwap', () => {
    const a: RollupBucket = { symbol: 'X', venue: 'v', ts: 0, bucketMs: 1000, buyQty: 1, sellQty: 0, count: 1, vwap: 100, high: 100, low: 100 };
    const b: RollupBucket = { symbol: 'X', venue: 'v', ts: 0, bucketMs: 1000, buyQty: 3, sellQty: 1, count: 2, vwap: 110, high: 120, low: 90 };
    const merged = mergeRollup(a, b);
    expect(merged.count).toBe(3);
    expect(merged.buyQty).toBe(4);
    expect(merged.sellQty).toBe(1);
    expect(merged.vwap).toBeCloseTo((100 * 1 + 110 * 4) / 5, 10);
    expect(merged.high).toBe(120);
    expect(merged.low).toBe(90);
  });
});

function fakePrisma(trades: any[], depths: any[], segments: any[] = []) {
  const rollups: any[] = [];
  const findRollup = (key: any) => rollups.find((row) =>
    row.symbol === key.symbol && row.venue === key.venue
    && row.bucketMs === key.bucketMs && +new Date(row.ts) === +new Date(key.ts));
  const findSegment = (key: any) => segments.find((row) =>
    row.symbol === key.symbol && row.venue === key.venue
    && row.resMs === key.resMs && +new Date(row.ts) === +new Date(key.ts));
  const matchesWhere = (row: any, where: any) => {
    if (where?.symbol && row.symbol !== where.symbol) return false;
    if (where?.venue && row.venue !== where.venue) return false;
    const rowTs = +new Date(row.ts);
    if (where?.ts?.lt && !(rowTs < +new Date(where.ts.lt))) return false;
    if (where?.ts?.lte && !(rowTs <= +new Date(where.ts.lte))) return false;
    if (where?.ts?.gte && !(rowTs >= +new Date(where.ts.gte))) return false;
    return true;
  };
  return {
    trades, depths, rollups, segments,
    tradeTick: {
      findMany: async ({ take, where }: any) => trades
        .filter((row) => +new Date(row.ts) < +new Date(where.ts.lt))
        .sort((a, b) => +new Date(a.ts) - +new Date(b.ts))
        .slice(0, take),
      deleteMany: async ({ where }: any) => {
        const ids = new Set(where.id.in);
        const before = trades.length;
        for (let i = trades.length - 1; i >= 0; i -= 1) if (ids.has(trades[i].id)) trades.splice(i, 1);
        return { count: before - trades.length };
      },
    },
    depthSnapshot: {
      findMany: async ({ where, take }: any) => depths
        .filter((row) => matchesWhere(row, where ?? {}))
        .sort((a, b) => +new Date(a.ts) - +new Date(b.ts))
        .slice(0, take ?? 20_000),
      count: async ({ where }: any) => depths.filter((row) => matchesWhere(row, where ?? {})).length,
      deleteMany: async ({ where }: any) => {
        const before = depths.length;
        for (let i = depths.length - 1; i >= 0; i -= 1) if (matchesWhere(depths[i], where ?? {})) depths.splice(i, 1);
        return { count: before - depths.length };
      },
    },
    depthHistorySegment: {
      findUnique: async ({ where }: any) => findSegment(where.symbol_venue_resMs_ts) ?? null,
      findMany: async ({ where }: any) => segments.filter((row) => matchesWhere(row, where ?? {})),
      create: async ({ data }: any) => { segments.push({ ...data }); return data; },
      update: async ({ where, data }: any) => {
        const row = findSegment(where.symbol_venue_resMs_ts);
        if (row) Object.assign(row, data);
        return row;
      },
      count: async ({ where }: any) => segments.filter((row) => matchesWhere(row, where ?? {})).length,
      deleteMany: async ({ where }: any) => {
        const before = segments.length;
        for (let i = segments.length - 1; i >= 0; i -= 1) if (matchesWhere(segments[i], where ?? {})) segments.splice(i, 1);
        return { count: before - segments.length };
      },
    },
    orderflowRollup: {
      findUnique: async ({ where }: any) => findRollup(where.symbol_venue_bucketMs_ts) ?? null,
      create: async ({ data }: any) => { rollups.push({ ...data }); return data; },
      update: async ({ where, data }: any) => {
        const row = findRollup(where.symbol_venue_bucketMs_ts);
        if (row) Object.assign(row, data);
        return row;
      },
    },
  };
}

describe('runOrderflowRetention job', () => {
  const now = 1_700_000_000_000 + 30 * DAY;
  it('rolls old trades into buckets, deletes raw rows and prunes old depth; dry run changes nothing', async () => {
    const trades = [
      { id: 1, symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 10 * DAY), price: 100, qty: 2, side: 'buy' },
      { id: 2, symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 10 * DAY + 10_000), price: 110, qty: 1, side: 'sell' },
      { id: 3, symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 1 * DAY), price: 120, qty: 1, side: 'buy' },
    ];
    const depths = [
      {
        symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 40 * DAY),
        bids: JSON.stringify([[100, 5]]), asks: JSON.stringify([[101, 4]]),
      },
      {
        symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 1 * DAY),
        bids: JSON.stringify([[120, 2]]), asks: JSON.stringify([[121, 1]]),
      },
    ];
    const oldSegments = [{
      symbol: 'BTCUSDT', venue: 'binance', resMs: 10_000,
      ts: new Date(now - 120 * DAY), priceStep: 0,
      knownUntil: new Date(now - 120 * DAY), format: 'lsdm-json-v1', payload: '{}',
    }];
    const dry = fakePrisma(structuredClone(trades), structuredClone(depths), structuredClone(oldSegments));
    const dryResult = await runOrderflowRetention(dry, { now, tradeDays: 7, depthDays: 30, bucketMs: 60_000, dryRun: true });
    expect(dryResult.rolledTrades).toBe(2);
    expect(dryResult.depthPruned).toBe(1);
    expect(dryResult.depthSegmentsPruned).toBe(1);
    expect(dry.trades).toHaveLength(3);
    expect(dry.rollups).toHaveLength(0);
    expect(dry.depths).toHaveLength(2);
    expect(dry.segments).toHaveLength(1);

    const prisma = fakePrisma(trades, depths, oldSegments);
    const result = await runOrderflowRetention(prisma, { now, tradeDays: 7, depthDays: 30, bucketMs: 60_000 });
    expect(result.rolledTrades).toBe(2);
    expect(result.rollupsWritten).toBe(1);
    expect(result.depthIngestedSnapshots).toBe(1);
    expect(result.depthSegmentsWritten).toBe(1);
    expect(result.depthPruned).toBe(1);
    expect(result.depthSegmentsPruned).toBe(1);
    expect(prisma.trades.map((row: any) => row.id)).toEqual([3]);
    expect(prisma.depths).toHaveLength(1);
    expect(prisma.rollups).toHaveLength(1);
    expect(prisma.rollups[0]).toMatchObject({ symbol: 'BTCUSDT', venue: 'binance', buyQty: 2, sellQty: 1, count: 2, high: 110, low: 100 });
    // Old segment pruned; the old snapshot was persisted as a new segment first.
    expect(prisma.segments).toHaveLength(1);
    expect(prisma.segments[0]).toMatchObject({ symbol: 'BTCUSDT', venue: 'binance', resMs: 10_000 });
    expect(prisma.segments[0].payload).toContain('"v":1');
  });

  it('merges across batches without double-counting when a bucket spans batches', async () => {
    const trades = [
      { id: 1, symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 10 * DAY + 1_000), price: 100, qty: 1, side: 'buy' },
      { id: 2, symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 10 * DAY + 2_000), price: 200, qty: 1, side: 'buy' },
      { id: 3, symbol: 'BTCUSDT', venue: 'binance', ts: new Date(now - 10 * DAY + 3_000), price: 300, qty: 1, side: 'sell' },
    ];
    const prisma = fakePrisma(trades, []);
    const result = await runOrderflowRetention(prisma, { now, tradeDays: 7, bucketMs: 60_000, batchSize: 1 });
    expect(result.batches).toBe(3);
    expect(result.rollupsWritten).toBe(3);
    expect(prisma.rollups).toHaveLength(1);
    expect(prisma.rollups[0]).toMatchObject({ buyQty: 2, sellQty: 1, count: 3, high: 300, low: 100 });
    expect(prisma.rollups[0].vwap).toBeCloseTo(200, 10);
  });
});
