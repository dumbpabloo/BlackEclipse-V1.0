'use client';

// A single chart cell in the multi-timeframe workspace. Each pane subscribes to
// its own bars, so 2 or 4 timeframes refresh independently; the primary pane
// carries the drawings/orderflow layer and the shared engine controls.

import React from 'react';
import { cn } from '@/lib/utils';
import { CanvasChart } from '@/components/chart/canvas-chart';
import { useChartBars } from '@/lib/chart/subscription-manager';
import {
  TIMEFRAMES,
  type ChartDrawing,
  type ChartIndicatorConfig,
  type ChartType,
  type DrawingToolMode,
  type Timeframe,
} from '@/lib/chart/types';
import type { ChartCanvasEngine } from '@/lib/chart/canvas/engine';
import type { FootprintFeed } from '@/lib/chart/canvas/footprint';
import type { ChartSurfaces } from '@/lib/chart/canvas/surfaces';
import type { ToolRenderOutput } from '@/lib/chart/tools/types';
import type { CanvasChartProps } from '@/components/chart/canvas-chart';
import type { FootprintRenderOptions } from '@/lib/chart/canvas/renderer';
export interface ChartPaneProps {
  symbol: string;
  market: string;
  currency: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators?: ChartIndicatorConfig[];
  primary?: boolean;
  livePrice?: number | null;
  tool?: DrawingToolMode;
  magnet?: boolean;
  marquee?: boolean;
  drawings?: ChartDrawing[];
  onDrawingsChange?: (drawings: ChartDrawing[]) => void;
  showProfile?: boolean;
  footprint?: FootprintFeed | null;
  showFootprint?: boolean;
  tools?: ToolRenderOutput[];
  surfacePanes?: CanvasChartProps['surfacePanes'];
  surfaces?: ChartSurfaces;
  footprintOptions?: FootprintRenderOptions;
  onReady?: (engine: ChartCanvasEngine | null) => void;
  onViewport?: (viewport: { spacing: number; offset: number; live: boolean; visibleBars: number }) => void;
  onTimeframe?: (timeframe: Timeframe) => void;
}

function fmtPrice(price: number | null): string {
  if (price == null || !Number.isFinite(price)) return '—';
  if (Math.abs(price) >= 1000) return price.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return price.toFixed(price < 1 ? 5 : 2);
}

export function ChartPane({
  symbol, market, currency, timeframe, chartType, indicators = [], primary = false,
  livePrice = null, tool = 'cursor', magnet = false, marquee = false, drawings = [], onDrawingsChange,
  showProfile = true, footprint = null, showFootprint = false, footprintOptions,
  tools, surfacePanes, surfaces,
  onReady, onViewport, onTimeframe,
}: ChartPaneProps) {
  const entry = useChartBars(symbol, market, timeframe);
  const bars = entry.data?.bars ?? [];
  const last = bars.length ? bars[bars.length - 1] : null;
  const prev = bars.length > 1 ? bars[bars.length - 2] : null;
  const close = last?.close ?? null;
  const change = close != null && prev?.close ? ((close - prev.close) / prev.close) * 100 : 0;

  return (
    <div className={cn('chart-glass flex min-h-0 flex-col overflow-hidden rounded-lg border bg-black', primary ? 'border-white/[0.06] shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]' : 'border-white/[0.04]')}>
      <div className="flex h-6 shrink-0 items-center gap-2 border-b border-[var(--ct-line)] px-2">
        <span className="font-mono text-[10px] font-semibold text-foreground">{symbol}</span>
        <select
          value={timeframe}
          onChange={(event) => onTimeframe?.(event.target.value as Timeframe)}
          title="Pane timeframe"
          className="rounded border border-transparent bg-transparent font-mono text-[10px] text-muted-foreground outline-none hover:border-[var(--ct-line)] focus:border-[var(--ct-line)]"
        >
          {TIMEFRAMES.map((tf) => <option key={tf} value={tf} className="bg-[var(--ct-panel)] text-foreground">{tf}</option>)}
        </select>
        <span className="ml-auto font-mono text-[10px] tabular-nums text-foreground/85">{fmtPrice(close)}</span>
        <span className={cn('font-mono text-[10px] tabular-nums', change >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
          {change >= 0 ? '+' : ''}{change.toFixed(2)}%
        </span>
        <span className="text-[10px] tracking-wide text-muted-foreground/50">{currency}</span>
        {primary && <span className="text-[10px] tracking-wide text-muted-foreground/40">primary</span>}
      </div>
      <div className="min-h-0 flex-1">
        <CanvasChart
          symbol={symbol}
          timeframe={timeframe}
          market={market}
          currency={currency}
          chartType={chartType}
          indicators={indicators}
          bars={bars}
          livePrice={livePrice}
          loading={entry.loading}
          error={entry.error}
          onViewport={onViewport}
          onReady={onReady}
          tool={tool}
          magnet={magnet}
          marquee={marquee}
          showProfile={showProfile}
          footprint={footprint}
          showFootprint={showFootprint}
          tools={tools}
          surfacePanes={surfacePanes}
          surfaces={surfaces}
          footprintOptions={footprintOptions}
          drawings={drawings}
          onDrawingsChange={onDrawingsChange}
          className="h-full w-full"
        />
      </div>
    </div>
  );
}
