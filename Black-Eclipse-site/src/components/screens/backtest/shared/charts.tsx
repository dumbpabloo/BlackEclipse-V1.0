'use client';

// ── Shared quant charts ─────────────────────────────────────────────────────
// Cumulative return and drawdown are drawn identically on the Backtest bench
// and in the Strategy Studio. They live here once so the two screens cannot
// drift. The cumulative-return panel owns its PNG export (desktop shell save
// bridge with a browser fallback); a benchmark line appears only when the
// caller supplies benchmark points that align with the strategy timeline.

import React, { useCallback, useRef } from 'react';
import type { EChartsOption } from 'echarts';
import {
  baseChartOption,
  useEChart,
  type EChartsInstance,
} from '@/components/screens/portfolio/use-echart';
import {
  buildCumulativeReturnOption,
  hasCumulativeReturnData,
  type BenchmarkPoint,
} from '@/lib/backtest/cumulative-return';
import type { BacktestResult } from '@/lib/backtest/backtest-client';
import { saveBlob } from '@/lib/desktop/download';
import { Download } from '@/lib/icons';

function withReturnTooltip(option: EChartsOption): EChartsOption {
  const base = baseChartOption();
  return {
    ...base,
    ...option,
    tooltip: {
      ...(base.tooltip as object),
      valueFormatter: (value: unknown) =>
        typeof value === 'number' ? `${value >= 0 ? '+' : ''}${value.toFixed(2)}%` : '—',
    },
  } as EChartsOption;
}

export function CumulativeReturnChart({
  result,
  benchmark,
  height = 260,
  onChart,
}: {
  result: BacktestResult;
  benchmark?: BenchmarkPoint[];
  height?: number;
  onChart?: (chart: EChartsInstance | null) => void;
}) {
  const curve = result.equityCurve ?? [];
  const hasData = hasCumulativeReturnData(curve);
  const ref = useEChart(
    (): EChartsOption | null =>
      hasData ? withReturnTooltip(buildCumulativeReturnOption(curve, benchmark)) : null,
    [curve, benchmark, hasData],
    onChart,
  );

  if (!hasData) {
    return (
      <div
        style={{ height }}
        className="flex items-center justify-center text-xs text-muted-foreground"
      >
        Not enough equity curve data
      </div>
    );
  }
  return <div ref={ref} style={{ height }} className="w-full" />;
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] ?? 'image/png';
  if (!match[2]) return new Blob([decodeURIComponent(match[3])], { type: mime });
  const binary = atob(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

function downloadSlug(result: BacktestResult): string {
  const symbols = Array.isArray(result.metadata?.symbols)
    ? (result.metadata.symbols as unknown[]).map(String).join('-')
    : '';
  const slug = (symbols || 'backtest')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'backtest';
}

export function CumulativeReturnPanel({
  result,
  benchmark,
  height = 260,
}: {
  result: BacktestResult;
  benchmark?: BenchmarkPoint[];
  height?: number;
}) {
  const chartRef = useRef<EChartsInstance | null>(null);
  const onChart = useCallback((chart: EChartsInstance | null) => {
    chartRef.current = chart;
  }, []);
  const curve = result.equityCurve ?? [];
  const hasData = hasCumulativeReturnData(curve);

  const download = useCallback(() => {
    const chart = chartRef.current;
    if (!chart || !hasData) return;
    try {
      const dark = document.documentElement.classList.contains('dark');
      const dataUrl = chart.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: dark ? '#0f0f0f' : '#ffffff',
      });
      const blob = dataUrlToBlob(dataUrl);
      if (!blob) return;
      const date = new Date().toISOString().slice(0, 10);
      saveBlob(`eclipse-cumulative-return-${downloadSlug(result)}-${date}.png`, blob);
    } catch {
      /* A chart that cannot be exported leaves the drawn picture in place. */
    }
  }, [hasData, result]);

  return (
    <div className="glass-card rounded-2xl p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">Cumulative return</h3>
        <button
          type="button"
          onClick={download}
          disabled={!hasData}
          aria-label="Download chart as PNG"
          title="Download chart as PNG"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-white/5"
        >
          <Download size={15} />
        </button>
      </div>
      <CumulativeReturnChart
        result={result}
        benchmark={benchmark}
        height={height}
        onChart={onChart}
      />
    </div>
  );
}

export function DrawdownChart({ result, height = 200 }: { result: BacktestResult; height?: number }) {
  const curve = result.drawdownCurve;
  const ref = useEChart((): EChartsOption => {
    const option = baseChartOption();
    const x = curve.map((point) => point.ts ?? String(point.index));
    return {
      ...option,
      grid: { left: 56, right: 16, top: 20, bottom: 40 },
      xAxis: { type: 'category', data: x, axisLabel: { color: '#9ca3af', fontSize: 10 }, boundaryGap: false },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#9ca3af', fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
      },
      series: [
        {
          name: 'Drawdown',
          type: 'line',
          showSymbol: false,
          data: curve.map((point) => point.drawdown),
          lineStyle: { color: '#f87171', width: 1.5 },
          itemStyle: { color: '#f87171' },
          areaStyle: { color: 'rgba(248,113,113,0.15)' },
        },
      ],
    } as EChartsOption;
  }, [curve]);
  return <div ref={ref} style={{ height }} className="w-full" />;
}
