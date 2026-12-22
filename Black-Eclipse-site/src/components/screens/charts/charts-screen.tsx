'use client';

// ── Terminal › Charts ────────────────────────────────────────────────────────
// The dedicated charting page (docs/charting-and-orderflow.md §8). It renders
// the native canvas engine (lib/chart/canvas) — not a generic panel: bar-unit
// zoom/pan, panes, indicators, crosshair tags, live price, OHLC legend — inside
// the Eclipse shell (symbol rail, studies rail, honest status bar).
//
// Placement: sidebar order is Agent → Charts → Dashboard (see
// DEFAULT_SIDEBAR_SECTIONS). Layout/hydration/persistence are unchanged from
// the C0 slice; orderflow studies remain capability-gated until P0–P3 land.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { CanvasChart } from '@/components/chart/canvas-chart';
import { useChartBars, useLiveQuote, useQuoteBatch } from '@/lib/chart/subscription-manager';
import type { ChartDrawing, ChartType, ChartViewport, DrawingStyle, DrawingToolMode, Timeframe } from '@/lib/chart/types';
import type { ChartCanvasEngine } from '@/lib/chart/canvas/engine';
import type { FootprintFeed } from '@/lib/chart/canvas/footprint';
import type { FootprintDisplayMode } from '@/lib/chart/canvas/footprint-layout';
import { loadSavedDrawings, saveDrawings } from '@/lib/chart/drawings/storage';
import { getIndicator } from '@/lib/chart/indicators/registry';
import {
  applyChartsTemplate,
  CHARTS_TEMPLATES,
  defaultChartsLayout,
  derivePaneTree,
  flattenPaneTree,
  groupPaneNodesHorizontal,
  stackPaneNodes,
  surfacePaneLayout,
  movePaneNode,
  removePaneNode,
  reorderPaneNodesById,
  templateFromLayout,
  togglePaneCollapsed,
  type ChartsLayout,
  type ChartsTemplate,
  type ChartToolLayoutItem,
  type ChartsStudies,
} from '@/lib/charts/layout';
import { profileRanges, trackNakedPocs, volumeProfile } from '@/lib/chart/orderflow/profile';
import { buildTpo } from '@/lib/orderflow/tape';
import { derivePriceStep } from '@/lib/orderflow/footprints';
import type { ChartSurfaces, ProfileSurfaceData, TpoSurfaceData } from '@/lib/chart/canvas/surfaces';
import type { DepthGrid } from '@/lib/orderflow/depth-map';
import {
  ackChartLayoutPatch,
  attachChartTool,
  buildChartToolSnapshot,
  detachChartTool,
  fetchChartTools,
  mergeChartToolRecords,
  publishChartState,
} from '@/lib/chart/tools/store';
import { evaluateAttachment } from '@/lib/chart/tools/runtime';
import { useSandboxChartToolOutputs } from '@/lib/chart/tools/useSandboxTools';
import { usePythonModels } from '@/lib/chart/tools/usePythonModels';
import type { ChartToolRecord, ToolRenderOutput } from '@/lib/chart/tools/types';
import { ChartToolsPanel } from './chart-tools-panel';
import { ChartToolDock } from './chart-tool-dock';
import { ChartsChatPanel } from './charts-chat-panel';
import { ChartModelInspector } from './chart-model-inspector';
import {
  fetchServerLayout,
  fetchServerTemplates,
  readCachedLayout,
  readCachedTemplates,
  saveServerLayout,
  saveServerTemplates,
  writeCachedLayout,
  writeCachedTemplates,
} from '@/lib/charts/layout-store';
import { useWatchlist } from '@/lib/dashboard/watchlist-store';
import {
  ArrowUpRight,
  ChartLine,
  Minus,
  MousePointer2,
  Ruler,
  Spline,
  Square,
  Target,
  TrendingDown,
  TrendingUp,
  Type,
} from '@/lib/icons';
import { bucketMsForTimeframe, footprintFromTrades, type StoredTrade } from '@/lib/orderflow/footprints';
import { normalizeLiquidation, type Liquidation } from '@/lib/orderflow/liquidations';
import { binanceSymbol } from '@/lib/chart/providers/binance-klines';
import { setWorkspaceFocus } from '@/lib/ui-engineering/ui-focus';
import { ChartsHeader } from './charts-header';
import './charts-terminal.css';
import { ChartsStatusBar, StudiesRail, SymbolRail, type OrderflowCapability } from './charts-rails';
import { OrderflowPanel, type DepthFeed, type OrderflowTab } from './charts-orderflow';
import { DomPanel, TapePanel } from './charts-dom';
import { ChartPane } from './charts-pane';
import { ChartsOptionsPanel } from './charts-options';
import { ChartsDrawRail } from './charts-draw-rail';
import {
  filterProfilePrints, nextTpoPeriod, tpoPeriodLabel, type ProfileWindowMode,
} from '@/lib/charts/profile-window';

const KEY_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1H', '4H', '1D', '1W'];
const EMPTY_BARS: never[] = [];

/** Which persisted study a dock tab maps to. */
const TAB_STUDY: Partial<Record<OrderflowTab, keyof ChartsStudies>> = {
  tape: 'tape',
  ladder: 'dom',
  tpo: 'tpo',
  big: 'bigTrades',
  depth: 'heatmap',
};

/** The API's footprint timeframes and the window requested for each chart TF. */
const FOOTPRINT_TF: Record<Timeframe, string> = {
  '1s': '1m', '5s': '1m', '10s': '1m', '15s': '1m', '30s': '1m',
  '1m': '1m', '2m': '1m', '3m': '3m', '5m': '5m', '10m': '5m', '15m': '15m', '30m': '30m',
  '1H': '1h', '2H': '1h', '4H': '4h', '1D': '1d', '1W': '1d', '1M': '1d',
};
const FOOTPRINT_WINDOW_MS: Record<Timeframe, number> = {
  '1s': 3_600_000, '5s': 3_600_000, '10s': 3_600_000, '15s': 3_600_000, '30s': 3_600_000,
  '1m': 6 * 3_600_000, '2m': 12 * 3_600_000, '3m': 12 * 3_600_000, '5m': 24 * 3_600_000, '10m': 24 * 3_600_000,
  '15m': 2 * 86_400_000,
  '30m': 3 * 86_400_000,
  '1H': 7 * 86_400_000,
  '2H': 7 * 86_400_000,
  '4H': 14 * 86_400_000,
  '1D': 60 * 86_400_000,
  '1W': 180 * 86_400_000,
  '1M': 365 * 86_400_000,
};

export interface ChartsScreenProps {
  /** False while the page sits in the shell's hidden keep-alive slot. */
  active?: boolean;
}

function indicatorSettings(id: string): Record<string, number | string | boolean> {
  const def = getIndicator(id);
  if (!def) return {};
  const settings: Record<string, number | string | boolean> = {};
  for (const input of def.inputs) settings[input.key] = input.default;
  return settings;
}

