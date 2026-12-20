'use client';

// ── CanvasChart — the native chart surface ───────────────────────────────────
// A thin React host around ChartCanvasEngine: one <canvas>, DPR-aware sizing,
// pane splitters and prop→engine effects. The engine owns rendering and input;
// this component never re-renders on crosshair/zoom.

import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type {
  ChartDrawing,
  ChartIndicatorConfig,
  ChartPaneLayout,
  ChartType,
  DrawingToolMode,
  PriceBar,
} from '@/lib/chart/types';
import { ChartCanvasEngine } from '@/lib/chart/canvas/engine';
import type { FootprintFeed } from '@/lib/chart/canvas/footprint';
import type { FootprintRenderOptions } from '@/lib/chart/canvas/renderer';
import { subscribeChartPalette } from '@/lib/chart-palette-store';
import { PaneSplitters } from '@/components/chart/pane-splitters';
import type { ToolRenderOutput } from '@/lib/chart/tools/types';
import type { ChartSurfaces } from '@/lib/chart/canvas/surfaces';

export interface CanvasChartProps {
  symbol: string;
  timeframe: string;
  /** Market + currency labels (crypto quotes in USDT, equities in $). */
  market?: string;
  currency?: string;
  chartType: ChartType;
  indicators: ChartIndicatorConfig[];
  bars: PriceBar[];
  livePrice?: number | null;
  compact?: boolean;
  className?: string;
  loading?: boolean;
  error?: string | null;
  /** Called on every bar-unit viewport change (throttled by value). */
  onViewport?: (viewport: { spacing: number; offset: number; live: boolean; visibleBars: number }) => void;
  /** Called with the hovered bar (null when the pointer leaves). */
  onCrosshair?: (bar: PriceBar | null, index: number | null) => void;
  /** Exposes the engine for external controls (zoom, live, reset). */
  onReady?: (engine: ChartCanvasEngine | null) => void;
  /** Active drawing tool (cursor = pan/select). */
  tool?: DrawingToolMode;
  /** Snap drawing anchors to the nearest bar OHLC. */
  magnet?: boolean;
  /** Marquee selection mode (drag a box to select drawings). */
  marquee?: boolean;
  /** Show the candle-derived visible-range volume profile. */
  showProfile?: boolean;
  /** Stored-print footprint for the symbol/window, and whether to draw it. */
  footprint?: FootprintFeed | null;
  showFootprint?: boolean;
  /** Footprint display mode, shading and imbalance rule. */
  footprintOptions?: FootprintRenderOptions;
  /** Saved drawing objects for this symbol. */
  drawings?: ChartDrawing[];
  /** Fires when a drawing is created, moved or deleted. */
  onDrawingsChange?: (drawings: ChartDrawing[]) => void;
  /** Chart Tool render outputs (overlays on the price pane, panes below). */
  tools?: ToolRenderOutput[];
  /** Built-in orderflow surface panes from the layout pane tree. */
  surfacePanes?: Array<{ id: string; surface: string; height?: number; collapsed?: boolean; row?: string; width?: number }>;
  /** Data for built-in orderflow surfaces (profile, TPO, depth heatmap, bubbles, liquidations). */
  surfaces?: ChartSurfaces;
}

