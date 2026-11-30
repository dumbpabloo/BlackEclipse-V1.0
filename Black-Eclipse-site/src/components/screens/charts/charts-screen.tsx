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

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { CanvasChart } from '@/components/chart/canvas-chart';
import { useChartBars, useLiveQuote, useQuoteBatch } from '@/lib/chart/subscription-manager';
import type { ChartDrawing, ChartType, ChartViewport, DrawingToolMode, Timeframe } from '@/lib/chart/types';
import type { ChartCanvasEngine } from '@/lib/chart/canvas/engine';
import type { FootprintFeed } from '@/lib/chart/canvas/footprint';
import { loadSavedDrawings, saveDrawings } from '@/lib/chart/drawings/storage';
import { getIndicator } from '@/lib/chart/indicators/registry';
import {
  applyChartsTemplate,
  defaultChartsLayout,
  type ChartsLayout,
  type ChartsStudies,
} from '@/lib/charts/layout';
import {
  fetchServerLayout,
  readCachedLayout,
  saveServerLayout,
  writeCachedLayout,
} from '@/lib/charts/layout-store';
import { useWatchlist } from '@/lib/dashboard/watchlist-store';
import type { StoredTrade } from '@/lib/orderflow/footprints';
import { binanceSymbol } from '@/lib/chart/providers/binance-klines';
import { ChartsHeader } from './charts-header';
import './charts-terminal.css';
import { ChartsStatusBar, StudiesRail, SymbolRail, type OrderflowCapability } from './charts-rails';
import { OrderflowPanel, type DepthFeed, type OrderflowTab } from './charts-orderflow';
import { DomPanel, TapePanel } from './charts-dom';

const KEY_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1H', '4H', '1D', '1W'];
const EMPTY_BARS: never[] = [];
const DRAW_TOOLS: Array<{ id: DrawingToolMode; label: string }> = [
  { id: 'cursor', label: 'Cursor' },
  { id: 'trendline', label: 'Trend' },
  { id: 'horizontal', label: 'Level' },
  { id: 'vertical', label: 'Time' },
  { id: 'rectangle', label: 'Box' },
  { id: 'fibonacci', label: 'Fib' },
  { id: 'measure', label: 'Measure' },
];

/** Which persisted study a dock tab maps to. */
const TAB_STUDY: Record<OrderflowTab, keyof ChartsStudies> = {
  tape: 'tape',
  ladder: 'dom',
  tpo: 'tpo',
  big: 'bigTrades',
  depth: 'heatmap',
};

