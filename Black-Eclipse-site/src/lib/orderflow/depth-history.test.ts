/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { buildDepthGrid } from './depth-map';
import {
  DEPTH_SEGMENT_FORMAT, decodeDepthSegment, encodeDepthSegment, ingestDepthSnapshots,
  parseDepthLevels, readDepthHistory, segmentSpanMs, segmentStart, type DepthHistorySnapshot,
} from './depth-history';

function snap(ts: number, bids: Array<[number, number]>, asks: Array<[number, number]>): DepthHistorySnapshot {
  return { ts, bids, asks };
}

function fakePrisma(rows: any[]) {
  const segments: any[] = [];
  const keyOf = (k: any) => `${k.symbol}|${k.venue}|${k.resMs}|${new Date(k.ts).getTime()}`;
  const find = (k: any) => segments.find((row) => keyOf({ ...row, ts: row.ts }) === keyOf(k));
  return {
    rows, segments,
    depthSnapshot: {
      findMany: async ({ where, orderBy, take }: any) => rows
        .filter((row) => {
          if (where?.symbol && row.symbol !== where.symbol) return false;
          if (where?.venue && row.venue !== where.venue) return false;
          const ts = new Date(row.ts).getTime();
          if (where?.ts?.gte && ts < new Date(where.ts.gte).getTime()) return false;
          if (where?.ts?.lte && ts > new Date(where.ts.lte).getTime()) return false;
          return true;
        })
        .sort((a, b) => (orderBy?.ts === 'asc' ? 1 : -1) * (new Date(a.ts).getTime() - new Date(b.ts).getTime()))
        .slice(0, take ?? 100_000),
    },
    depthHistorySegment: {
      findUnique: async ({ where }: any) => find(where.symbol_venue_resMs_ts) ?? null,
      findMany: async ({ where }: any) => segments.filter((row) => {
        if (where?.symbol && row.symbol !== where.symbol) return false;
        if (where?.resMs && row.resMs !== where.resMs) return false;
        if (where?.venue && row.venue !== where.venue) return false;
        const ts = new Date(row.ts).getTime();
        if (where?.ts?.gte && ts < new Date(where.ts.gte).getTime()) return false;
        if (where?.ts?.lte && ts > new Date(where.ts.lte).getTime()) return false;
        return true;
      }),
      create: async ({ data }: any) => { segments.push({ ...data }); return data; },
      update: async ({ where, data }: any) => {
        const row = find(where.symbol_venue_resMs_ts);
        if (!row) throw new Error('missing segment');
        Object.assign(row, data);
        return row;
      },
    },
  };
}

describe('depth-history segment codec', () => {
  it('round-trips snapshots and rejects malformed payloads', () => {
    const payload = encodeDepthSegment([
      snap(61_000, [[100, 2]], [[101, 3]]),
      snap(60_000, [[99.5, 1], [100, 2]], [[101.5, 5]]),
      snap(60_000, [[100, 4]], [[101, 6]]), // duplicate ts: latest wins
    ], 10_000);
    expect(payload).toContain('"v":1');
    const decoded = decodeDepthSegment(payload);
    expect(decoded.resMs).toBe(10_000);
    expect(decoded.snapshots.map((row) => row.ts)).toEqual([60_000, 61_000]);
    expect(decoded.snapshots[0]).toEqual({
      ts: 60_000, bids: [[100, 4]], asks: [[101, 6]],
    });
    expect(() => decodeDepthSegment('not json')).toThrow(/valid JSON/);
    expect(() => decodeDepthSegment('{"v":2,"res":1000,"s":[]}')).toThrow(/version/);
    expect(() => decodeDepthSegment('{"v":1,"res":1000,"s":[["bad",[],[]]]}')).toThrow(/timestamp|row/);
    expect(() => decodeDepthSegment('')).toThrow(/empty/);
  });

  it('parses level JSON defensively and ignores invalid entries', () => {
    expect(parseDepthLevels('[[100,2],[101,0],["x",1],[102.5,3]]')).toEqual([[100, 2], [102.5, 3]]);
    expect(parseDepthLevels('bad')).toEqual([]);
    expect(parseDepthLevels([{ price: 5, size: 2 }])).toEqual([[5, 2]]);
  });

  it('aligns segment starts and spans by resolution', () => {
    expect(segmentSpanMs(1_000)).toBe(60_000);
    expect(segmentSpanMs(10_000)).toBe(600_000);
    expect(segmentSpanMs(60_000)).toBe(3_600_000);
    expect(segmentSpanMs(0)).toBe(600_000);
    expect(segmentStart(1_250_000, 10_000)).toBe(1_200_000);
    expect(segmentStart(61_000, 1_000)).toBe(60_000);
  });
});

