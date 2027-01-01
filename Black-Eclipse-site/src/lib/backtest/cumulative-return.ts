// ── Cumulative return chart data ────────────────────────────────────────────
// Pure transformation of the backtest equity curve into percent return from
// the first positive equity point, plus an optional benchmark curve. Kept out
// of the ECharts component so normalization, alignment and chart options can be
// unit-tested in Node.
//
// A benchmark line only appears when benchmark points actually align with the
// strategy timeline; otherwise it is omitted (never interpolated or simulated).

import type { EChartsOption, LineSeriesOption } from 'echarts';
import type { EquityPoint } from './backtest-client';

export interface BenchmarkPoint {
  ts?: string | null;
  value: number;
}

export interface CumulativeSeries {
  /** Raw timeline keys (timestamp or point index as a string). */
  x: string[];
  /** Percent return since the first positive equity point; null for gaps. */
  values: (number | null)[];
}

export function normalizeCumulativeReturn(curve: EquityPoint[]): CumulativeSeries {
  const x = curve.map((point) => (point.ts != null ? String(point.ts) : String(point.index)));
  const firstIndex = curve.findIndex(
    (point) => typeof point.equity === 'number' && Number.isFinite(point.equity),
  );
  if (firstIndex < 0) return { x, values: curve.map(() => null) };
  const base = curve[firstIndex].equity;
  if (!(base > 0)) return { x, values: curve.map(() => null) };
  return {
    x,
    values: curve.map((point, index) =>
      index < firstIndex
        ? null
        : typeof point.equity === 'number' && Number.isFinite(point.equity)
          ? (point.equity / base - 1) * 100
          : null,
    ),
  };
}

export function hasCumulativeReturnData(curve: EquityPoint[]): boolean {
  const values = normalizeCumulativeReturn(curve).values;
  return values.filter((value) => value != null).length >= 2;
}

/**
 * Align benchmark levels to the strategy timeline and express them as percent
 * return from the first positive benchmark value. Returns [] when the series
 * cannot be aligned honestly.
 */
export function normalizeBenchmark(
  benchmark: BenchmarkPoint[] | undefined,
  x: string[],
): (number | null)[] {
  if (!benchmark?.length || !x.length) return [];

  const byTs = new Map<string, number>();
  for (const point of benchmark) {
    if (point.ts != null && Number.isFinite(point.value)) byTs.set(String(point.ts), point.value);
  }

  let aligned: (number | null)[];
  if (benchmark.some((point) => point.ts != null)) {
    if (!x.some((key) => byTs.has(key))) return [];
    aligned = x.map((key) => byTs.get(key) ?? null);
  } else if (benchmark.length === x.length) {
    aligned = benchmark.map((point) => (Number.isFinite(point.value) ? point.value : null));
  } else {
    return [];
  }

  const firstIndex = aligned.findIndex((value) => value != null);
  if (firstIndex < 0) return [];
  const base = aligned[firstIndex];
  if (base == null || !(base > 0)) return [];
  return aligned.map((value, index) =>
    index < firstIndex ? null : value != null ? (value / base - 1) * 100 : null,
  );
}

function parseDateTs(raw: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function computeSpanDays(x: string[]): number | null {
  const times = x
    .map(parseDateTs)
    .filter((time): time is number => time != null)
    .sort((a, b) => a - b);
  if (times.length < 2) return null;
  return (times[times.length - 1] - times[0]) / 86_400_000;
}

export function formatTimeAxisLabel(raw: string, spanDays: number | null): string {
  const time = parseDateTs(raw);
  if (time == null) return raw;
  const options: Intl.DateTimeFormatOptions =
    spanDays != null && spanDays > 45
      ? spanDays > 330
        ? { month: 'short', year: '2-digit', timeZone: 'UTC' }
        : { month: 'short', timeZone: 'UTC' }
      : { month: 'short', day: 'numeric', timeZone: 'UTC' };
  return new Date(time).toLocaleDateString('en-US', options);
}

export function buildCumulativeReturnOption(
  curve: EquityPoint[],
  benchmark?: BenchmarkPoint[],
): EChartsOption {
  const { x, values } = normalizeCumulativeReturn(curve);
  const spanDays = computeSpanDays(x);
  const labels = x.map((raw) => formatTimeAxisLabel(raw, spanDays));
  const benchmarkValues = normalizeBenchmark(benchmark, x);
  const hasBenchmark = benchmarkValues.some((value) => value != null);

  const series: LineSeriesOption[] = [
    {
      name: 'Cumulative return',
      type: 'line',
      showSymbol: false,
      smooth: false,
      data: values,
      lineStyle: { color: '#b4ff42', width: 2.2 },
      itemStyle: { color: '#b4ff42' },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: 'rgba(180,255,66,0.16)' },
            { offset: 1, color: 'rgba(180,255,66,0)' },
          ],
        },
      },
      emphasis: { focus: 'series' },
    },
  ];

  if (hasBenchmark) {
    series.push({
      name: 'Buy & hold',
      type: 'line',
      showSymbol: false,
      smooth: false,
      data: benchmarkValues,
      lineStyle: { color: '#8d9095', width: 1.7, type: 'dashed' },
      itemStyle: { color: '#8d9095' },
      emphasis: { focus: 'series' },
    });
  }

  return {
    backgroundColor: 'transparent',
    textStyle: { fontFamily: 'var(--font-sans, sans-serif)' },
    legend: {
      top: 0,
      left: 'center',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 18,
      textStyle: { color: '#c8cacd', fontSize: 11 },
      data: series.map((entry) => String(entry.name)),
    },
    grid: { left: 48, right: 16, top: 32, bottom: 28, containLabel: true },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.1)' } },
      axisTick: { show: false },
      axisLabel: { color: '#9ca3af', fontSize: 10, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { color: '#9ca3af', fontSize: 10, formatter: '{value}%' },
      splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
    },
    series,
  };
}