/** The API's footprint timeframes and the window requested for each chart TF. */
const FOOTPRINT_TF: Record<Timeframe, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m',
  '1H': '1h', '2H': '1h', '4H': '4h', '1D': '1d', '1W': '1d', '1M': '1d',
};
const FOOTPRINT_WINDOW_MS: Record<Timeframe, number> = {
  '1m': 6 * 3_600_000,
  '3m': 12 * 3_600_000,
  '5m': 24 * 3_600_000,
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
  const [rightMode, setRightMode] = useState<'orderflow' | 'studies'>('orderflow');
  const [orderflowTab, setOrderflowTab] = useState<OrderflowTab>('tape');
  const [prints, setPrints] = useState<StoredTrade[]>([]);
  const [depth, setDepth] = useState<DepthFeed | null>(null);
  const [printsLoading, setPrintsLoading] = useState(false);
  const [printsReason, setPrintsReason] = useState<string | null>(null);
  const [livePrints, setLivePrints] = useState<StoredTrade[]>([]);
  const [liveDepth, setLiveDepth] = useState<DepthFeed | null>(null);
  const [capability, setCapability] = useState<OrderflowCapability | null>(null);
  const [footprint, setFootprint] = useState<FootprintFeed | null>(null);
  const [corruptCache, setCorruptCache] = useState(initialCache.corrupt);
  const [isLive, setIsLive] = useState(true);
  const [tool, setTool] = useState<DrawingToolMode>('cursor');
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() => loadSavedDrawings(initialCache.layout?.symbol ?? 'AAPL'));
  const engineRef = useRef<ChartCanvasEngine | null>(null);
  const liveRef = useRef(true);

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
  const barsEntry = useChartBars(layout.symbol, layout.market, layout.timeframe);
  const bars = barsEntry.data?.bars ?? EMPTY_BARS;
  const lastBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const lastBarTime = lastBar ? (lastBar.time ?? Date.parse(lastBar.date)) || null : null;

  // A local layout always wins on boot (instant paint); the server copy is only
  // used when this device has never saved one.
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

  // Live public book and tape for Binance pairs. This is what makes the DOM and
  // time & sales work immediately on a crypto chart, without the opt-in
  // collector; other markets fall back to the stored prints above.
  useEffect(() => {
    if (layout.market !== 'CRYPTO') {
      setLivePrints([]);
      setLiveDepth(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      fetch(`/api/orderflow/live?symbol=${encodeURIComponent(layout.symbol)}&limit=200`)
        .then(async (res) => (res.ok ? (await res.json()) : null))
        .then((body: { available?: boolean; trades?: StoredTrade[]; depth?: DepthFeed | null; reason?: string } | null) => {
          if (cancelled || !body) return;
          if (body.available && Array.isArray(body.trades)) {
            setLivePrints(body.trades);
            setLiveDepth(body.depth ?? null);
            setPrintsReason(null);
          } else {
            setLivePrints([]);
            setLiveDepth(null);
            setPrintsReason(body.reason ?? null);
          }
        })
        .catch(() => { /* leave the last good snapshot on screen */ });
    };
    load();
    const timer = setInterval(load, 4_000);
    return () => { cancelled = true; clearInterval(timer); };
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
    setLayout((prev) => ({ ...prev, studies: { ...prev.studies, [key]: !prev.studies[key] } }));
  }, [layout.studies]);

  const openOrderflow = useCallback((tab: OrderflowTab) => {
    setOrderflowTab(tab);
    setRightMode('orderflow');
    setRightOpen(true);
    setLayout((prev) => ({ ...prev, studies: { ...prev.studies, [TAB_STUDY[tab]]: true } }));
  }, []);

  const applyTemplate = useCallback((id: string) => {
    setLayout((prev) => applyChartsTemplate(prev, id) ?? prev);
  }, []);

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
    if (viewport.live !== liveRef.current) {
      liveRef.current = viewport.live;
      setIsLive(viewport.live);
    }
  }, []);

  const goLive = useCallback(() => engineRef.current?.goToLive(), []);
  const zoomIn = useCallback(() => engineRef.current?.zoomViewport(12), []);
  const zoomOut = useCallback(() => engineRef.current?.zoomViewport(-12), []);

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
        engineRef.current?.zoomViewport(12);
      } else if (event.key === '-') {
        event.preventDefault();
        engineRef.current?.zoomViewport(-12);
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
  const feedDepth = liveDepth ?? depth;
  const feedCapability = feedPrints.length
    ? { trades: true, depth: Boolean(feedDepth?.available || capability?.depth) }
    : capability;
  const lastClose = lastBar?.close ?? null;
  const prevClose = bars.length > 1 ? bars[bars.length - 2].close : null;
  const fallbackChange = lastClose != null && prevClose ? ((lastClose - prevClose) / prevClose) * 100 : 0;

  // One right-hand panel, two modes: the orderflow dock (the flowsurface pane)
  // and the indicator/study settings. Both share the same column.
  const sidePanel = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 gap-px border-b border-[#1c1f26] bg-[#0c0e12]">
        {([
          ['orderflow', 'Orderflow'],
          ['studies', 'Studies'],
        ] as Array<['orderflow' | 'studies', string]>).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => setRightMode(mode)}
            aria-pressed={rightMode === mode}
            className={cn(
              'flex-1 px-2 py-1 text-[8px] font-semibold uppercase tracking-[0.1em] transition-colors',
              rightMode === mode
                ? 'bg-[#1a1d23] text-[#e6e8ec]'
                : 'text-[#6b7280] hover:bg-[#14171c] hover:text-[#d1d4dc]',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {rightMode === 'orderflow' ? (
          orderflowTab === 'tape' ? (
            <div className="flex h-full min-h-0 flex-col border border-[#1c1f26] bg-[#0a0b0d]">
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
            capability={feedCapability}
            onToggleIndicator={toggleIndicator}
            onToggleStudy={toggleStudy}
            onClose={() => setRightOpen(false)}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#070809] text-[#d1d4dc]" data-charts-page>
      <div className="flex h-6 shrink-0 items-center gap-3 border-b border-[#1c1f26] bg-[#0c0e12] px-2 text-[8px] uppercase tracking-[0.08em] text-[#6b7280]">
        <span className="font-mono text-[10px] font-bold tracking-normal text-[#e6e8ec]">ECLIPSE</span>
        <span>terminal</span>
        <span className="text-[#343941]">/</span>
        <span className="text-[#b8bcc4]">charts</span>
        <span className="flex-1" />
        <span className="hidden lg:inline">a–z symbol</span>
        <span className="hidden lg:inline">← → timeframe</span>
        <span className="hidden lg:inline">/ commands</span>
        <span className="hidden lg:inline">? help</span>
        <span className="text-[#2ebd85]">server</span>
        <span className="font-mono text-[9px] tracking-normal text-[#9aa0aa]">
          {new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
        </span>
      </div>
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
        onReset={resetChart}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleRight={() => setRightOpen((v) => !v)}
        onLive={goLive}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        isLive={isLive}
      />

      <div className="flex items-center gap-1 overflow-x-auto border-b border-[#1c1f26] bg-[#0c0e12] px-2 py-1">
        <span className="mr-1 shrink-0 text-[9px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/60">
          Draw
        </span>
        {DRAW_TOOLS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTool(item.id)}
            aria-pressed={tool === item.id}
            className={cn(
              'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
              tool === item.id
                ? 'bg-foreground/15 text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
            )}
          >
            {item.label}
          </button>
        ))}
        <span className="mx-1 h-3 w-px shrink-0 bg-border/50" aria-hidden />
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
        <button
          type="button"
          onClick={() => toggleStudy('footprint')}
          aria-pressed={layout.studies.footprint}
          disabled={!capability?.trades}
          title={
            capability?.trades
              ? 'Footprint from stored trade prints (per-candle bid/ask clusters)'
              : 'Needs stored prints for this symbol — enable the orderflow collector'
          }
          className={cn(
            'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
            !capability?.trades
              ? 'cursor-not-allowed text-muted-foreground/35'
              : layout.studies.footprint
                ? 'bg-foreground/15 text-foreground'
                : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
          )}
        >
          Footprint
        </button>
        {feedCapability?.trades && (
          <>
            <span className="mx-1 h-3 w-px shrink-0 bg-border/50" aria-hidden />
            {([
              ['tape', 'Tape'],
              ['ladder', 'Ladder'],
              ['tpo', 'TPO'],
              ['big', 'Big'],
            ] as Array<[OrderflowTab, string]>).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => openOrderflow(tab)}
                aria-pressed={rightOpen && rightMode === 'orderflow' && orderflowTab === tab && layout.studies[TAB_STUDY[tab]]}
                title={`Open the ${label} orderflow panel`}
                className={cn(
                  'shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  rightOpen && rightMode === 'orderflow' && orderflowTab === tab && layout.studies[TAB_STUDY[tab]]
                    ? 'bg-foreground/15 text-foreground'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </>
        )}
        <span className="ml-auto shrink-0 text-[9px] text-muted-foreground/50">
          {drawings.length > 0 ? `${drawings.length} drawing${drawings.length === 1 ? '' : 's'}` : 'Esc cancels · Del removes'}
        </span>
      </div>

      {corruptCache && (
        <div className="mx-2 mt-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
          The saved chart layout could not be read; showing the default. The stored copy was left untouched.
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 gap-px p-px">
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

        <main className="min-w-0 flex-1 overflow-hidden border border-[#1c1f26] bg-[#0a0b0d]">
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
            tool={tool}
            showProfile={layout.studies.profile}
            footprint={footprint}
            showFootprint={layout.studies.footprint && Boolean(footprint?.columns.length)}
            drawings={drawings}
            onDrawingsChange={onDrawingsChange}
            className="h-full w-full"
          />
        </main>

        {rightOpen && <div className="hidden w-[268px] shrink-0 md:block">{sidePanel}</div>}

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
        footprintColumns={footprint?.columns.length ?? 0}
      />
    </div>
  );
}
