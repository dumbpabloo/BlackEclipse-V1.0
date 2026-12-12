import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { currencyFor, toMarketId } from '@/lib/markets';
import { fetchYahooChartSeries, yahooChartCandidates, type Bar } from '@/lib/scraper/yahoo-chart';
import { binanceSymbol, fetchBinanceKlines } from '@/lib/chart/providers/binance-klines';
import {
  computeTapeFlow,
  detectOrderBlocks,
  scoreAndRankUniverse,
} from '@/lib/order-flow/engine';
import type {
  FlowCandle,
  OrderFlowDataSource,
  OrderFlowSnapshot,
  OrderFlowSortMode,
  RawFlowStock,
} from '@/lib/order-flow/types';

export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 60_000;
const snapshotCache = new Map<string, { t: number; payload: OrderFlowSnapshot }>();

function parseSortMode(raw: string | null): OrderFlowSortMode {
  if (raw === 'MAX_GAINS' || raw === 'FLOW_SCORE' || raw === 'SETUP_SCORE') return raw;
  return 'SETUP_SCORE';
}

function parseInterval(raw: string | null): '5m' | '15m' {
  return raw === '15m' ? '15m' : '5m';
}

function barToCandle(b: Bar): FlowCandle | null {
  const c = b.close;
  const o = b.open ?? c;
  const h = b.high ?? Math.max(o, c);
  const l = b.low ?? Math.min(o, c);
  const v = b.volume ?? 0;
  if (!Number.isFinite(c) || c <= 0) return null;
  const t = b.time ?? Math.floor(Date.parse(b.date) / 1000);
  return { t: Number.isFinite(t) ? t : 0, o, h, l, c, v };
}

