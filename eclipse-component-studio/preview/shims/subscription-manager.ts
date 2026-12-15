// Preview-only stand-in for Eclipse's market data subscription manager.
//
// Eclipse Component Studio blocks all backend/network access in the preview document,
// so chart surfaces that normally subscribe to live bars receive a deterministic
// fixture series instead. This keeps the real CanvasChart / ChartWidget chrome
// inspectable in previews; the data is a clearly synthetic preview fixture.

import { useMemo } from 'react';
import type { ChartData, PriceBar } from '@/lib/chart/types';

export type DataSource = 'LIVE' | 'DELAYED' | 'DEMO' | 'CLOSED' | 'UNAVAILABLE';
export interface BarsEntry { data: ChartData | null; loading: boolean; error: string | null; source: DataSource; updatedAt: number | null }
export interface QuoteEntry { price: number | null; changePercent: number; currency: string; found: boolean; updatedAt: string | null; at: number | null }
export interface QuoteRow { symbol: string; name: string; price: number; changePercent: number; currency: string; marketId?: string; found: boolean }
export interface BatchEntry { rows: QuoteRow[]; at: number | null }

const BAR_COUNT = 72;
const BASE = 128.4;

function fixtureBars(symbol: string): PriceBar[] {
  const out: PriceBar[] = [];
  let price = BASE;
  const seed = symbol.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  for (let i = 0; i < BAR_COUNT; i += 1) {
    const drift = Math.sin((i + seed) * 0.35) * 1.7 + Math.cos((i + seed) * 0.13) * 0.9 + 0.28;
    const open = Number(price.toFixed(2));
    const close = Number((price + drift).toFixed(2));
    const high = Number((Math.max(open, close) + 1.1 + Math.abs(Math.sin(i * 0.7)) * 1.4).toFixed(2));
    const low = Number((Math.min(open, close) - 1.0 - Math.abs(Math.cos(i * 0.5)) * 1.3).toFixed(2));
    const day = new Date(Date.UTC(2026, 8, 1 + i));
    out.push({
      date: day.toISOString().slice(0, 10),
      time: day.getTime(),
      open,
      high,
      low,
      close,
      volume: Math.round(420_000 + Math.abs(Math.sin(i * 0.4)) * 680_000),
    });
    price = close;
  }
  return out;
}

const barsCache = new Map<string, ChartData>();

function dataFor(symbol: string, market: string, currency = 'USD'): ChartData {
  const key = `${symbol}|${market}`;
  let data = barsCache.get(key);
  if (!data) {
    data = { symbol, market, currency, bars: fixtureBars(symbol), source: 'preview-fixture' };
    barsCache.set(key, data);
  }
  return data;
}

export function barsTtl(): number { return 60_000; }
export function barsRefreshMs(): number { return 0; }
export function chartIdentity(symbol: string, market: string, timeframe: string): string {
  return `${symbol.toUpperCase()}|${market.toUpperCase()}|${timeframe}`;
}

export function useChartBars(symbol: string, market: string, timeframe: string): BarsEntry & { refresh: () => void } {
  return useMemo(
    () => ({
      data: dataFor(symbol || 'NVDA', market || 'US'),
      loading: false,
      error: null,
      source: 'DEMO' as DataSource,
      updatedAt: Date.now(),
      refresh: () => undefined,
    }),
    // timeframe intentionally included so remounts track context changes.
    [symbol, market, timeframe],
  );
}

export function useLiveQuote(symbol: string, market: string, intervalMs?: number): QuoteEntry {
  return useMemo(() => {
    const data = dataFor(symbol || 'NVDA', market || 'US');
    const last = data.bars[data.bars.length - 1];
    const prev = data.bars[data.bars.length - 2] ?? last;
    return {
      price: last.close,
      changePercent: Number((((last.close - prev.close) / prev.close) * 100).toFixed(2)),
      currency: 'USD',
      found: true,
      updatedAt: '2026-09-18T20:00:00.000Z',
      at: Date.UTC(2026, 8, 18, 20, 0, 0),
    };
  }, [symbol, market, intervalMs]);
}

export function useQuoteBatch(symbols: string[], intervalMs?: number): BatchEntry {
  const key = `${symbols.join(',')}|${intervalMs ?? ''}`;
  return useMemo(() => ({
    rows: (symbols.length ? symbols : ['NVDA']).map((symbol) => {
      const data = dataFor(symbol, 'US');
      const last = data.bars[data.bars.length - 1];
      const prev = data.bars[data.bars.length - 2] ?? last;
      return {
        symbol,
        name: `${symbol} preview fixture`,
        price: last.close,
        changePercent: Number((((last.close - prev.close) / prev.close) * 100).toFixed(2)),
        currency: 'USD',
        found: true,
      };
    }),
    at: Date.UTC(2026, 8, 18, 20, 0, 0),
  }), [key]);
}

export class DataSubscriptionManager {
  subscribeBars() { return () => undefined; }
  subscribeQuote() { return () => undefined; }
  subscribeBatch() { return () => undefined; }
  refreshBars() { return Promise.resolve(); }
  refreshQuote() { return Promise.resolve(); }
}

export const dataManager = new DataSubscriptionManager();
