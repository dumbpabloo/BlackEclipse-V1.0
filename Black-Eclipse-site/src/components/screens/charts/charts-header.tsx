'use client';

// ── Charts page header ────────────────────────────────────────────────────────
// Identity, instrument search, timeframes, chart type, indicators and templates
// for the Terminal › Charts page. Presentational: every control calls back into
// the page, which owns the layout document. Menus use the portal-based
// `ToolbarMenu` so their frost samples the page (not the toolbar).

import React, { useState } from 'react';
import { ChevronRight, MessageSquareText, RotateCcw, SlidersHorizontal } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { SymbolSelector } from '@/components/chart/symbol-selector';
import { ToolbarMenu } from '@/components/chart/toolbar-menu';
import { getAllIndicators } from '@/lib/chart/indicators/registry';
import type { ChartType, Timeframe } from '@/lib/chart/types';
import { CHARTS_TEMPLATES, type ChartsLayout, type ChartsPaneCount, type ChartsTemplate } from '@/lib/charts/layout';
import { ChartsTimeframeMenu, HEADER_TIMEFRAMES } from './charts-timeframe-menu';

/** Only the styles the Eclipse provider actually renders (see priceSeries). */
const RENDERED_TYPES: Array<{ id: ChartType; label: string }> = [
  { id: 'candlestick', label: 'Candles' },
  { id: 'ohlc', label: 'OHLC' },
  { id: 'orderflow', label: 'Orderflow candles' },
  { id: 'renko', label: 'Renko' },
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
];

export interface ChartsHeaderProps {
  layout: ChartsLayout;
  price: number | null;
  changePercent: number;
  currency: string;
  leftOpen: boolean;
  rightOpen: boolean;
  aiOpen?: boolean;
  onPickSymbol: (symbol: string, market: string) => void;
  onTimeframe: (timeframe: Timeframe) => void;
  onChartType: (chartType: ChartType) => void;
  onToggleIndicator: (id: string) => void;
  onTemplate: (id: string) => void;
  /** Built-in + user-saved templates. Defaults to the built-ins. */
  templates?: ChartsTemplate[];
  onSaveTemplate?: (name: string) => void;
  onDeleteTemplate?: (id: string) => void;
  onExportPng?: () => void;
  onExportCsv?: () => void;
  onReset: () => void;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onToggleAi?: () => void;
  onPanes?: (panes: ChartsPaneCount) => void;
  onLive: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  isLive: boolean;
  /** Bars currently in view, for the zoom readout. */
  visibleBars?: number | null;
}

function fmtPrice(price: number | null): string {
  if (price == null || !Number.isFinite(price)) return '—';
  if (Math.abs(price) >= 1000) return price.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return price.toFixed(price < 1 ? 6 : 2);
}

const optionCls =
  'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] text-muted-foreground hover:bg-accent/70 hover:text-foreground transition-colors cursor-pointer';

const sepCls = 'h-4 w-px shrink-0 bg-white/10';