async function fetchCandlesForSymbol(
  symbol: string,
  market: string,
  interval: '5m' | '15m',
): Promise<{ candles: FlowCandle[]; source: OrderFlowDataSource }> {
  const range = interval === '15m' ? '5d' : '1d';

  try {
    if (market === 'CRYPTO' || binanceSymbol(symbol)) {
      const binance = await fetchBinanceKlines(symbol, range, interval);
      if (binance && binance.bars.length >= 8) {
        const candles = binance.bars.map(barToCandle).filter((x): x is FlowCandle => x !== null);
        if (candles.length >= 8) {
          return { candles, source: interval === '15m' ? 'INTRADAY_15M' : 'INTRADAY_5M' };
        }
      }
    }

    for (const ticker of yahooChartCandidates(symbol, market)) {
      const chart = await fetchYahooChartSeries(ticker, range, interval);
      if (chart && chart.bars.length >= 8) {
        const candles = chart.bars.map(barToCandle).filter((x): x is FlowCandle => x !== null);
        if (candles.length >= 8) {
          return { candles, source: interval === '15m' ? 'INTRADAY_15M' : 'INTRADAY_5M' };
        }
      }
    }

    // Fallback to 1mo daily bars when intraday tape is unavailable (e.g. market closed)
    for (const ticker of yahooChartCandidates(symbol, market)) {
      const chart = await fetchYahooChartSeries(ticker, '1mo', '1d');
      if (chart && chart.bars.length >= 8) {
        const candles = chart.bars.map(barToCandle).filter((x): x is FlowCandle => x !== null);
        if (candles.length >= 8) {
          return { candles, source: 'JDDS_DAILY' };
        }
      }
    }
  } catch {
    // Return UNAVAILABLE below
  }

  return { candles: [], source: 'UNAVAILABLE' };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const market = toMarketId(searchParams.get('market') || 'US');
  const interval = parseInterval(searchParams.get('interval'));
  const sortMode = parseSortMode(searchParams.get('sort'));
  const limit = Math.min(36, Math.max(8, parseInt(searchParams.get('limit') || '20', 10) || 20));
  const forceRefresh = searchParams.get('refresh') === '1';

  const cacheKey = `${market}|${interval}|${limit}`;
  const cached = snapshotCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.t < CACHE_TTL_MS) {
    const reRanked = scoreAndRankUniverse(cached.payload.rankedStocks, sortMode);
    return NextResponse.json({
      ...cached.payload,
      rankedStocks: reRanked.rankedStocks,
      topBull: reRanked.topBull,
      topBear: reRanked.topBear,
    });
  }

  const rows = await prisma.asset.findMany({
    where: {
      marketId: market,
      isActive: true,
      price: { isNot: null },
    },
    select: {
      symbol: true,
      name: true,
      sector: true,
      price: { select: { price: true, changePct: true, volume: true, marketCap: true } },
    },
    orderBy: [
      { price: { marketCap: { sort: 'desc', nulls: 'last' } } },
      { price: { volume: { sort: 'desc', nulls: 'last' } } },
    ],
    take: 220,
  });

  const priced = rows
    .map((r) => {
      const p = r.price;
      if (!p || !(p.price > 0)) return null;
      return {
        symbol: r.symbol,
        name: r.name || r.symbol,
        sector: r.sector || 'Other',
        ltp: Number(p.price),
        chgPct: Number((p.changePct ?? 0).toFixed(2)),
        volume: Number(p.volume ?? 0),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const byAbsMove = [...priced].sort((a, b) => Math.abs(b.chgPct) - Math.abs(a.chgPct));
  const selected = byAbsMove.slice(0, limit);

  const breakdown: Record<OrderFlowDataSource, number> = {
    INTRADAY_5M: 0,
    INTRADAY_15M: 0,
    JDDS_DAILY: 0,
    UNAVAILABLE: 0,
  };

  const rawStocks: RawFlowStock[] = await mapWithConcurrency(selected, 6, async (asset) => {
    const { candles, source } = await fetchCandlesForSymbol(asset.symbol, market, interval);
    breakdown[source] += 1;

    const ltp = candles.length > 0 ? candles[candles.length - 1].c : asset.ltp;
    const basePrice = candles.length > 0 && candles[0].o > 0 ? candles[0].o : ltp;
    const step = Math.max(1, Math.floor(candles.length / 48));
    const pctPath: number[] = [];
    if (candles.length > 0 && basePrice > 0) {
      for (let i = 0; i < candles.length; i += step) {
        pctPath.push(Number((((candles[i].c - basePrice) / basePrice) * 100).toFixed(2)));
      }
      const lastPct = Number((((ltp - basePrice) / basePrice) * 100).toFixed(2));
      if (pctPath[pctPath.length - 1] !== lastPct) pctPath.push(lastPct);
    }
    const tape = computeTapeFlow(candles, { bins: 22 });
    const orderBlocks = detectOrderBlocks(candles, {
      maxBlocks: 4,
      ltp,
      vwap: tape?.vwap ?? null,
    });

    return {
      symbol: asset.symbol,
      name: asset.name,
      sector: asset.sector,
      ltp,
      chgPct: asset.chgPct,
      volume: tape?.volume ?? asset.volume,
      vwap: tape?.vwap ?? null,
      poc: tape?.poc ?? null,
      vah: tape?.vah ?? null,
      val: tape?.val ?? null,
      cvd: tape?.cvd ?? null,
      buyPct: tape?.buyPct ?? null,
      imb: null,
      atr: tape?.atr ?? null,
      atrPct: tape?.atrPct ?? null,
      profile: tape?.profile ?? [],
      pctPath,
      orderBlocks,
      actionableOb: null,
      dataSource: source,
    };
  });

  const { rankedStocks, topBull, topBear, sectors } = scoreAndRankUniverse(rawStocks, sortMode);

  const payload: OrderFlowSnapshot = {
    market,
    currency: currencyFor(market),
    interval,
    updatedAt: new Date().toISOString(),
    universeCount: priced.length,
    analyzedCount: rankedStocks.length,
    sectors,
    rankedStocks,
    topBull,
    topBear,
    summary: {
      bullCount: rankedStocks.filter((s) => s.side === 'BULL').length,
      bearCount: rankedStocks.filter((s) => s.side === 'BEAR').length,
      flatCount: rankedStocks.filter((s) => s.side === 'FLAT').length,
      strongConfluenceCount: rankedStocks.filter((s) => s.agree >= 4).length,
      inZoneCount: rankedStocks.filter((s) => s.actionableOb?.status === 'IN_ZONE').length,
      activeObCount: rankedStocks.filter((s) => s.actionableOb !== null).length,
    },
    dataSourceBreakdown: breakdown,
  };

  snapshotCache.set(cacheKey, { t: Date.now(), payload });
  return NextResponse.json(payload);
}
