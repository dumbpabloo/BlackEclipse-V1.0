'use client';

// ── ResponseFinancialChart — wraps the EXISTING terminal chart ────────────────
// A `financial_chart` block carries only a symbol + optional view state; the
// widget fetches live OHLCV itself (via the existing chart/data layer), so it is
// never a stale snapshot and no market data is embedded in the response. Loaded
// lazily because the chart provider stack is heavy.

import { useEffect, useMemo, useState } from 'react';
import { ChartWidget } from '@/components/chart/chart-widget';
import { useNotebook } from '@/components/chat/notebook-provider';
import { useThemeStore } from '@/lib/theme/store';
import { chartSurface } from '@/lib/chart-surface';
import { Code } from '@/lib/icons';
import {
  defaultChartState,
  type ChartState,
  type ChartType,
  type Timeframe,
} from '@/lib/chart/types';
import type { FinancialChartBlock } from '@/lib/response/contract';

export interface ResponseFinancialChartProps {
  block: FinancialChartBlock;
  height?: number;
}

export function financialChartStarterSource(block: FinancialChartBlock): string {
  const symbol = block.symbol.toUpperCase();
  const timeframe = block.timeframe ?? '1D';
  const market = block.market ? ` (${block.market})` : '';
  return [
    `# Starter notebook cell for ${symbol}${market} · ${timeframe}`,
    '# Replace the empty series below with real data (for example from eclipse_tools) and run.',
    'import matplotlib.pyplot as plt',
    'eclipse_chart_theme()',
    'prices = []  # e.g. [bar["close"] for bar in bars]',
    'fig, ax = plt.subplots()',
    'if prices:',
    '    ax.plot(prices)',
    `    ax.set_title("${symbol} · ${timeframe}")`,
    '    result = {"symbol": "' + symbol + '", "points": len(prices)}',
    'else:',
    '    result = {"status": "UNAVAILABLE", "reason": "no price series loaded yet"}',
  ].join('\n');
}

export function ResponseFinancialChart({ block, height = 500 }: ResponseFinancialChartProps) {
  const notebook = useNotebook();
  const activeTheme = useThemeStore((s) => s.previewTheme ?? s.theme);
  const surfaceColor = chartSurface(activeTheme).background;
  const initialState = useMemo(
    () =>
      defaultChartState({
        symbol: block.symbol.toUpperCase(),
        ...(block.market ? { market: block.market } : {}),
        ...(block.timeframe ? { timeframe: block.timeframe as Timeframe } : {}),
        ...(block.chartType ? { chartType: block.chartType as ChartType } : {}),
        ...(block.highlights ? { highlights: block.highlights } : {}),
      }),
    [block],
  );
  const [state, setState] = useState<ChartState>(initialState);
  // A streaming fence can finalize the same block with more highlights; keep the
  // live chart state in sync without discarding the user's zoom/toolbar choices.
  const highlightsKey = useMemo(() => JSON.stringify(block.highlights ?? []), [block.highlights]);
  useEffect(() => {
    setState((prev) => ({ ...prev, highlights: block.highlights }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightsKey]);

  return (
    <div
      className="w-full overflow-hidden rounded-xl border border-white/10"
      style={{ backgroundColor: surfaceColor }}
    >
      {notebook && (
        <div className="flex items-center justify-end px-2 pt-1.5">
          <button
            type="button"
            onClick={() => notebook.openWithCode(financialChartStarterSource(block))}
            aria-label="Open in Notebook"
            title="Open a starter Python cell for this chart in the notebook"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border/50 px-2 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          >
            <Code size={12} />
            <span>Open in Notebook</span>
          </button>
        </div>
      )}
      <div className="w-full" style={{ height }}>
        <ChartWidget state={state} onStateChange={setState} className="h-full" />
      </div>
    </div>
  );
}

export default ResponseFinancialChart;