export function ChartsScreen({ active = true }: ChartsScreenProps) {
  const [initialCache] = useState(readCachedLayout);
  const [layout, setLayout] = useState<ChartsLayout>(
    () => initialCache.layout ?? defaultChartsLayout()
  );
  const [leftOpen, setLeftOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth >= 1536
  );
  const [rightOpen, setRightOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth >= 768
  );
  const [rightMode, setRightMode] = useState<'ai' | 'orderflow' | 'studies' | 'tools' | 'options'>('ai');
  const [rightWidth, setRightWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 360;
    try {
      const saved = Number(window.localStorage.getItem('be_charts_right_w_v1'));
      return Number.isFinite(saved) && saved >= 260 && saved <= 560 ? saved : 360;
    } catch { return 360; }
  });
  const startResizeRight = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startW = rightWidth;
    const onMove = (e: MouseEvent) => {
      const next = Math.max(260, Math.min(560, startW + (startX - e.clientX)));
      setRightWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        window.localStorage.setItem('be_charts_right_w_v1', String(rightWidth));
      } catch { /* ignore */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [rightWidth]);
  const [userTools, setUserTools] = useState<ChartToolRecord[]>([]);
  const [builtinModels, setBuiltinModels] = useState<ChartToolRecord[]>([]);
  const [aiDraft, setAiDraft] = useState<string | null>(null);
  const [inspectedTool, setInspectedTool] = useState<{ tool: ChartToolRecord; instanceId?: string } | null>(null);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [orderflowTab, setOrderflowTab] = useState<OrderflowTab>('tape');
  const [prints, setPrints] = useState<StoredTrade[]>([]);
  const [depth, setDepth] = useState<DepthFeed | null>(null);
  const [printsLoading, setPrintsLoading] = useState(false);
  const [printsReason, setPrintsReason] = useState<string | null>(null);
  const [livePrints, setLivePrints] = useState<StoredTrade[]>([]);
  const [liveDepth, setLiveDepth] = useState<DepthFeed | null>(null);
  const [liquidations, setLiquidations] = useState<Liquidation[]>([]);
  const [liqError, setLiqError] = useState<string | null>(null);
  const [capability, setCapability] = useState<OrderflowCapability | null>(null);
  const [footprint, setFootprint] = useState<FootprintFeed | null>(null);
  const [profileExact, setProfileExact] = useState<ProfileSurfaceData | null>(null);
  const [tpoExact, setTpoExact] = useState<TpoSurfaceData | null>(null);
  const [depthMap, setDepthMap] = useState<DepthGrid | null>(null);
  const [depthReason, setDepthReason] = useState<string | null>(null);
  const [customTemplates, setCustomTemplates] = useState<ChartsTemplate[]>(() => readCachedTemplates());
  const [orderflowVenue, setOrderflowVenue] = useState<string>(() => {
    try { return localStorage.getItem('be_orderflow_venue') || 'binance'; } catch { return 'binance'; }
  });
  const [footprintMode, setFootprintMode] = useState<FootprintDisplayMode>('split');
  const [corruptCache, setCorruptCache] = useState(initialCache.corrupt);
  const [isLive, setIsLive] = useState(true);
  const [visibleBars, setVisibleBars] = useState<number | null>(null);
  const [extraTfs, setExtraTfs] = useState<Timeframe[]>(['5m', '15m', '1H']);
  const [tool, setTool] = useState<DrawingToolMode>('cursor');
  const [profileMode, setProfileMode] = useState<ProfileWindowMode>('visible');
  const [tpoPeriodMin, setTpoPeriodMin] = useState(30); const [magnet, setMagnet] = useState(false); const [marquee, setMarquee] = useState(false); const [drawStyle, setDrawStyle] = useState<Partial<DrawingStyle>>({}); const [fpRatio, setFpRatio] = useState(3); const [fpDiagonal, setFpDiagonal] = useState(true);
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() => loadSavedDrawings(initialCache.layout?.symbol ?? 'AAPL'));
  const engineRef = useRef<ChartCanvasEngine | null>(null);
  const liveRef = useRef(true);
  const lastPatchRef = useRef<number>(0);

  const footprintOptions = useMemo(
    () => ({ mode: footprintMode, shadingSteps: 4, imbalanceRatio: 10 }),
    [footprintMode]
  );

  const watchlist = useWatchlist();
  const quote = useLiveQuote(layout.symbol, layout.market);
  const quoteBatch = useQuoteBatch(watchlist.items.map((item) => item.symbol));
  const railItems = watchlist.items.map((item) => {
    const row = quoteBatch.rows.find((entry) => entry.symbol === item.symbol);
    return {
      ...item,
      price: row?.price ?? null,
      changePercent: row?.changePercent,
      currency: row?.currency,
    };
  });
  // Publish the focused chart's instrument/timeframe for the agent's per-run
  // workspace context while this page is the active surface.
  useEffect(() => {
    if (!active) return;
    setWorkspaceFocus({
      tab: 'charts',
      symbol: layout.symbol,
      market: layout.market,
      interval: layout.timeframe,
    });
  }, [active, layout.symbol, layout.market, layout.timeframe]);

  const barsEntry = useChartBars(layout.symbol, layout.market, layout.timeframe);
  const bars = barsEntry.data?.bars ?? EMPTY_BARS;
  const lastBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const lastBarTime = lastBar ? (lastBar.time ?? Date.parse(lastBar.date)) || null : null;

  // A local layout always wins on boot (instant paint); the server copy is only
  // used when this device has never saved one.
  useEffect(() => {
    let cancelled = false;
    void fetchServerTemplates().then((server) => {
      if (cancelled || server.length === 0) return;
      setCustomTemplates(server);
      writeCachedTemplates(server);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (initialCache.layout) return;
    let cancelled = false;
    void fetchServerLayout().then((server) => {
      if (!cancelled && server) setLayout(server);
    });
    return () => { cancelled = true; };
  }, []);

  // Cache immediately; push to the server on a debounce. The first run with a
  // cached layout is hydration, not an edit, and must not clobber the server.
  const serverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPushed = useRef<string>('');
  const skipFirstPush = useRef(Boolean(initialCache.layout));
  useEffect(() => {
    writeCachedLayout(layout);
    if (skipFirstPush.current) {
      skipFirstPush.current = false;
      return;
    }
    if (!active) return;
    const serialized = JSON.stringify(layout);
    if (serialized === lastPushed.current) return;
    if (serverTimer.current) clearTimeout(serverTimer.current);
    serverTimer.current = setTimeout(() => {
      lastPushed.current = serialized;
      void saveServerLayout(layout);
    }, 1200);
    return () => {
      if (serverTimer.current) clearTimeout(serverTimer.current);
    };
  }, [layout, active]);

  // Orderflow capability is optional: a 404/error hides the group, so there is
  // never a study toggle the engine cannot draw.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const qs = `?symbol=${encodeURIComponent(layout.symbol)}&market=${encodeURIComponent(layout.market)}`;
    fetch(`/api/orderflow/capabilities${qs}`, { signal: controller.signal })
      .then(async (res) => (res.ok ? (await res.json()) as Partial<OrderflowCapability> : null))
      .then((body) => {
        if (cancelled || !body) return;
        setCapability({ trades: body.trades === true, depth: body.depth === true });
      })
      .catch(() => { /* runtime not connected — group stays hidden */ });
    return () => { cancelled = true; controller.abort(); };
  }, [layout.symbol, layout.market]);

  // Stored prints → footprint feed. Only fetched when the vault actually has
  // trades for this symbol; a failure/empty window leaves the feed null (the
  // canvas then falls back to candles, never to a guessed footprint).
  useEffect(() => {
    if (!capability?.trades) {
      setFootprint(null);
      return;
    }
    const controller = new AbortController();
    const timeframe = FOOTPRINT_TF[layout.timeframe] ?? '1m';
    const from = Date.now() - (FOOTPRINT_WINDOW_MS[layout.timeframe] ?? 86_400_000);
    const qs = `?symbol=${encodeURIComponent(layout.symbol)}&timeframe=${timeframe}&from=${from}`;
    fetch(`/api/orderflow/footprints${qs}`, { signal: controller.signal })
      .then(async (res) => (res.ok ? (await res.json()) as FootprintFeed : null))
      .then((feed) => {
        if (!controller.signal.aborted) setFootprint(feed && feed.columns?.length ? feed : null);
      })
      .catch(() => { /* no prints — candles stay */ });
    return () => controller.abort();
  }, [capability?.trades, layout.symbol, layout.timeframe]);

  // Raw prints for the tape/ladder/TPO dock, over the same window the candles
  // show. The dock degrades to an explicit empty state, never to fake prints.
  useEffect(() => {
    if (!capability?.trades) {
      setPrints([]);
      setPrintsReason(null);
      return;
    }
    const controller = new AbortController();
    const from = Date.now() - (FOOTPRINT_WINDOW_MS[layout.timeframe] ?? 86_400_000);
    const qs = `?symbol=${encodeURIComponent(layout.symbol)}&from=${from}&limit=1500`;
    setPrintsLoading(true);
    fetch(`/api/orderflow/trades${qs}`, { signal: controller.signal })
      .then(async (res) => (res.ok ? (await res.json()) : null))
      .then((body: { trades?: StoredTrade[]; reason?: string | null } | null) => {
        if (controller.signal.aborted) return;
        setPrints(Array.isArray(body?.trades) ? body!.trades! : []);
        setPrintsReason(body?.reason ?? null);
      })
      .catch(() => { if (!controller.signal.aborted) setPrints([]); })
      .finally(() => { if (!controller.signal.aborted) setPrintsLoading(false); });
    return () => controller.abort();
  }, [capability?.trades, layout.symbol, layout.timeframe]);

  // A real book snapshot for the ladder. Absent depth is stated, not guessed.
  useEffect(() => {
    if (!capability?.depth) {
      setDepth(null);
      return;
    }
    const controller = new AbortController();
    const qs = `?symbol=${encodeURIComponent(layout.symbol)}&levels=50`;
    fetch(`/api/orderflow/depth${qs}`, { signal: controller.signal })
      .then(async (res) => (res.ok ? (await res.json()) as DepthFeed : null))
      .then((body) => { if (!controller.signal.aborted) setDepth(body); })
      .catch(() => { if (!controller.signal.aborted) setDepth(null); });
    return () => controller.abort();
  }, [capability?.depth, layout.symbol]);

  // Live public book and tape for Binance pairs. Uses the SSE stream
  // (`/api/orderflow/stream`) when available; falls back to one snapshot request
  // when EventSource is unavailable. Other markets fall back to stored prints.
  useEffect(() => {
    if (layout.market !== 'CRYPTO') {
      setLivePrints([]);
      setLiveDepth(null);
      return;
    }
    let cancelled = false;
    const applySnapshot = (trades: StoredTrade[]) => {
      if (cancelled || !Array.isArray(trades)) return;
      setLivePrints(trades.slice(-500));
      setPrintsReason(null);
    };
    const venueQs = `&venue=${encodeURIComponent(orderflowVenue)}`;
    if (typeof EventSource === 'undefined') {
      fetch(`/api/orderflow/live?symbol=${encodeURIComponent(layout.symbol)}&limit=200${venueQs}`)
        .then(async (res) => (res.ok ? (await res.json()) : null))
        .then((body: { available?: boolean; trades?: StoredTrade[]; depth?: DepthFeed | null; reason?: string } | null) => {
          if (cancelled || !body) return;
          if (body.available && Array.isArray(body.trades)) {
            applySnapshot(body.trades);
            setLiveDepth(body.depth ?? null);
          } else {
            setLivePrints([]);
            setLiveDepth(null);
            setPrintsReason(body.reason ?? null);
          }
        })
        .catch(() => { /* leave the last good snapshot on screen */ });
      return () => { cancelled = true; };
    }
    const source = new EventSource(`/api/orderflow/stream?symbol=${encodeURIComponent(layout.symbol)}${venueQs}`);
    const parse = (event: Event): Record<string, unknown> | null => {
      try { return JSON.parse(String((event as MessageEvent).data)) as Record<string, unknown>; } catch { return null; }
    };
    const onSnapshot = (event: Event) => {
      const body = parse(event);
      const trades = Array.isArray(body?.trades) ? (body!.trades as StoredTrade[]) : [];
      applySnapshot(trades);
    };
    const onTrades = (event: Event) => {
      const body = parse(event);
      const fresh = Array.isArray(body?.trades) ? (body!.trades as StoredTrade[]) : [];
      if (!fresh.length) return;
      setLivePrints((prev) => {
        const seen = new Set(prev.map((t) => `${t.ts}|${t.price}|${t.qty}|${t.side}`));
        const merged = [...prev, ...fresh.filter((t) => !seen.has(`${t.ts}|${t.price}|${t.qty}|${t.side}`))];
        merged.sort((a, b) => a.ts - b.ts);
        return merged.slice(-500);
      });
      setPrintsReason(null);
    };
    const onDepth = (event: Event) => {
      const body = parse(event);
      if (!body) return;
      const bids = Array.isArray(body.bids) ? (body.bids as Array<{ price: number; qty: number }>) : [];
      const asks = Array.isArray(body.asks) ? (body.asks as Array<{ price: number; qty: number }>) : [];
      const bestBid = bids[0]?.price ?? null;
      const bestAsk = asks[0]?.price ?? null;
      setLiveDepth({
        available: Boolean(body.available),
        ts: typeof body.ts === 'number' ? body.ts : Date.now(),
        venue: typeof body.venue === 'string' ? body.venue : 'binance',
        bids, asks,
        spread: bestBid != null && bestAsk != null ? bestAsk - bestBid : null,
        mid: bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null,
      });
    };
    const onReason = (event: Event) => {
      const body = parse(event);
      const reason = typeof body?.reason === 'string' ? body.reason : null;
      if (reason && !cancelled) {
        setPrintsReason(reason);
        setLivePrints([]);
        setLiveDepth(null);
      }
    };
    source.addEventListener('snapshot', onSnapshot);
    source.addEventListener('trades', onTrades);
    source.addEventListener('depth', onDepth);
    source.addEventListener('unavailable', onReason);
    source.addEventListener('status', onReason);
    source.addEventListener('error', onReason);
    source.onerror = () => {
      if (!cancelled) setPrintsReason('live stream disconnected — retrying');
    };
    return () => {
      cancelled = true;
      source.removeEventListener('snapshot', onSnapshot);
      source.removeEventListener('trades', onTrades);
      source.removeEventListener('depth', onDepth);
      source.removeEventListener('unavailable', onReason);
      source.removeEventListener('status', onReason);
      source.removeEventListener('error', onReason);
      source.close();
    };
  }, [layout.symbol, layout.market, orderflowVenue]);

  const changeOrderflowVenue = useCallback((venue: string) => {
    const next = ['binance', 'bybit', 'okx', 'mexc', 'hyperliquid'].includes(venue) ? venue : 'binance';
    setOrderflowVenue(next);
    try { localStorage.setItem('be_orderflow_venue', next); } catch { /* session only */ }
  }, []);

  // Exact volume profile from the orderflow endpoint (stored prints); when the
  // vault has no prints the layer falls back to the labelled candle profile.
  useEffect(() => {
    if (!layout.studies.profile && !layout.studies.tpo) return;
    const controller = new AbortController();
    const now = Date.now();
    const from = now - (FOOTPRINT_WINDOW_MS[layout.timeframe] ?? 86_400_000);
    const qs = `?symbol=${encodeURIComponent(layout.symbol)}&from=${from}&to=${now}`;
    if (layout.studies.profile) {
      fetch(`/api/orderflow/profile${qs}`, { signal: controller.signal })
        .then(async (res) => (res.ok ? await res.json() : null))
        .then((body: (Partial<ProfileSurfaceData> & { available?: boolean }) | null) => {
          if (controller.signal.aborted) return;
          setProfileExact(body && body.available && Array.isArray(body.levels) ? {
            levels: body.levels!, poc: body.poc ?? null,
            valueArea: body.valueArea ?? null, derived: Boolean(body.derived),
            source: body.source,
          } : null);
        })
        .catch(() => { /* fallback layer stays */ });
    } else {
      setProfileExact(null);
    }
    if (layout.studies.tpo) {
      fetch(`/api/orderflow/tpo${qs}`, { signal: controller.signal })
        .then(async (res) => (res.ok ? await res.json() : null))
        .then((body: (Partial<TpoSurfaceData> & { available?: boolean }) | null) => {
          if (controller.signal.aborted) return;
          setTpoExact(body && body.available && Array.isArray(body.levels) ? {
            levels: body.levels!, poc: body.poc ?? null,
            valueLow: body.valueLow ?? null, valueHigh: body.valueHigh ?? null,
            bucketMs: body.bucketMs, periods: body.periods, total: body.total,
            derived: Boolean(body.derived),
          } : null);
        })
        .catch(() => { /* pane stays with named unavailable */ });
    } else {
      setTpoExact(null);
    }
    return () => controller.abort();
  }, [layout.studies.profile, layout.studies.tpo, layout.symbol, layout.timeframe]);

  // Depth history grid for the depth heatmap pane (stored snapshots).
  useEffect(() => {
    if (!layout.studies.heatmap) {
      setDepthMap(null);
      setDepthReason(null);
      return;
    }
    const controller = new AbortController();
    const now = Date.now();
    const from = now - (FOOTPRINT_WINDOW_MS[layout.timeframe] ?? 3_600_000);
    const res = layout.timeframe === '1m' ? 1 : 10;
    const qs = `?symbol=${encodeURIComponent(layout.symbol)}&from=${from}&to=${now}&res=${res}`;
    fetch(`/api/orderflow/depth-map${qs}`, { signal: controller.signal })
      .then(async (r) => (r.ok ? await r.json() : null))
      .then((body: (DepthGrid & { available?: boolean; reason?: string }) | null) => {
        if (controller.signal.aborted) return;
        if (body && body.available && body.rows > 0) {
          setDepthMap(body);
          setDepthReason(null);
        } else {
          setDepthMap(null);
          setDepthReason(body?.reason ?? 'no stored depth history for this window');
        }
      })
      .catch(() => { if (!controller.signal.aborted) { setDepthMap(null); setDepthReason('depth history unavailable'); } });
    return () => controller.abort();
  }, [layout.studies.heatmap, layout.symbol, layout.timeframe]);

  // Public Binance futures force orders (liquidations). No key, no polling:
  // the stream pushes every liquidation across the venue; we keep the ones for
  // this market. A blocked socket is stated, never replaced by fake events.
  useEffect(() => {
    setLiquidations([]);
    setLiqError(null);
    if (layout.market !== 'CRYPTO') return;
    const ticker = binanceSymbol(layout.symbol);
    if (!ticker) return;
    let closed = false;
    let socket: WebSocket | null = null;
    try {
      socket = new WebSocket('wss://fstream.binance.com/ws/!forceOrder@arr');
    } catch {
      setLiqError('Liquidations need a WebSocket connection; this environment blocked it.');
      return;
    }
    socket.onopen = () => { if (!closed) setLiqError(null); };
    socket.onmessage = (event) => {
      if (closed) return;
      try {
        const liq = normalizeLiquidation(JSON.parse(String(event.data)), ticker);
        if (liq) setLiquidations((prev) => [liq, ...prev].slice(0, 120));
      } catch { /* unrelated frame */ }
    };
    socket.onerror = () => {
      if (!closed) setLiqError('Liquidations stream unavailable (network or venue).');
    };
    return () => {
      closed = true;
      try { socket?.close(); } catch { /* already closed */ }
    };
  }, [layout.symbol, layout.market]);

  const patch = useCallback((next: Partial<ChartsLayout>) => {
    setLayout((prev) => ({ ...prev, ...next, templateId: next.templateId ?? null }));
    setCorruptCache(false);
  }, []);

  // Drawings are per symbol and shared with the ECharts chart's document.
  useEffect(() => {
    setDrawings(loadSavedDrawings(layout.symbol));
    setTool('cursor');
  }, [layout.symbol]);

  const onDrawingsChange = useCallback((next: ChartDrawing[]) => {
    setDrawings(next);
    saveDrawings(layout.symbol, next);
  }, [layout.symbol]);

  const pickSymbol = useCallback((symbol: string, market: string) => {
    const next = symbol.trim().toUpperCase() || 'AAPL';
    // A Binance-listed base/pair implies the crypto market even when the
    // caller passed the default US hint (e.g. typing "BTC" in the header).
    const resolved = binanceSymbol(next) && (!market || market === 'US') ? 'CRYPTO' : (market || 'US');
    patch({ symbol: next, market: resolved });
  }, [patch]);

  const toggleIndicator = useCallback((id: string) => {
    setLayout((prev) => {
      const has = prev.indicators.some((i) => i.id === id);
      const indicators = has
        ? prev.indicators.filter((i) => i.id !== id)
        : [...prev.indicators, { id, settings: indicatorSettings(id) }];
      return { ...prev, indicators, templateId: null };
    });
  }, []);

  const updateIndicator = useCallback((id: string, key: string, value: number) => {
    setLayout((prev) => ({
      ...prev,
      indicators: prev.indicators.map((config) =>
        config.id === id ? { ...config, settings: { ...config.settings, [key]: value } } : config
      ),
      templateId: null,
    }));
  }, []);

  const toggleStudy = useCallback((key: keyof ChartsStudies) => {
    const turningOn = !layout.studies[key];
    if (turningOn && key !== 'footprint' && key !== 'profile') {
      const tab = (Object.keys(TAB_STUDY) as OrderflowTab[]).find((entry) => TAB_STUDY[entry] === key);
      if (tab) {
        setOrderflowTab(tab);
        setRightMode('orderflow');
        setRightOpen(true);
      }
    }
    setLayout((prev) => {
      const studies = { ...prev.studies, [key]: !prev.studies[key] };
      const paneTree = key === 'tpo' || key === 'heatmap' || key === 'monitor' || key === 'book3d' ? derivePaneTree(studies) : prev.paneTree;
      return { ...prev, studies, paneTree, templateId: null };
    });
  }, [layout.studies]);

  const openOrderflow = useCallback((tab: OrderflowTab) => {
    setOrderflowTab(tab);
    setRightMode('orderflow');
    setRightOpen(true);
    const study = TAB_STUDY[tab];
    if (study) setLayout((prev) => ({ ...prev, studies: { ...prev.studies, [study]: true } }));
  }, []);

  const studyActive = useCallback((tab: OrderflowTab) => {
    const study = TAB_STUDY[tab];
    return study ? layout.studies[study] : false;
  }, [layout.studies]);

  const allTemplates = useMemo<ChartsTemplate[]>(
    () => [...CHARTS_TEMPLATES, ...customTemplates.filter((t) => !CHARTS_TEMPLATES.some((builtin) => builtin.id === t.id))],
    [customTemplates],
  );

  const applyTemplate = useCallback((id: string) => {
    setLayout((prev) => applyChartsTemplate(prev, id, allTemplates) ?? prev);
  }, [allTemplates]);

  const saveTemplate = useCallback((name: string) => {
    setLayout((prev) => {
      const template = templateFromLayout(prev, name);
      const next = [template, ...customTemplates.filter((t) => t.id !== template.id)];
      setCustomTemplates(next);
      writeCachedTemplates(next);
      void saveServerTemplates(next);
      return { ...prev, templateId: template.id };
    });
  }, [customTemplates]);

  const deleteTemplate = useCallback((id: string) => {
    const next = customTemplates.filter((t) => t.id !== id);
    setCustomTemplates(next);
    writeCachedTemplates(next);
    void saveServerTemplates(next);
    setLayout((prev) => (prev.templateId === id ? { ...prev, templateId: null } : prev));
  }, [customTemplates]);

  const resetChart = useCallback(() => {
    engineRef.current?.resetZoom();
  }, []);

  const onCanvasReady = useCallback((engine: ChartCanvasEngine | null) => {
    engineRef.current = engine;
    const viewport = engine?.getViewport();
    if (viewport) {
      liveRef.current = viewport.live;
      setIsLive(viewport.live);
    }
  }, []);

  const handleViewport = useCallback((viewport: ChartViewport) => {
    setVisibleBars(Math.max(1, Math.round(viewport.visibleBars)));
    if (viewport.live !== liveRef.current) {
      liveRef.current = viewport.live;
      setIsLive(viewport.live);
    }
  }, []);

  const goLive = useCallback(() => engineRef.current?.goToLive(), []);
  const zoomIn = useCallback(() => engineRef.current?.zoomBy(0.8), []);
  const zoomOut = useCallback(() => engineRef.current?.zoomBy(1.25), []);

  // Page-level chart hotkeys. Ignored while typing or with modifiers.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const index = Number(event.key) - 1;
      if (Number.isInteger(index) && index >= 0 && index < KEY_TIMEFRAMES.length) {
        event.preventDefault();
        patch({ timeframe: KEY_TIMEFRAMES[index] });
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        engineRef.current?.zoomBy(0.8);
      } else if (event.key === '-') {
        event.preventDefault();
        engineRef.current?.zoomBy(1.25);
      } else if (event.key === '0') {
        event.preventDefault();
        engineRef.current?.resetZoom();
      } else if (event.key === 'l' || event.key === 'L') {
        event.preventDefault();
        engineRef.current?.goToLive();
      } else if (event.key === 'Escape') {
        setTool('cursor');
        engineRef.current?.cancelDrawing();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (engineRef.current?.deleteSelected()) event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, patch]);

  const chartBars = bars;
  const feedPrints = livePrints.length ? livePrints : prints;
  const profilePrints = useMemo(
    () => filterProfilePrints(feedPrints, { mode: profileMode, bars, visibleBars }),
    [feedPrints, profileMode, bars, visibleBars]
  );
  const feedDepth = liveDepth ?? depth;
  const feedCapability = feedPrints.length
    ? { trades: true, depth: Boolean(feedDepth?.available || capability?.depth) }
    : capability;
  // Use stored footprint columns when available; otherwise build real-trade
  // footprint columns directly from live venue prints (never simulated).
  const activeFootprint = useMemo<FootprintFeed | null>(() => {
    const fpSettings = {
      options: { imbalanceRatio: fpRatio, diagonalImbalance: fpDiagonal, scale: 'visible' as const },
    };
    if (footprint?.columns.length) return { ...footprint, ...fpSettings };
    if (!livePrints.length) return null;
    const tf = FOOTPRINT_TF[layout.timeframe] ?? '1m';
    const built = footprintFromTrades(livePrints, { bucketMs: bucketMsForTimeframe(tf) });
    if (!built.columns.length) return null;
    return {
      symbol: layout.symbol,
      timeframe: tf,
      bucketMs: built.bucketMs,
      step: built.step,
      trades: built.trades,
      derived: false,
      columns: built.columns,
      ...fpSettings,
    };
  }, [footprint, livePrints, layout.symbol, layout.timeframe, fpRatio, fpDiagonal]);

  const toolRecords = useMemo(() => mergeChartToolRecords(userTools, builtinModels), [userTools, builtinModels]);
  const toolRecordBySlug = useMemo(() => {
    const map = new Map<string, ChartToolRecord>();
    for (const record of toolRecords) map.set(record.slug, record);
    return map;
  }, [toolRecords]);

  const refreshTools = useCallback(() => {
    let cancelled = false;
    setToolsLoading(true);
    void fetchChartTools().then((res) => {
      if (cancelled) return;
      setToolsLoading(false);
      if (!res.ok) {
        setToolsError(res.error ?? 'unavailable');
        return;
      }
      setToolsError(null);
      setUserTools(res.tools);
      if (Array.isArray(res.models)) setBuiltinModels(res.models);
      if (res.layoutPatch && res.layoutPatch.revision !== lastPatchRef.current) {
        lastPatchRef.current = res.layoutPatch.revision;
        const patch = res.layoutPatch.patch ?? {};
        // Apply AI drawingsPatch immediately if present
        if (patch.drawingsPatch && typeof patch.drawingsPatch === 'object') {
          const dp = patch.drawingsPatch as { op?: string; drawings?: unknown[]; ids?: string[] };
          const op = String(dp.op || 'add').toLowerCase();
          onDrawingsChange((() => {
            const current = drawings.slice();
            if (op === 'clear_ai') {
              return current.filter((d) => (d as unknown as { origin?: string }).origin !== 'ai');
            }
            if (op === 'remove' && Array.isArray(dp.ids)) {
              const drop = new Set(dp.ids);
              return current.filter((d) => !drop.has(d.id));
            }
            if ((op === 'add' || op === 'update') && Array.isArray(dp.drawings)) {
              const byId = new Map(current.map((d) => [d.id, d]));
              for (const raw of dp.drawings) {
                if (!raw || typeof raw !== 'object') continue;
                const item = raw as ChartDrawing;
                const id = item.id || `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
                byId.set(id, { ...item, id });
              }
              return [...byId.values()];
            }
            return current;
          })());
        }
        setLayout((prev) => {
          const next: ChartsLayout = { ...prev };
          if (typeof patch.symbol === 'string' && patch.symbol.trim()) next.symbol = patch.symbol.trim().toUpperCase();
          if (typeof patch.market === 'string' && patch.market.trim()) next.market = patch.market.trim().toUpperCase();
          if (typeof patch.timeframe === 'string') {
            const tf = patch.timeframe as ChartsLayout['timeframe'];
            if (['1m', '3m', '5m', '15m', '30m', '1H', '2H', '4H', '1D', '1W', '1M'].includes(tf)) next.timeframe = tf;
          }
          if (typeof patch.chartType === 'string') next.chartType = patch.chartType as ChartsLayout['chartType'];
          if (patch.panes === 1 || patch.panes === 2 || patch.panes === 4) next.panes = patch.panes;
          if (Array.isArray(patch.indicators)) {
            next.indicators = (patch.indicators as Array<{ id?: unknown; settings?: unknown }>)
              .filter((item) => item && typeof item.id === 'string')
              .slice(0, 8)
              .map((item) => ({ id: String(item.id), settings: (item.settings && typeof item.settings === 'object' ? item.settings : {}) as Record<string, number | string | boolean> }));
          }
          if (patch.studies && typeof patch.studies === 'object') {
            next.studies = { ...next.studies, ...(patch.studies as Partial<ChartsStudies>) };
          }
          if (Array.isArray(patch.tools)) {
            const patchedTools: ChartToolLayoutItem[] = (patch.tools as Array<Record<string, unknown>>)
              .filter((item) => item && typeof item.slug === 'string')
              .slice(0, 12)
              .map((item, i) => ({
                instanceId: typeof item.instanceId === 'string' && item.instanceId ? item.instanceId : `ai-tool-${i}-${Date.now().toString(36)}`,
                slug: String(item.slug),
                version: typeof item.version === 'string' ? item.version : '1.0.0',
                placement: item.placement === 'overlay' || item.placement === 'dock' ? item.placement : 'pane',
                params: (item.params && typeof item.params === 'object' ? item.params : {}) as Record<string, unknown>,
                settings: (item.settings && typeof item.settings === 'object' ? item.settings : {}) as Record<string, unknown>,
                visible: item.visible !== false,
              }));
            next.tools = patchedTools;
          }
          return { ...next, templateId: null };
        });
        void ackChartLayoutPatch(res.layoutPatch.revision);
      }
      // Server attachments are the effective layout tools (AI can attach from
      // chat). Keep the local layout in step without losing local stashes.
      const mapped: ChartToolLayoutItem[] = res.attachments.map((a) => ({
        instanceId: a.instanceId,
        slug: a.slug,
        version: a.version,
        placement: a.placement,
        params: a.params ?? {},
        settings: a.settings ?? {},
        visible: a.visible !== false,
      }));
      const patchedTools = Boolean(res.layoutPatch?.patch && Array.isArray(res.layoutPatch.patch.tools));
      if (!patchedTools) {
        setLayout((prev) => {
          // Keep local fallback instances (built-in examples attached when the
          // Python runtime could not persist the attachment) across polls.
          const localOnly = prev.tools.filter((tool) => tool.instanceId.startsWith('local-'));
          const serverIds = new Set(mapped.map((tool) => tool.instanceId));
          const merged = [...mapped, ...localOnly.filter((tool) => !serverIds.has(tool.instanceId))];
          const same = JSON.stringify(prev.tools) === JSON.stringify(merged);
          if (same) return prev;
          return { ...prev, tools: merged };
        });
      }
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!active) return;
    const cancel = refreshTools();
    const timer = setInterval(refreshTools, 8000);
    return () => {
      if (typeof cancel === 'function') cancel();
      clearInterval(timer);
    };
  }, [active, refreshTools]);

  const onAttachTool = useCallback(async (slug: string, placement: 'overlay' | 'pane' | 'dock') => {
    const record = toolRecordBySlug.get(slug);
    const manifest = record?.manifest;
    const params: Record<string, unknown> = {};
    for (const [key, spec] of Object.entries(manifest?.params ?? {})) params[key] = spec.default;
    const attachment = await attachChartTool({ slug, placement, params, settings: manifest?.settingsSchema ?? {} });
    setLayout((prev) => {
      if (attachment) {
        const next: ChartToolLayoutItem = {
          instanceId: attachment.instanceId, slug: attachment.slug, version: attachment.version,
          placement: attachment.placement, params: attachment.params ?? params,
          settings: attachment.settings ?? {}, visible: attachment.visible !== false,
        };
        if (prev.tools.some((t) => t.instanceId === next.instanceId)) return prev;
        return { ...prev, tools: [...prev.tools, next], templateId: null };
      }
      // Runtime unavailable: keep a local instance so built-in examples still work.
      const instanceId = `local-${slug}-${Date.now().toString(36)}`;
      return {
        ...prev,
        tools: [...prev.tools, {
          instanceId, slug, version: manifest?.version ?? '1.0.0', placement,
          params, settings: manifest?.settingsSchema ?? {}, visible: true,
        }],
        templateId: null,
      };
    });
  }, [toolRecordBySlug]);

  const onDetachTool = useCallback(async (instanceId: string) => {
    if (!instanceId.startsWith('local-')) await detachChartTool(instanceId);
    setLayout((prev) => ({ ...prev, tools: prev.tools.filter((t) => t.instanceId !== instanceId), templateId: null }));
  }, []);

  const liveProfile = useMemo<ProfileSurfaceData | null>(() => {
    if (profileExact) return profileExact;
    if (!layout.studies.profile || profilePrints.length < 5) return null;
    const step = derivePriceStep(profilePrints);
    const profile = volumeProfile(
      profilePrints.map((t) => ({ time: t.ts, price: t.price, qty: t.qty, side: t.side })),
      { step }
    );
    return {
      levels: profile.levels, poc: profile.poc, valueArea: profile.valueArea,
      derived: false, source: `live:${profileMode}`, trades: profilePrints.length,
    };
  }, [profileExact, layout.studies.profile, profilePrints, profileMode]);

  const liveTpo = useMemo<TpoSurfaceData | null>(() => {
    if (tpoExact) return tpoExact;
    if (!layout.studies.tpo || profilePrints.length < 5) return null;
    const profile = buildTpo(profilePrints, {
      step: derivePriceStep(profilePrints), maxLevels: 60, bucketMs: tpoPeriodMin * 60_000,
    });
    return {
      levels: profile.levels, poc: profile.poc, valueLow: profile.valueLow, valueHigh: profile.valueHigh,
      bucketMs: profile.bucketMs, periods: profile.periods, total: profile.total, derived: false,
      initialBalance: profile.initialBalance, singlePrints: profile.singlePrints,
    };
  }, [tpoExact, layout.studies.tpo, profilePrints, tpoPeriodMin]);

  const chartSurfaces = useMemo<ChartSurfaces>(() => ({
    profile: liveProfile && activeFootprint?.columns.length ? { ...liveProfile, nakedPocs: trackNakedPocs(profileRanges(activeFootprint.columns)).filter((l) => l.status === 'naked').map((l) => l.price) } : liveProfile,
    tpo: liveTpo,
    depthMap,
    depthReason,
    tpoReason: !liveTpo && layout.studies.tpo ? printsReason ?? 'no trade prints for TPO in this window' : null,
    bubbles: layout.studies.bigTrades && feedPrints.length ? feedPrints : null,
    liquidations: layout.studies.liquidations && liquidations.length ? liquidations.map((l) => ({
      ts: l.ts, price: l.price, qty: l.qty, side: l.side,
    })) : null,
    reason: printsReason ?? capability?.reason ?? null,
  }), [liveProfile, liveTpo, activeFootprint, depthMap, depthReason, layout.studies.tpo, layout.studies.bigTrades, layout.studies.liquidations, feedPrints, liquidations, printsReason, capability?.reason]);

  const surfacePanes = useMemo(
    () => surfacePaneLayout(layout.paneTree),
    [layout.paneTree]
  );

  const sideBySideSurfacePanes = useCallback(() => {
    setLayout((prev) => ({
      ...prev,
      paneTree: groupPaneNodesHorizontal(prev.paneTree, flattenPaneTree(prev.paneTree).map((leaf) => leaf.id)),
      templateId: null,
    }));
  }, []);
  const stackSurfacePanes = useCallback(() => {
    setLayout((prev) => ({ ...prev, paneTree: stackPaneNodes(prev.paneTree), templateId: null }));
  }, []);

  const moveSurfacePane = useCallback((id: string, direction: -1 | 1) => {
    setLayout((prev) => ({ ...prev, paneTree: movePaneNode(prev.paneTree, id, direction), templateId: null }));
  }, []);
  const toggleSurfacePane = useCallback((id: string) => {
    setLayout((prev) => ({ ...prev, paneTree: togglePaneCollapsed(prev.paneTree, id), templateId: null }));
  }, []);
  const reorderSurfacePane = useCallback((sourceId: string, targetId: string) => {
    setLayout((prev) => ({ ...prev, paneTree: reorderPaneNodesById(prev.paneTree, sourceId, targetId), templateId: null }));
  }, []);
  const removeSurfacePane = useCallback((id: string) => {
    setLayout((prev) => {
      const leaf = flattenPaneTree(prev.paneTree).find((entry) => entry.id === id);
      let studies = prev.studies;
      if (leaf?.surface === 'builtin.tpo') studies = { ...studies, tpo: false };
      if (leaf?.surface === 'builtin.depth-heatmap') studies = { ...studies, heatmap: false };
      return { ...prev, studies, paneTree: removePaneNode(prev.paneTree, id), templateId: null };
    });
  }, []);

  const exportPng = useCallback(() => {
    const dataUrl = engineRef.current?.exportPng();
    if (!dataUrl || typeof document === 'undefined') return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${layout.symbol}-${layout.timeframe}.png`;
    link.click();
  }, [layout.symbol, layout.timeframe]);

  const exportCsv = useCallback(() => {
    if (typeof document === 'undefined') return;
    const header = 'time,open,high,low,close,volume';
    const rows = bars.map((bar) => {
      const time = typeof bar.time === 'number' ? new Date(bar.time).toISOString() : bar.date;
      return [time, bar.open ?? '', bar.high ?? '', bar.low ?? '', bar.close, bar.volume ?? ''].join(',');
    });
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${layout.symbol}-${layout.timeframe}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [bars, layout.symbol, layout.timeframe]);

  const toolSnapshot = useMemo(() => buildChartToolSnapshot({
    symbol: layout.symbol,
    market: layout.market,
    timeframe: layout.timeframe,
    bars: chartBars,
    trades: feedPrints,
    depth: feedDepth,
    liquidations,
    capabilities: {
      trades: Boolean(feedCapability?.trades),
      depth: Boolean(feedDepth?.available || feedCapability?.depth),
      depthHistory: Boolean(layout.studies.heatmap),
      liquidations: layout.market === 'CRYPTO' && liquidations.length > 0,
      derived: activeFootprint?.derived === true,
      venue: feedDepth?.venue ?? null,
      reason: printsReason ?? capability?.reason ?? null,
      freshness: livePrints.length ? 'live' : prints.length ? 'historical' : 'unavailable',
    },
    source: livePrints.length ? 'binance' : 'jdds',
    freshness: livePrints.length ? 'live' : 'historical',
    visible: { count: visibleBars ?? undefined },
  }), [layout.symbol, layout.market, layout.timeframe, layout.studies.heatmap, chartBars, feedPrints, feedDepth, liquidations, feedCapability, activeFootprint, printsReason, capability?.reason, livePrints.length, prints.length, visibleBars]);

  const sandboxOutputs = useSandboxChartToolOutputs(toolRecords, layout.tools, toolSnapshot, active);

  const pythonModels = usePythonModels({
    attachments: layout.tools,
    records: toolRecords,
    symbol: layout.symbol,
    market: layout.market,
    timeframe: layout.timeframe,
    bars: toolSnapshot.bars,
    freshness: toolSnapshot.provenance.freshness,
    source: toolSnapshot.provenance.source,
  });

  const activePythonModels = useMemo(
    () =>
      layout.tools
        .filter((a) => a.visible !== false && toolRecordBySlug.get(a.slug)?.manifest.render.mode === 'python')
        .map((a) => ({
          instanceId: a.instanceId,
          slug: a.slug,
          title: toolRecordBySlug.get(a.slug)?.manifest.name ?? a.slug,
        })),
    [layout.tools, toolRecordBySlug],
  );

  const onUpdateToolParams = useCallback((instanceId: string, nextParams: Record<string, unknown>) => {
    setLayout((prev) => ({
      ...prev,
      tools: prev.tools.map((t) => (t.instanceId === instanceId ? { ...t, params: nextParams } : t)),
      templateId: null,
    }));
  }, []);

  const toolOutputs = useMemo<ToolRenderOutput[]>(() => {
    const out: ToolRenderOutput[] = [];
    for (const instance of layout.tools) {
      if (instance.visible === false) continue;
      const record = toolRecordBySlug.get(instance.slug);
      if (!record) {
        out.push({
          instanceId: instance.instanceId, toolId: instance.slug, title: instance.slug,
          placement: instance.placement, display: [{ t: 'unavailable', message: `${instance.slug} is not installed` }],
          readout: [], unavailable: 'tool not installed',
        });
        continue;
      }
      if (record.manifest.render.mode === 'python') {
        continue; // Expanded below from pythonModels.expandedOutputs
      }
      if (record.manifest.render.mode === 'sandbox') {
        out.push(sandboxOutputs[instance.instanceId] ?? {
          instanceId: instance.instanceId, toolId: instance.slug, title: record.manifest.name,
          placement: instance.placement, display: [{ t: 'unavailable', message: `Starting ${record.manifest.name} sandbox…` }],
          readout: [], unavailable: null,
        });
        continue;
      }
      out.push(evaluateAttachment(record, {
        instanceId: instance.instanceId, slug: instance.slug, version: instance.version,
        placement: instance.placement, params: instance.params ?? {}, settings: instance.settings ?? {}, visible: true,
      }, toolSnapshot));
    }
    return [...out, ...pythonModels.expandedOutputs];
  }, [layout.tools, toolRecordBySlug, toolSnapshot, sandboxOutputs, pythonModels.expandedOutputs]);

  // Publish a compact chart state for the harness (`chart_get_state`).
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      void publishChartState({
        symbol: layout.symbol,
        market: layout.market,
        timeframe: layout.timeframe,
        chartType: layout.chartType,
        capabilities: {
          trades: Boolean(feedCapability?.trades),
          depth: Boolean(feedDepth?.available || feedCapability?.depth),
          depthHistory: Boolean(layout.studies.heatmap),
          liquidations: layout.market === 'CRYPTO' && liquidations.length > 0,
          derived: activeFootprint?.derived === true,
          venue: feedDepth?.venue ?? null,
          reason: printsReason ?? capability?.reason ?? null,
        },
        tools: layout.tools.map((t) => ({ slug: t.slug, placement: t.placement, params: t.params ?? {} })),
        indicators: layout.indicators,
        drawings: drawings.slice(0, 100) as unknown as Array<Record<string, unknown>>,
        visibleRange: { count: visibleBars ?? undefined },
        barCount: chartBars.length,
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [active, layout.symbol, layout.market, layout.timeframe, layout.chartType, layout.indicators, layout.studies.heatmap, layout.tools, drawings, chartBars.length, feedCapability, feedDepth, feedDepth?.venue, feedDepth?.available, liquidations, activeFootprint, printsReason, capability, visibleBars]);
  const lastClose = lastBar?.close ?? null;
  const prevClose = bars.length > 1 ? bars[bars.length - 2].close : null;
  const fallbackChange = lastClose != null && prevClose ? ((lastClose - prevClose) / prevClose) * 100 : 0;

  const flushChartState = useCallback(async () => {
    await publishChartState({
      symbol: layout.symbol,
      market: layout.market,
      timeframe: layout.timeframe,
      chartType: layout.chartType,
      capabilities: {
        trades: Boolean(feedCapability?.trades),
        depth: Boolean(feedDepth?.available || feedCapability?.depth),
        depthHistory: Boolean(layout.studies.heatmap),
        liquidations: layout.market === 'CRYPTO' && liquidations.length > 0,
        derived: activeFootprint?.derived === true,
        venue: feedDepth?.venue ?? null,
        reason: printsReason ?? capability?.reason ?? null,
      },
      tools: layout.tools.map((t) => ({ slug: t.slug, placement: t.placement, params: t.params ?? {} })),
      indicators: layout.indicators,
      drawings: drawings.slice(0, 100) as unknown as Array<Record<string, unknown>>,
      visibleRange: { count: visibleBars ?? undefined },
      barCount: chartBars.length,
    });
  }, [layout.symbol, layout.market, layout.timeframe, layout.chartType, layout.indicators, layout.studies.heatmap, layout.tools, drawings, chartBars.length, feedCapability, feedDepth, liquidations, activeFootprint, printsReason, capability, visibleBars]);

  // One right-hand panel: AI Copilot (QuantPad-style), orderflow dock,
  // indicator/study settings, chart tools, and options.
  const sidePanel = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 gap-px border-b border-[var(--ct-line)] bg-transparent">
        {([
          ['ai', 'AI'],
          ['orderflow', 'Orderflow'],
          ['studies', 'Studies'],
          ['tools', 'Tools'],
          ['options', 'Options'],
        ] as Array<['ai' | 'orderflow' | 'studies' | 'tools' | 'options', string]>).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => setRightMode(mode)}
            aria-pressed={rightMode === mode}
            className={cn(
              'flex-1 border-b-2 px-1.5 py-1.5 text-[10px] font-semibold tracking-normal transition-colors cursor-pointer',
              rightMode === mode
                ? 'border-white/30 text-[var(--ct-text)]'
                : 'border-transparent text-[var(--ct-dim)] hover:text-[var(--ct-text)]',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {rightMode === 'ai' ? (
          <ChartsChatPanel
            symbol={layout.symbol}
            market={layout.market}
            timeframe={layout.timeframe}
            indicatorCount={layout.indicators.length}
            toolCount={layout.tools.length}
            drawingCount={drawings.length}
            barCount={chartBars.length}
            activeModels={activePythonModels}
            initialDraft={aiDraft}
            onDraftConsumed={() => setAiDraft(null)}
            onFlushState={flushChartState}
            onToolsChanged={() => { void refreshTools(); }}
            onClose={() => setRightOpen(false)}
          />
        ) : rightMode === 'options' ? (
          <ChartsOptionsPanel
            symbol={layout.symbol}
            spot={quote.found ? quote.price : lastClose}
            currency={quote.found ? quote.currency : layout.market === 'CRYPTO' ? 'USDT' : '$'}
            bars={chartBars}
          />
        ) : rightMode === 'tools' ? (
          <ChartToolsPanel
            tools={toolRecords}
            attachments={layout.tools}
            capability={{ ...feedCapability, reason: printsReason ?? capability?.reason ?? null }}
            loading={toolsLoading}
            error={toolsError}
            modelBundles={pythonModels.bundles}
            modelErrors={pythonModels.errors}
            modelLoading={pythonModels.loading}
            onAttach={onAttachTool}
            onDetach={onDetachTool}
            onUpdateParams={onUpdateToolParams}
            onInspectTool={(tool, instanceId) => setInspectedTool({ tool, instanceId })}
            onFocusAi={(draft) => {
              setRightOpen(true);
              setRightMode('ai');
              if (draft) setAiDraft(draft);
            }}
            onRefresh={() => { void refreshTools(); }}
            onClose={() => setRightOpen(false)}
          />
        ) : rightMode === 'orderflow' ? (
          orderflowTab === 'tape' ? (
            <div className="glass-card flex h-full min-h-0 flex-col overflow-hidden border border-[var(--ct-line)]">
              <div className="min-h-0 flex-[1.05]">
                <DomPanel
                  symbol={layout.symbol}
                  timeframe={layout.timeframe}
                  trades={feedPrints}
                  depth={feedDepth}
                  loading={printsLoading}
                  onStudies={() => setRightMode('studies')}
                />
              </div>
              <div className="min-h-0 flex-1">
                <TapePanel symbol={layout.symbol} trades={feedPrints} />
              </div>
            </div>
          ) : (
            <OrderflowPanel
              symbol={layout.symbol}
              timeframe={layout.timeframe}
              trades={feedPrints}
              depth={feedDepth}
              liquidations={liquidations}
              liqError={liqError}
              tab={orderflowTab}
              capability={feedCapability}
              loading={printsLoading}
              reason={printsReason}
              onTab={openOrderflow}
              onClose={() => setRightOpen(false)}
              onOpenStudies={() => setRightMode('studies')}
            />
          )
        ) : (
          <StudiesRail
            activeIndicators={layout.indicators.map((i) => i.id)}
            indicatorSettings={Object.fromEntries(layout.indicators.map((i) => [i.id, i.settings]))}
            onUpdateIndicator={updateIndicator}
            studies={layout.studies}
            venue={orderflowVenue}
            onVenueChange={changeOrderflowVenue}
            paneTree={layout.paneTree}
        onSideBySidePanes={sideBySideSurfacePanes}
        onStackPanes={stackSurfacePanes}
            onMovePane={moveSurfacePane}
            onTogglePane={toggleSurfacePane}
            onRemovePane={removeSurfacePane}
            onReorderPane={reorderSurfacePane}
            capability={feedCapability}
            onToggleIndicator={toggleIndicator}
            onToggleStudy={toggleStudy}
            onClose={() => setRightOpen(false)}
          />
        )}
      </div>
      <ChartToolDock outputs={toolOutputs} />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col text-[var(--ct-text)]" data-charts-page>
      <ChartsHeader
        layout={layout}
        price={quote.found ? quote.price : lastClose}
        changePercent={quote.found ? quote.changePercent : fallbackChange}
        currency={quote.found ? quote.currency : layout.market === 'CRYPTO' ? 'USDT' : '$'}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        onPickSymbol={pickSymbol}
        onTimeframe={(timeframe) => patch({ timeframe })}
        onChartType={(chartType: ChartType) => patch({ chartType })}
        onToggleIndicator={toggleIndicator}
        onTemplate={applyTemplate}
        templates={allTemplates}
        onSaveTemplate={saveTemplate}
        onDeleteTemplate={deleteTemplate}
        onExportPng={exportPng}
        onExportCsv={exportCsv}
        onReset={resetChart}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleRight={() => setRightOpen((v) => !v)}
        aiOpen={rightOpen && rightMode === 'ai'}
        onToggleAi={() => {
          if (rightOpen && rightMode === 'ai') setRightOpen(false);
          else {
            setRightMode('ai');
            setRightOpen(true);
          }
        }}
        onPanes={(panes) => patch({ panes })}
        onLive={goLive}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        isLive={isLive}
        visibleBars={visibleBars}
      />

      <div className="flex h-8 shrink-0 flex-nowrap items-center gap-1 overflow-x-auto border-b border-[var(--ct-line)] bg-[var(--ct-bar)] px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <span className="mr-1 shrink-0 text-[10px] font-semibold tracking-normal text-muted-foreground/60">
          Studies
        </span>
        <button
          type="button"
          onClick={() => toggleStudy('profile')}
          aria-pressed={layout.studies.profile}
          title="Visible-range volume profile from candle volume (derived — trades give the exact one)"
          className={cn(
            'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
            layout.studies.profile
              ? 'bg-foreground/15 text-foreground'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
          )}
        >
          Profile
        </button>
        {layout.studies.profile && (
          <button
            type="button"
            onClick={() => setProfileMode((m) => (m === 'visible' ? 'session' : m === 'session' ? 'anchored' : 'visible'))}
            title="Volume profile time window"
            className="shrink-0 rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
          >
            {profileMode}
          </button>
        )}
        {layout.studies.tpo && (
          <button
            type="button"
            onClick={() => setTpoPeriodMin((m) => nextTpoPeriod(m))}
            title="TPO period length"
            className="shrink-0 rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
          >
            TPO {tpoPeriodLabel(tpoPeriodMin)}
          </button>
        )}
        {([['monitor', 'Monitor'], ['book3d', '3D book']] as Array<[keyof ChartsStudies, string]>).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => toggleStudy(key)}
            aria-pressed={layout.studies[key] === true}
            title={key === 'monitor' ? 'Orderflow Monitor pane' : '3D order-book depth surface pane'}
            className={cn(
              'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
              layout.studies[key] ? 'bg-foreground/15 text-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => toggleStudy('footprint')}
          aria-pressed={layout.studies.footprint}
          disabled={!feedCapability?.trades}
          title={
            feedCapability?.trades
              ? 'Footprint from real trade prints (per-candle bid/ask clusters)'
              : 'Needs trade prints for this symbol — switch to a crypto pair or enable the orderflow collector'
          }
          className={cn(
            'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
            !feedCapability?.trades
              ? 'cursor-not-allowed text-muted-foreground/35'
              : layout.studies.footprint
                ? 'bg-foreground/15 text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
          )}
        >
          Footprint
        </button>
        {layout.studies.footprint && feedCapability?.trades && (
          <>
            <button
              type="button"
              onClick={() => setFpRatio((r) => (r >= 4 ? 2 : r + 1))}
              title="Footprint imbalance ratio"
              className="shrink-0 rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
            >
              Imb {fpRatio}:1
            </button>
            <button
              type="button"
              onClick={() => setFpDiagonal((v) => !v)}
              aria-pressed={fpDiagonal}
              title="Diagonal imbalance ticks"
              className={cn(
                'shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] transition-colors',
                fpDiagonal ? 'border-white/20 bg-foreground/15 text-foreground' : 'border-white/10 text-muted-foreground hover:text-foreground',
              )}
            >
              Diag
            </button>
            <select
              aria-label="Footprint display mode"
              title="How the bid/ask clusters are drawn"
              value={footprintMode}
              onChange={(event) => setFootprintMode(event.target.value as FootprintDisplayMode)}
              className="shrink-0 rounded-md border border-border/40 bg-background/60 px-1 py-0.5 text-[10px] text-muted-foreground outline-none focus:border-border"
            >
              <option value="split">Bid | Ask</option>
              <option value="stacked">Stacked</option>
              <option value="delta">Delta</option>
            </select>
          </>
        )}
        {feedCapability?.trades && (
          <>
            <span className="mx-1 h-3 w-px shrink-0 bg-border/50" aria-hidden />
            {([
              ['tape', 'Tape'],
              ['ladder', 'Ladder'],
              ['tpo', 'TPO'],
              ['big', 'Big'],
              ['values', 'Values'],
              ['liq', 'Liq'],
            ] as Array<[OrderflowTab, string]>).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => openOrderflow(tab)}
                aria-pressed={rightOpen && rightMode === 'orderflow' && orderflowTab === tab}
                title={`Open the ${label} orderflow panel`}
                className={cn(
                  'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  rightOpen && rightMode === 'orderflow' && orderflowTab === tab
                    ? 'bg-foreground/15 text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </>
        )}
        <button
          type="button"
          onClick={() => { setRightMode('tools'); setRightOpen(true); }}
          aria-pressed={rightOpen && rightMode === 'tools'}
          title="Chart Tools — built-in + AI-created overlays, panes and studies"
          className={cn(
            'shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors',
            rightOpen && rightMode === 'tools'
              ? 'border-white/20 bg-foreground/15 text-foreground'
              : 'border-white/10 text-muted-foreground hover:bg-accent/50 hover:text-foreground',
          )}
        >
          Tools{layout.tools.length ? ` (${layout.tools.length})` : ''}
        </button>
        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/50">
          {drawings.length > 0 ? `${drawings.length} drawing${drawings.length === 1 ? '' : 's'}` : 'Esc cancels · Del removes'}
        </span>
      </div>

      {corruptCache && (
        <div className="mx-2 mt-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
          The saved chart layout could not be read; showing the default. The stored copy was left untouched.
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 gap-1 bg-black p-1">
        {leftOpen && (
          <div className="hidden w-[200px] shrink-0 2xl:block">
            <SymbolRail
              items={railItems}
              activeSymbol={layout.symbol}
              onPick={(symbol) => pickSymbol(symbol, layout.market)}
              onAdd={watchlist.add}
              onRemove={watchlist.remove}
              onToggleFavorite={watchlist.toggleFavorite}
              onClose={() => setLeftOpen(false)}
            />
          </div>
        )}

        <ChartsDrawRail tool={tool} onTool={setTool} drawingCount={drawings.length} magnet={magnet} onToggleMagnet={() => setMagnet((v) => !v)} marquee={marquee} onToggleMarquee={() => setMarquee((v) => !v)} style={drawStyle} onStyleChange={(patch) => { setDrawStyle((prev) => ({ ...prev, ...patch })); engineRef.current?.setDrawingStyle(patch); }} onUndo={() => engineRef.current?.undoDrawings()} onRedo={() => engineRef.current?.redoDrawings()} onDelete={() => engineRef.current?.deleteSelected()} onDuplicate={() => engineRef.current?.duplicateSelected()} onToggleLock={() => engineRef.current?.toggleSelectedLock()} onToggleVisibility={() => engineRef.current?.toggleSelectedVisibility()} />

        <main className="chart-glass min-w-0 flex-1 overflow-hidden rounded-xl border border-white/[0.06] bg-black shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]">
          {layout.panes === 1 ? (
            <CanvasChart
              symbol={layout.symbol}
              timeframe={layout.timeframe}
              market={layout.market}
              currency={quote.found ? quote.currency : layout.market === 'CRYPTO' ? 'USDT' : '$'}
              chartType={layout.chartType}
              indicators={layout.indicators}
              bars={chartBars}
              livePrice={quote.found ? quote.price : null}
              loading={barsEntry.loading}
              error={barsEntry.error}
              onViewport={handleViewport}
              onReady={onCanvasReady}
              tool={tool} magnet={magnet} marquee={marquee}
              showProfile={layout.studies.profile}
              footprint={activeFootprint}
              showFootprint={layout.studies.footprint && Boolean(activeFootprint?.columns.length)}
              footprintOptions={footprintOptions}
              drawings={drawings}
              onDrawingsChange={onDrawingsChange}
              tools={toolOutputs}
              surfacePanes={surfacePanes}
              surfaces={chartSurfaces}
              className="h-full w-full"
            />
          ) : (
            <div
              className={cn(
                'grid h-full min-h-0 gap-1 bg-black p-1',
                layout.panes === 4 ? 'grid-cols-2 grid-rows-2' : 'grid-rows-2',
              )}
            >
              {Array.from({ length: layout.panes }, (_, i) => {
                const timeframe = i === 0 ? layout.timeframe : extraTfs[i - 1] ?? '5m';
                const primary = i === 0;
                return (
                  <ChartPane
                    key={`pane-${i}`}
                    symbol={layout.symbol}
                    market={layout.market}
                    currency={quote.found ? quote.currency : layout.market === 'CRYPTO' ? 'USDT' : '$'}
                    timeframe={timeframe}
                    chartType={layout.chartType}
                    indicators={layout.indicators}
                    primary={primary}
                    livePrice={primary && quote.found ? quote.price : null}
                    tool={primary ? tool : 'cursor'} magnet={primary && magnet} marquee={primary && marquee}
                    drawings={primary ? drawings : []}
                    onDrawingsChange={primary ? onDrawingsChange : undefined}
                    showProfile={layout.studies.profile}
                    footprint={primary ? activeFootprint : null}
                    showFootprint={primary && layout.studies.footprint && Boolean(activeFootprint?.columns.length)}
                    tools={primary ? toolOutputs : undefined}
                    surfacePanes={primary ? surfacePanes : undefined}
                    surfaces={primary ? chartSurfaces : undefined}
                    footprintOptions={footprintOptions}
                    onReady={primary ? onCanvasReady : undefined}
                    onViewport={primary ? handleViewport : undefined}
                    onTimeframe={(next) => {
                      if (primary) patch({ timeframe: next });
                      else setExtraTfs((prev) => prev.map((tf, index) => (index === i - 1 ? next : tf)));
                    }}
                  />
                );
              })}
            </div>
          )}
        </main>

        {rightOpen && (
          <div className="relative hidden shrink-0 md:flex" style={{ width: rightWidth }}>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize right panel"
              onMouseDown={startResizeRight}
              className="absolute -left-1 bottom-0 top-0 z-20 w-2 cursor-col-resize rounded hover:bg-white/15"
            />
            <div className="h-full w-full min-w-0">{sidePanel}</div>
          </div>
        )}

        {/* Narrow windows get the rails as overlays so the plot is never squeezed
            below a readable width. The inline copies above hide at the same
            breakpoints (`2xl` / `md`). */}
        {leftOpen && (
          <div className="absolute bottom-2 left-2 top-2 z-30 w-[210px] 2xl:hidden">
            <SymbolRail
              items={railItems}
              activeSymbol={layout.symbol}
              onPick={(symbol) => pickSymbol(symbol, layout.market)}
              onAdd={watchlist.add}
              onRemove={watchlist.remove}
              onToggleFavorite={watchlist.toggleFavorite}
              onClose={() => setLeftOpen(false)}
            />
          </div>
        )}
        {rightOpen && (
          <div className="absolute bottom-2 right-2 top-2 z-30 w-[240px] md:hidden">{sidePanel}</div>
        )}
      </div>

      <ChartsStatusBar
        source={barsEntry.source ?? barsEntry.data?.source ?? null}
        timeframe={layout.timeframe}
        barCount={bars.length}
        lastBarTime={lastBarTime}
        loading={barsEntry.loading}
        error={barsEntry.error}
        updatedAt={barsEntry.updatedAt}
        footprintColumns={activeFootprint?.columns.length ?? 0}
      />

      <ChartModelInspector
        tool={inspectedTool?.tool ?? null}
        bundle={inspectedTool?.instanceId ? pythonModels.bundles.get(inspectedTool.instanceId) : null}
        error={inspectedTool?.instanceId ? pythonModels.errors.get(inspectedTool.instanceId) : null}
        onSaved={(updated) => {
          setInspectedTool((prev) => (prev ? { ...prev, tool: updated } : null));
          void refreshTools();
          pythonModels.recompute(inspectedTool?.instanceId);
        }}
        onClose={() => setInspectedTool(null)}
      />
    </div>
  );
}