export function CanvasChart({
  symbol,
  timeframe,
  market = '',
  currency = '$',
  chartType,
  indicators,
  bars,
  livePrice = null,
  compact = false,
  className,
  loading = false,
  error = null,
  onViewport,
  onCrosshair,
  onReady,
  tool = 'cursor',
  magnet = false,
  marquee = false,
  showProfile = true,
  footprint = null,
  showFootprint = false,
  footprintOptions,
  drawings = [],
  onDrawingsChange,
  tools = [],
  surfacePanes = [],
  surfaces = {},
}: CanvasChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ChartCanvasEngine | null>(null);
  const [panes, setPanes] = useState<ChartPaneLayout[]>([]);
  const [tops, setTops] = useState<number[] | null>(null);
  const callbacks = useRef({ onViewport, onCrosshair, onDrawingsChange });
  callbacks.current = { onViewport, onCrosshair, onDrawingsChange };

  // Create once; the engine is imperative so re-renders never touch the canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const engine = new ChartCanvasEngine({
      compact,
      onViewport: (viewport) => callbacks.current.onViewport?.(viewport),
      onCrosshair: (bar, index) => callbacks.current.onCrosshair?.(bar, index),
      onDrawingsChange: (next) => callbacks.current.onDrawingsChange?.(next),
      onPanes: (next) => {
        setPanes((prev) =>
          prev.length === next.length && prev.every((pane, i) => pane.id === next[i].id && pane.height === next[i].height)
            ? prev
            : next
        );
        setTops(engineRef.current?.getPaneBoundaries() ?? null);
      },
    });
    engineRef.current = engine;
    engine.attach(canvas);
    onReady?.(engine);

    const measure = () => {
      const rect = container.getBoundingClientRect();
      engine.resize(rect.width, rect.height, window.devicePixelRatio || 1);
      setTops(engine.getPaneBoundaries());
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    const unsubscribePalette = subscribeChartPalette(() => engine.refresh());
    const themeObserver = new MutationObserver(() => engine.refresh());
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      observer.disconnect();
      unsubscribePalette();
      themeObserver.disconnect();
      onReady?.(null);
      engine.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Props → engine. Each effect is cheap and never redraws React on ticks.
  const identityRef = useRef(`${symbol}|${timeframe}`);
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const identity = `${symbol}|${timeframe}`;
    const changed = identityRef.current !== identity;
    identityRef.current = identity;
    engine.setIdentity(symbol, timeframe);
    engine.setData({ symbol, market, currency, bars, source: '' });
    if (changed) engine.resetZoom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars, symbol, timeframe, market, currency]);

  useEffect(() => {
    engineRef.current?.setChartType(chartType);
  }, [chartType]);

  useEffect(() => {
    engineRef.current?.setIndicators(indicators);
  }, [indicators]);

  useEffect(() => {
    engineRef.current?.setLivePrice(livePrice);
  }, [livePrice]);

  useEffect(() => {
    engineRef.current?.setCompact(compact);
  }, [compact]);

  useEffect(() => {
    engineRef.current?.setTool(tool);
  }, [tool]);

  useEffect(() => {
    engineRef.current?.setMagnet(magnet);
  }, [magnet]);

  useEffect(() => {
    engineRef.current?.setMarquee(marquee);
  }, [marquee]);

  useEffect(() => {
    engineRef.current?.setShowProfile(showProfile);
  }, [showProfile]);

  useEffect(() => {
    engineRef.current?.setFootprint(footprint);
  }, [footprint]);

  useEffect(() => {
    engineRef.current?.setShowFootprint(showFootprint);
  }, [showFootprint]);

  useEffect(() => {
    if (footprintOptions) engineRef.current?.setFootprintOptions(footprintOptions);
  }, [footprintOptions]);

  useEffect(() => {
    engineRef.current?.setTools(tools);
  }, [tools]);

  useEffect(() => {
    engineRef.current?.setSurfacePanes(surfacePanes);
  }, [surfacePanes]);

  useEffect(() => {
    engineRef.current?.setSurfaces(surfaces);
  }, [surfaces]);

  useEffect(() => {
    engineRef.current?.setDrawings(drawings);
    // Only reload when the symbol's document changes, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings]);

  return (
    <div ref={containerRef} className={cn('relative h-full w-full min-h-0 select-none', className)}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        style={{ cursor: 'crosshair', touchAction: 'none' }}
        role="img"
        aria-label={`${symbol} ${timeframe} chart`}
      />
      <PaneSplitters
        panes={panes}
        compact={compact}
        tops={tops}
        onResize={(id, height) => engineRef.current?.setPaneHeight(id, height)}
      />
      {loading && bars.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="animate-pulse font-mono text-[11px] text-muted-foreground/70">
            Loading {symbol}…
          </span>
        </div>
      )}
      {!loading && bars.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-center">
          <span className="text-[12px] font-semibold text-foreground">No price data</span>
          <span className="max-w-[280px] text-[10px] text-muted-foreground">
            {error ?? `${symbol} has no series for ${timeframe}.`}
          </span>
        </div>
      )}
    </div>
  );
}