export function ChartsHeader({
  layout, price, changePercent, currency, leftOpen, rightOpen, aiOpen = false,
  onPickSymbol, onTimeframe, onChartType, onToggleIndicator, onTemplate,
  templates = CHARTS_TEMPLATES, onSaveTemplate, onDeleteTemplate, onExportPng, onExportCsv,
  onReset, onToggleLeft, onToggleRight, onToggleAi, onPanes, onLive, onZoomIn, onZoomOut, isLive, visibleBars = null,
}: ChartsHeaderProps) {
  const [templateName, setTemplateName] = useState('');
  const active = new Set(layout.indicators.map((i) => i.id));
  const indicators = getAllIndicators();
  const up = changePercent >= 0;
  const typeLabel = RENDERED_TYPES.find((t) => t.id === layout.chartType)?.label ?? 'Candles';

  return (
    <header className="flex h-10 shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-[var(--ct-line)] bg-[var(--ct-bar)] px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <button
        type="button"
        onClick={onToggleLeft}
        title={leftOpen ? 'Hide symbol rail' : 'Show symbol rail'}
        aria-pressed={leftOpen}
        className={cn(
          'hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors cursor-pointer md:flex',
          leftOpen ? 'bg-accent/60 text-foreground' : 'hover:bg-accent/50 hover:text-foreground',
        )}
      >
        <SlidersHorizontal size={14} />
      </button>

      <div className="flex h-7 min-w-0 shrink-0 items-center gap-1.5">
        <SymbolSelector
          compact
          value={layout.symbol}
          onPick={onPickSymbol}
          onSubmit={(symbol) => onPickSymbol(symbol, layout.market)}
          marketHint={layout.market}
          className="h-7 w-[148px]"
        />
        <span className="flex h-5 shrink-0 items-center rounded bg-accent/50 px-1.5 text-[10px] font-medium tracking-wide text-muted-foreground">
          {layout.market}
        </span>
        <div className="hidden h-7 shrink-0 items-center gap-1.5 xl:flex">
          <span className="font-mono text-[12px] font-semibold leading-none tabular-nums">{fmtPrice(price)}</span>
          <span className={cn('font-mono text-[10px] leading-none tabular-nums', up ? 'text-emerald-400' : 'text-rose-400')}>
            {up ? '+' : ''}{changePercent.toFixed(2)}%
          </span>
          <span className="text-[10px] leading-none text-muted-foreground/70">{currency}</span>
        </div>
      </div>

      <span className={sepCls} aria-hidden />

      <ChartsTimeframeMenu value={layout.timeframe} onChange={onTimeframe} />

      <span className={sepCls} aria-hidden />

      <ToolbarMenu label={typeLabel} width={160} title="Chart type" triggerClassName="h-7 shrink-0 whitespace-nowrap">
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

      <ToolbarMenu
        label={`Indicators${active.size ? ` (${active.size})` : ''}`}
        width={260}
        title="Indicators"
        triggerClassName="h-7 shrink-0 whitespace-nowrap"
      >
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
                  <span className="block truncate text-[10px] text-muted-foreground/70">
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

      <ToolbarMenu label="Templates" width={240} title="Chart templates" triggerClassName="h-7 shrink-0 whitespace-nowrap">
        {(close) => (
          <div className="space-y-0.5">
            {templates.map((template) => (
              <div key={template.id} className="flex items-center gap-1">
                <button
                  type="button"
                  className={cn(optionCls, 'min-w-0 flex-1')}
                  onClick={() => { onTemplate(template.id); close(); }}
                >
                  <span className="min-w-0">
                    <span className="block text-foreground">
                      {template.label}
                      {layout.templateId === template.id ? ' ·' : ''}
                    </span>
                    <span className="block truncate text-[10px] text-muted-foreground/70">{template.description}</span>
                  </span>
                </button>
                {template.custom && onDeleteTemplate ? (
                  <button
                    type="button"
                    title={`Delete template ${template.label}`}
                    aria-label={`Delete template ${template.label}`}
                    onClick={() => onDeleteTemplate(template.id)}
                    className="rounded px-1 py-0.5 text-[11px] text-muted-foreground/60 hover:bg-accent/70 hover:text-foreground"
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
            {onSaveTemplate ? (
              <div className="mt-1 flex items-center gap-1 border-t border-border/30 pt-1">
                <input
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="Save current as…"
                  aria-label="Template name"
                  className="min-w-0 flex-1 rounded-md border border-border/30 bg-background/60 px-1.5 py-1 text-[10px] outline-none focus:border-border"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && templateName.trim()) {
                      onSaveTemplate(templateName.trim());
                      setTemplateName('');
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={!templateName.trim()}
                  onClick={() => { onSaveTemplate(templateName.trim()); setTemplateName(''); }}
                  className="rounded-md border border-border/30 px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-accent/70 hover:text-foreground disabled:opacity-40"
                >
                  Save
                </button>
              </div>
            ) : null}
          </div>
        )}
      </ToolbarMenu>

      <div className="ml-auto flex h-7 shrink-0 items-center gap-1">
        <div className="flex h-7 items-center rounded-lg bg-white/[0.03] p-0.5" role="group" aria-label="Charts on screen">
          {([1, 2, 4] as ChartsPaneCount[]).map((count) => (
            <button
              key={count}
              type="button"
              onClick={() => onPanes?.(count)}
              aria-pressed={layout.panes === count}
              title={`${count} chart${count === 1 ? '' : 's'} on screen`}
              className={cn(
                'flex h-6 min-w-[20px] items-center justify-center rounded-md px-1 font-mono text-[10px] font-semibold transition-colors cursor-pointer',
                layout.panes === count
                  ? 'bg-white/12 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {count}
            </button>
          ))}
        </div>
        <div className="hidden h-7 items-center rounded-lg bg-white/[0.03] p-0.5 lg:flex" role="group" aria-label="Zoom">
          <button
            type="button"
            onClick={onZoomOut}
            title="Zoom out (-)"
            className="flex h-6 w-5 items-center justify-center rounded-md font-mono text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
          >
            −
          </button>
          <span
            className="min-w-[28px] px-0.5 text-center font-mono text-[10px] leading-none tabular-nums text-muted-foreground/70"
            title="Bars in view"
          >
            {visibleBars ? `${visibleBars}b` : '—'}
          </span>
          <button
            type="button"
            onClick={onZoomIn}
            title="Zoom in (+)"
            className="flex h-6 w-5 items-center justify-center rounded-md font-mono text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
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
            'flex h-7 shrink-0 items-center rounded-lg px-2 text-[10px] font-semibold whitespace-nowrap transition-colors',
            isLive
              ? 'cursor-default bg-emerald-500/10 text-emerald-400'
              : 'cursor-pointer bg-accent/50 text-muted-foreground hover:text-foreground',
          )}
        >
          {isLive ? 'Live' : 'Go live'}
        </button>

        <ToolbarMenu label="⋯" width={150} align="right" title="Export & reset actions" triggerClassName="h-7 w-7 justify-center px-0">
          {(close) => (
            <div className="space-y-0.5">
              {onExportPng ? (
                <button
                  type="button"
                  onClick={() => { onExportPng(); close(); }}
                  className={optionCls}
                >
                  <span>Export PNG</span>
                </button>
              ) : null}
              {onExportCsv ? (
                <button
                  type="button"
                  onClick={() => { onExportCsv(); close(); }}
                  className={optionCls}
                >
                  <span>Export CSV</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => { onReset(); close(); }}
                className={optionCls}
              >
                <span className="flex items-center gap-1.5">
                  <RotateCcw size={11} />
                  Reset zoom (0)
                </span>
              </button>
            </div>
          )}
        </ToolbarMenu>

        {onToggleAi ? (
          <button
            type="button"
            onClick={onToggleAi}
            aria-pressed={aiOpen}
            title="Toggle AI Chart Copilot"
            className={cn(
              'flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[10px] font-semibold whitespace-nowrap transition-colors cursor-pointer',
              aiOpen
                ? 'border-white/25 bg-white/12 text-foreground'
                : 'border-white/10 bg-white/[0.04] text-muted-foreground hover:bg-white/[0.08] hover:text-foreground',
            )}
          >
            <MessageSquareText size={12} />
            AI
          </button>
        ) : null}

        <button
          type="button"
          onClick={onToggleRight}
          title={rightOpen ? 'Hide right panel' : 'Show right panel'}
          aria-pressed={rightOpen}
          className={cn(
            'hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors cursor-pointer md:flex',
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
