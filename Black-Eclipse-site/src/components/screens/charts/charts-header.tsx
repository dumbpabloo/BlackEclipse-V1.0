'use client';

// ── Charts page header ────────────────────────────────────────────────────────
// Identity, instrument search, timeframes, chart type, indicators and templates
// for the Terminal › Charts page. Presentational: every control calls back into
// the page, which owns the layout document. Menus use the portal-based
// `ToolbarMenu` so their frost samples the page (not the toolbar).

import React from 'react';
import { ChevronRight, RotateCcw, SlidersHorizontal } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { SymbolSelector } from '@/components/chart/symbol-selector';
import { ToolbarMenu } from '@/components/chart/toolbar-menu';
import { getAllIndicators } from '@/lib/chart/indicators/registry';
import type { ChartType, Timeframe } from '@/lib/chart/types';
import { CHARTS_TEMPLATES, type ChartsLayout } from '@/lib/charts/layout';

/** Only the styles the Eclipse provider actually renders (see priceSeries). */
const RENDERED_TYPES: Array<{ id: ChartType; label: string }> = [
  { id: 'candlestick', label: 'Candles' },
  { id: 'ohlc', label: 'OHLC' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
];

const HEADER_TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1H', '4H', '1D', '1W'];

export interface ChartsHeaderProps {
  layout: ChartsLayout;
  price: number | null;
  changePercent: number;
  currency: string;
  leftOpen: boolean;
  rightOpen: boolean;
  onPickSymbol: (symbol: string, market: string) => void;
  onTimeframe: (timeframe: Timeframe) => void;
  onChartType: (chartType: ChartType) => void;
  onToggleIndicator: (id: string) => void;
  onTemplate: (id: string) => void;
  onReset: () => void;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onLive: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  isLive: boolean;
}

function fmtPrice(price: number | null): string {
  if (price == null || !Number.isFinite(price)) return '—';
  if (Math.abs(price) >= 1000) return price.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return price.toFixed(price < 1 ? 6 : 2);
}

const optionCls =
  'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] text-muted-foreground hover:bg-accent/70 hover:text-foreground transition-colors cursor-pointer';

export function ChartsHeader({
  layout, price, changePercent, currency, leftOpen, rightOpen,
  onPickSymbol, onTimeframe, onChartType, onToggleIndicator, onTemplate,
  onReset, onToggleLeft, onToggleRight, onLive, onZoomIn, onZoomOut, isLive,
}: ChartsHeaderProps) {
  const active = new Set(layout.indicators.map((i) => i.id));
  const indicators = getAllIndicators();
  const up = changePercent >= 0;
  const typeLabel = RENDERED_TYPES.find((t) => t.id === layout.chartType)?.label ?? 'Candles';

  return (
    <header className="flex flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-[#1c1f26] bg-[#0c0e12] px-2 py-1">
      <button
        type="button"
        onClick={onToggleLeft}
        title={leftOpen ? 'Hide symbol rail' : 'Show symbol rail'}
        aria-pressed={leftOpen}
        className={cn(
          'hidden h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors md:flex',
          leftOpen ? 'bg-accent/60 text-foreground' : 'hover:bg-accent/50 hover:text-foreground',
        )}
      >
        <SlidersHorizontal size={14} />
      </button>

      <div className="flex min-w-0 items-center gap-2">
        <SymbolSelector
          compact
          value={layout.symbol}
          onPick={onPickSymbol}
          onSubmit={(symbol) => onPickSymbol(symbol, layout.market)}
          className="w-[180px]"
        />
        <span className="rounded bg-accent/50 px-1 py-0.5 text-[8px] font-bold uppercase tracking-wide text-muted-foreground">
          {layout.market}
        </span>
        <div className="hidden min-w-0 xl:block">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[13px] font-semibold tabular-nums">{fmtPrice(price)}</span>
            <span className={cn('font-mono text-[10px] tabular-nums', up ? 'text-emerald-400' : 'text-rose-400')}>
              {up ? '+' : ''}{changePercent.toFixed(2)}%
            </span>
            <span className="text-[9px] text-muted-foreground/70">{currency}</span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-0.5 rounded-sm bg-[#14171c] p-0.5" role="group" aria-label="Timeframe">
        {HEADER_TIMEFRAMES.map((tf) => (
          <button
            key={tf}
            type="button"
            onClick={() => onTimeframe(tf)}
            aria-pressed={layout.timeframe === tf}
            className={cn(
              'rounded-md px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors',
              layout.timeframe === tf
                ? 'bg-foreground/15 text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {tf}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-0.5 rounded-sm bg-[#101318] p-0.5" role="group" aria-label="Crypto quick picks">
        <span className="px-1 text-[8px] font-bold uppercase tracking-wide text-muted-foreground/60">Crypto</span>
        {['BTCUSDT', 'ETHUSDT', 'SOLUSDT'].map((pair) => (
          <button
            key={pair}
            type="button"
            onClick={() => onPickSymbol(pair, 'CRYPTO')}
            aria-pressed={layout.symbol === pair}
            title={`${pair} candles from Binance (real volume)`}
            className={cn(
              'rounded-md px-1.5 py-1 font-mono text-[10px] font-semibold transition-colors',
              layout.symbol === pair
                ? 'bg-foreground/15 text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {pair.replace('USDT', '')}
          </button>
        ))}
      </div>

      <ToolbarMenu label={typeLabel} width={150} title="Chart type">
        {(close) => (
          <div className="space-y-0.5">
            {RENDERED_TYPES.map((type) => (
              <button
                key={type.id}
                type="button"
                className={cn(optionCls, layout.chartType === type.id && 'bg-accent/70 text-foreground')}
                onClick={() => { onChartType(type.id); close(); }}
              >
                <span>{type.label}</span>
                {layout.chartType === type.id && <ChevronRight size={12} />}
              </button>
            ))}
          </div>
        )}
      </ToolbarMenu>

      <ToolbarMenu label={`Indicators${active.size ? ` (${active.size})` : ''}`} width={260} title="Indicators">
        {(close) => (
          <div className="max-h-[320px] space-y-0.5 overflow-y-auto">
            {indicators.map((def) => (
              <button
                key={def.id}
                type="button"
                className={optionCls}
                onClick={() => onToggleIndicator(def.id)}
                title={def.description}
              >
                <span className="min-w-0">
                  <span className="block truncate text-foreground">{def.name}</span>
                  <span className="block truncate text-[9px] text-muted-foreground/70">
                    {def.category === 'black-eclipse' ? 'Structure' : def.category}
                  </span>
                </span>
                <span
                  aria-hidden
                  className={cn(
                    'h-3 w-3 shrink-0 rounded border',
                    active.has(def.id) ? 'border-emerald-400 bg-emerald-400/80' : 'border-white/20',
                  )}
                />
              </button>
            ))}
            <button type="button" className={cn(optionCls, 'text-[10px]')} onClick={close}>
              Close
            </button>
          </div>
        )}
      </ToolbarMenu>

      <ToolbarMenu label="Templates" width={240} title="Chart templates">
        {(close) => (
          <div className="space-y-0.5">
            {CHARTS_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                className={optionCls}
                onClick={() => { onTemplate(template.id); close(); }}
              >
                <span className="min-w-0">
                  <span className="block text-foreground">{template.label}</span>
                  <span className="block truncate text-[9px] text-muted-foreground/70">{template.description}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </ToolbarMenu>

      <div className="ml-auto flex items-center gap-1">
        <div className="flex items-center rounded-lg bg-accent/30 p-0.5" role="group" aria-label="Zoom">
          <button
            type="button"
            onClick={onZoomOut}
            title="Zoom out (-)"
            className="rounded-md px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
          >
            −
          </button>
          <button
            type="button"
            onClick={onZoomIn}
            title="Zoom in (+)"
            className="rounded-md px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
          >
            +
          </button>
        </div>
        <button
          type="button"
          onClick={onLive}
          disabled={isLive}
          title={isLive ? 'Viewing the live edge' : 'Jump to the live edge (L)'}
          className={cn(
            'flex h-7 items-center rounded-lg px-2 text-[10px] font-semibold transition-colors',
            isLive
              ? 'cursor-default bg-emerald-500/10 text-emerald-400'
              : 'bg-accent/50 text-muted-foreground hover:text-foreground',
          )}
        >
          {isLive ? 'Live' : 'Go live'}
        </button>
        <button
          type="button"
          onClick={onReset}
          title="Reset this chart (0)"
          className="flex h-7 items-center gap-1 rounded-lg px-2 text-[10px] font-semibold text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          <RotateCcw size={12} />
          Reset
        </button>
        <button
          type="button"
          onClick={onToggleRight}
          title={rightOpen ? 'Hide studies rail' : 'Show studies rail'}
          aria-pressed={rightOpen}
          className={cn(
            'hidden h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors md:flex',
            rightOpen ? 'bg-accent/60 text-foreground' : 'hover:bg-accent/50 hover:text-foreground',
          )}
        >
          <SlidersHorizontal size={14} />
        </button>
      </div>
    </header>
  );
}

/** Timeframes the header offers, exported for tests/other surfaces. */
export { HEADER_TIMEFRAMES, RENDERED_TYPES };