describe('depth-history store writer/reader', () => {
  const base = 1_700_000_000_000;
  const rows = [
    { symbol: 'BTCUSDT', venue: 'binance', ts: new Date(base + 1_000), bids: '[[100,5]]', asks: '[[101,4]]' },
    { symbol: 'BTCUSDT', venue: 'binance', ts: new Date(base + 11_000), bids: '[[102,2]]', asks: '[[103,3]]' },
    { symbol: 'ETHUSDT', venue: 'bybit', ts: new Date(base + 2_000), bids: '[[10,1]]', asks: '[[11,2]]' },
  ];

  it('ingests stored snapshots into merged segments and reads back an identical grid', async () => {
    const prisma = fakePrisma(rows);
    const stats = await ingestDepthSnapshots(prisma, { symbol: 'BTCUSDT', resMs: 10_000 });
    expect(stats.snapshots).toBe(2);
    expect(stats.segments).toBe(1);
    expect(stats.written).toBe(1);
    expect(stats.truncated).toBe(false);
    expect(prisma.segments).toHaveLength(1);
    expect(prisma.segments[0]).toMatchObject({
      symbol: 'BTCUSDT', venue: 'binance', resMs: 10_000,
      format: DEPTH_SEGMENT_FORMAT, ts: new Date(segmentStart(base + 1_000, 10_000)),
      knownUntil: new Date(base + 11_000),
    });
    const decoded = decodeDepthSegment(prisma.segments[0].payload);
    expect(decoded.snapshots).toHaveLength(2);
    expect(decoded.snapshots[0]).toEqual({ ts: base + 1_000, bids: [[100, 5]], asks: [[101, 4]] });

    const read = await readDepthHistory(prisma, { symbol: 'BTCUSDT', from: base, to: base + 60_000, resMs: 10_000 });
    expect(read.segments).toBe(1);
    expect(read.venues).toEqual(['binance']);
    expect(read.latestKnownUntil).toBe(base + 11_000);
    expect(read.snapshots).toHaveLength(2);

    const direct = buildDepthGrid(read.snapshots, { from: base, to: base + 40_000, res: 10_000, priceStep: 1 });
    const expected = buildDepthGrid(rows.slice(0, 2).map((row) => ({
      ts: new Date(row.ts).getTime(),
      bids: parseDepthLevels(row.bids),
      asks: parseDepthLevels(row.asks),
    })), { from: base, to: base + 40_000, res: 10_000, priceStep: 1 });
    expect(direct).toEqual(expected);
    expect(direct.shares).toEqual(expected.shares);
    expect(direct.known).toEqual(expected.known);
  });

  it('merges repeated ingestion idempotently and filters windows/venues on read', async () => {
    const prisma = fakePrisma(rows);
    await ingestDepthSnapshots(prisma, { symbol: 'BTCUSDT', resMs: 10_000 });
    const again = await ingestDepthSnapshots(prisma, { symbol: 'BTCUSDT', resMs: 10_000 });
    expect(again.written).toBe(1);
    expect(prisma.segments).toHaveLength(1);
    expect(decodeDepthSegment(prisma.segments[0].payload).snapshots).toHaveLength(2);

    // New snapshot in same segment merges with existing; old timestamps stay.
    prisma.rows.push({ symbol: 'BTCUSDT', venue: 'binance', ts: new Date(base + 21_000), bids: '[[104,1]]', asks: '[]' });
    const merged = await ingestDepthSnapshots(prisma, { symbol: 'BTCUSDT', resMs: 10_000 });
    expect(merged.written).toBe(1);
    expect(prisma.segments).toHaveLength(1);
    expect(decodeDepthSegment(prisma.segments[0].payload).snapshots.map((s) => s.ts))
      .toEqual([base + 1_000, base + 11_000, base + 21_000]);

    await ingestDepthSnapshots(prisma, { symbol: 'ETHUSDT', venue: 'bybit', resMs: 10_000 });
    const bybit = await readDepthHistory(prisma, { symbol: 'ETHUSDT', venue: 'bybit', from: base, to: base + 60_000, resMs: 10_000 });
    expect(bybit.snapshots).toHaveLength(1);
    const binanceVenue = await readDepthHistory(prisma, { symbol: 'ETHUSDT', venue: 'binance', from: base, to: base + 60_000, resMs: 10_000 });
    expect(binanceVenue.snapshots).toHaveLength(0);
    const narrow = await readDepthHistory(prisma, { symbol: 'BTCUSDT', from: base + 10_000, to: base + 15_000, resMs: 10_000 });
    expect(narrow.snapshots.map((s) => s.ts)).toEqual([base + 11_000]);
  });

  it('reports truncation and handles corrupt existing segment payloads', async () => {
    const prisma = fakePrisma(rows);
    const truncated = await ingestDepthSnapshots(prisma, { symbol: 'BTCUSDT', resMs: 10_000, maxSnapshots: 1 });
    expect(truncated.truncated).toBe(true);
    expect(truncated.maxTs).toBe(base + 1_000);
    expect(truncated.written).toBe(1);

    // Corrupt stored payload is replaced by valid new ingestion.
    prisma.segments[0].payload = '{bad';
    const fixed = await ingestDepthSnapshots(prisma, { symbol: 'BTCUSDT', resMs: 10_000 });
    expect(fixed.written).toBe(1);
    expect(() => decodeDepthSegment(prisma.segments[0].payload)).not.toThrow();
  });
});
