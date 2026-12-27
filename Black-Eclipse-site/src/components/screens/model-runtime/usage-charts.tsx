'use client';

// ── Usage charts — ECharts visualizations over the persisted model ledger ────
// Thin wrappers around EChartsContainer. They never fetch or fabricate: every
// series is a direct roll-up of `ModelRequest` rows, and unknown cost stays
// "Not priced" instead of plotting a fake zero.

import React, { useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import { EChartsContainer } from '@/components/journal/charts/echarts-container';
import { baseChartOption } from '@/components/screens/portfolio/use-echart';
import { useChartPalette } from '@/lib/chart-palette-store';
import type { ChartPalette } from '@/lib/chart-palette';
import { cn } from '@/lib/utils';
import type {
  UsageAnalytics,
  UsageAnalyticsBreakdownRow,
  UsageAnalyticsDay,
} from '@/lib/harness/clients/model-runtime-browser';

const AXIS_LABEL = { color: '#7a7a7a', fontSize: 10, fontFamily: 'monospace' } as const;

const tooltipStyle = {
  backgroundColor: 'rgba(18,18,20,0.5)',
  appendTo: 'body',
  borderColor: 'rgba(255, 255, 255, 0.12)',
  borderWidth: 1,
  padding: [10, 12] as [number, number],
  textStyle: { color: '#e5e5e5', fontSize: 11, fontFamily: 'monospace' },
  extraCssText:
    'backdrop-filter: blur(18px) saturate(1.35); border-radius: 14px; box-shadow: 0 8px 30px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.06);',
};

function usageBaseOption(palette: ChartPalette): EChartsOption {
  return {
    ...baseChartOption(),
    grid: { left: 8, right: 10, top: 28, bottom: 0, containLabel: true },
    xAxis: {
      type: 'category',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: AXIS_LABEL,
    },
    yAxis: {
      type: 'value',
      splitLine: { show: false },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: AXIS_LABEL,
    },
    color: [palette.lines.primary, ...palette.lines.series],
  } as EChartsOption;
}

// ── Formatting helpers ───────────────────────────────────────────────────────

export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(ms >= 10_000 ? 0 : 1)}s`;
  return `${Math.round(ms)}ms`;
}

export function formatUsd(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v > 0 && v < 0.01) return `~$${v.toFixed(4)}`;
  return `~$${v.toFixed(2)}`;
}

export function cacheHitRate(cached: number, input: number): number | null {
  if (!input || input <= 0) return null;
  return Math.max(0, Math.min(1, cached / input));
}

export function formatPercent(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(v >= 0.995 || v === 0 ? 0 : 1)}%`;
}

function shortDate(date: string): string {
  return date.slice(5);
}

function tokenSplit(day: UsageAnalyticsDay) {
  const cached = Math.max(0, Math.min(day.cachedTokens, day.inputTokens));
  const uncached = Math.max(0, day.inputTokens - cached);
  return { uncached, cached, output: day.outputTokens };
}

// ── Tokens per day (stacked: fresh input / cache read / output) ──────────────

export function UsageDailyTokensChart({ days, height = 230 }: { days: UsageAnalyticsDay[]; height?: number }) {
  const palette = useChartPalette();
  const option = useMemo<EChartsOption | null>(() => {
    if (days.length === 0 || days.every((d) => d.totalTokens === 0)) return null;
    const colors = {
      input: palette.lines.primary,
      cache: palette.lines.series[1],
      output: palette.lines.series[2],
    };
    const split = days.map(tokenSplit);
    return {
      ...usageBaseOption(palette),
      legend: {
        top: 0,
        right: 0,
        itemWidth: 8,
        itemHeight: 8,
        icon: 'roundRect',
        textStyle: { color: '#a3a3a3', fontSize: 10 },
        data: ['Fresh input', 'Cache read', 'Output'],
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...tooltipStyle,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex: number }).dataIndex;
          const d = days[idx];
          const s = split[idx];
          const hit = cacheHitRate(d.cachedTokens, d.inputTokens);
          return [
            `<div style="font-weight:600;margin-bottom:4px">${d.date}</div>`,
            `Requests: <b>${d.requests.toLocaleString()}</b> (${d.failed} failed)<br/>`,
            `Fresh input: <b style="color:${colors.input}">${formatTokens(s.uncached)}</b><br/>`,
            `Cache read: <b style="color:${colors.cache}">${formatTokens(s.cached)}</b> (${formatPercent(hit)} hit)<br/>`,
            `Output: <b style="color:${colors.output}">${formatTokens(s.output)}</b><br/>`,
            `Total: <b>${formatTokens(d.totalTokens)}</b>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'category',
        data: days.map((d) => shortDate(d.date)),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: AXIS_LABEL,
      },
      yAxis: {
        type: 'value',
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatTokens(v) },
      },
      series: [
        {
          name: 'Fresh input',
          type: 'bar',
          stack: 'tokens',
          barMaxWidth: 18,
          data: split.map((s) => s.uncached),
          itemStyle: { color: colors.input },
        },
        {
          name: 'Cache read',
          type: 'bar',
          stack: 'tokens',
          barMaxWidth: 18,
          data: split.map((s) => s.cached),
          itemStyle: { color: colors.cache },
        },
        {
          name: 'Output',
          type: 'bar',
          stack: 'tokens',
          barMaxWidth: 18,
          data: split.map((s) => s.output),
          itemStyle: { color: colors.output, borderRadius: [3, 3, 0, 0] },
        },
      ],
    };
  }, [days, palette]);

  return (
    <EChartsContainer
      option={option}
      deps={[days, palette]}
      height={height}
      title="Tokens per day"
      hint="FRESH INPUT · CACHE READ · OUTPUT"
      empty={!option}
      emptyText="No token usage reported by your providers in this window."
    />
  );
}

// ── Requests per day (success / failed) ──────────────────────────────────────

export function UsageDailyRequestsChart({ days, height = 190 }: { days: UsageAnalyticsDay[]; height?: number }) {
  const palette = useChartPalette();
  const option = useMemo<EChartsOption | null>(() => {
    if (days.length === 0 || days.every((d) => d.requests === 0)) return null;
    const okColor = palette.candles.up;
    const failColor = palette.candles.down;
    return {
      ...usageBaseOption(palette),
      legend: {
        top: 0,
        right: 0,
        itemWidth: 8,
        itemHeight: 8,
        icon: 'roundRect',
        textStyle: { color: '#a3a3a3', fontSize: 10 },
        data: ['Worked', 'Failed'],
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...tooltipStyle,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex: number }).dataIndex;
          const d = days[idx];
          const rate = d.requests > 0 ? d.failed / d.requests : null;
          return `<div style="font-weight:600;margin-bottom:4px">${d.date}</div>Requests: <b>${d.requests.toLocaleString()}</b><br/>Worked: <b style="color:${okColor}">${d.successful}</b><br/>Failed: <b style="color:${failColor}">${d.failed}</b>${rate !== null ? ` (${formatPercent(rate)})` : ''}`;
        },
      },
      xAxis: { ...(usageBaseOption(palette).xAxis as object), data: days.map((d) => shortDate(d.date)) },
      series: [
        {
          name: 'Worked',
          type: 'bar',
          stack: 'requests',
          barMaxWidth: 18,
          data: days.map((d) => d.successful),
          itemStyle: { color: okColor },
        },
        {
          name: 'Failed',
          type: 'bar',
          stack: 'requests',
          barMaxWidth: 18,
          data: days.map((d) => d.failed),
          itemStyle: { color: failColor, borderRadius: [3, 3, 0, 0] },
        },
      ],
    };
  }, [days, palette]);

  return (
    <EChartsContainer
      option={option}
      deps={[days, palette]}
      height={height}
      title="Requests per day"
      hint="WORKED VS FAILED"
      empty={!option}
      emptyText="No model requests in this window."
    />
  );
}

// ── Typical response time per day ────────────────────────────────────────────

export function UsageDailyLatencyChart({
  days,
  p50,
  p95,
  height = 190,
}: {
  days: UsageAnalyticsDay[];
  p50: number | null;
  p95: number | null;
  height?: number;
}) {
  const palette = useChartPalette();
  const option = useMemo<EChartsOption | null>(() => {
    if (days.length === 0 || days.every((d) => d.avgLatencyMs === null)) return null;
    const color = palette.lines.primary;
    return {
      ...usageBaseOption(palette),
      tooltip: {
        trigger: 'axis',
        ...tooltipStyle,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex: number }).dataIndex;
          const d = days[idx];
          if (d.avgLatencyMs === null) return `<div style="font-weight:600;margin-bottom:4px">${d.date}</div>No measured requests`;
          return `<div style="font-weight:600;margin-bottom:4px">${d.date}</div>Average: <b style="color:${color}">${formatLatency(d.avgLatencyMs)}</b><br/>Requests: <b>${d.requests}</b>`;
        },
      },
      xAxis: { ...(usageBaseOption(palette).xAxis as object), data: days.map((d) => shortDate(d.date)) },
      yAxis: {
        type: 'value',
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatLatency(v) },
      },
      series: [
        {
          name: 'Average response',
          type: 'line',
          data: days.map((d) => d.avgLatencyMs),
          connectNulls: false,
          showSymbol: false,
          smooth: 0.25,
          lineStyle: { width: 2, color },
          itemStyle: { color },
          areaStyle: {
            color: {
              type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
              colorStops: [
                { offset: 0, color: `${color}33` },
                { offset: 1, color: `${color}00` },
              ],
            },
          },
        },
      ],
    };
  }, [days, palette]);

  return (
    <EChartsContainer
      option={option}
      deps={[days, palette]}
      height={height}
      title="Typical response time"
      hint={`P50 ${formatLatency(p50)} · P95 ${formatLatency(p95)}`}
      empty={!option}
      emptyText="No response times measured in this window."
    />
  );
}

// ── Cost per day (priced requests only) ──────────────────────────────────────

export function UsageDailyCostChart({
  analytics,
  height = 190,
}: {
  analytics: UsageAnalytics;
  height?: number;
}) {
  const palette = useChartPalette();
  const { byDay, totals } = analytics;
  const hasPriced = byDay.some((d) => d.costTotal !== null);
  const option = useMemo<EChartsOption | null>(() => {
    if (!hasPriced) return null;
    const color = palette.lines.series[1];
    return {
      ...usageBaseOption(palette),
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...tooltipStyle,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex: number }).dataIndex;
          const d = byDay[idx];
          const cost = d.costTotal === null ? 'Not priced' : formatUsd(d.costTotal);
          return `<div style="font-weight:600;margin-bottom:4px">${d.date}</div>Estimated cost: <b style="color:${color}">${cost}</b><br/>Priced requests: <b>${d.requests - d.unpricedRequests}</b> · Not priced: <b>${d.unpricedRequests}</b>`;
        },
      },
      xAxis: { ...(usageBaseOption(palette).xAxis as object), data: byDay.map((d) => shortDate(d.date)) },
      yAxis: {
        type: 'value',
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatUsd(v) },
      },
      series: [
        {
          name: 'Estimated cost',
          type: 'bar',
          barMaxWidth: 18,
          data: byDay.map((d) => d.costTotal),
          itemStyle: { color, borderRadius: [3, 3, 0, 0] },
        },
      ],
    };
  }, [byDay, hasPriced, palette]);

  const emptyText = totals.unpricedRequests > 0
    ? `Not priced — none of the ${totals.unpricedRequests.toLocaleString()} requests in this window has a known price.`
    : 'No priced usage in this window.';

  return (
    <EChartsContainer
      option={option}
      deps={[byDay, hasPriced, palette]}
      height={height}
      title="Estimated API cost per day"
      hint={totals.unpricedRequests > 0 ? `${totals.unpricedRequests.toLocaleString()} NOT PRICED` : 'PRICED REQUESTS ONLY'}
      empty={!option}
      emptyText={emptyText}
    />
  );
}

// ── Breakdown donut: Model / Provider / Task ─────────────────────────────────

type BreakdownMode = 'model' | 'provider' | 'task';

interface BreakdownSlice {
  key: string;
  label: string;
  sublabel: string;
  tokens: number;
  requests: number;
  color: string;
}

const MODES: Array<{ id: BreakdownMode; label: string }> = [
  { id: 'model', label: 'Model' },
  { id: 'provider', label: 'Provider' },
  { id: 'task', label: 'Task' },
];

export function UsageBreakdown({ analytics }: { analytics: UsageAnalytics }) {
  const palette = useChartPalette();
  const [mode, setMode] = useState<BreakdownMode>('model');

  const { slices, totalTokens } = useMemo(() => {
    const rows: Array<UsageAnalyticsBreakdownRow & { key: string; label: string; sublabel: string }> =
      mode === 'model'
        ? analytics.byModel.map((r) => ({
            ...r,
            key: `${r.provider}/${r.model}`,
            label: r.model,
            sublabel: r.provider,
          }))
        : mode === 'provider'
          ? analytics.byProvider.map((r) => ({
              ...r,
              key: r.provider,
              label: r.provider,
              sublabel: 'Provider',
            }))
          : analytics.byTask.map((r) => ({
              ...r,
              key: r.task,
              label: r.task,
              sublabel: 'Task',
            }));
    const total = rows.reduce((sum, r) => sum + r.totalTokens, 0);
    const sorted = [...rows].sort((a, b) => b.totalTokens - a.totalTokens);
    const top = sorted.filter((r) => r.totalTokens > 0).slice(0, 5);
    const rest = sorted.filter((r) => r.totalTokens > 0).slice(5);
    const paletteColors = [palette.lines.primary, ...palette.lines.series];
    const out: BreakdownSlice[] = top.map((r, i) => ({
      key: r.key,
      label: r.label,
      sublabel: r.sublabel,
      tokens: r.totalTokens,
      requests: r.requests,
      color: paletteColors[i % paletteColors.length],
    }));
    if (rest.length > 0) {
      out.push({
        key: 'other',
        label: 'Other',
        sublabel: `${rest.length} more`,
        tokens: rest.reduce((sum, r) => sum + r.totalTokens, 0),
        requests: rest.reduce((sum, r) => sum + r.requests, 0),
        color: '#71717a',
      });
    }
    return { slices: out, totalTokens: total };
  }, [analytics, mode, palette]);

  const option = useMemo<EChartsOption | null>(() => {
    if (totalTokens <= 0 || slices.length === 0) return null;
    return {
      ...baseChartOption(),
      tooltip: {
        trigger: 'item',
        ...tooltipStyle,
        formatter: (p: unknown) => {
          const item = p as { name: string; value: number; percent: number; dataIndex: number };
          const s = slices[item.dataIndex];
          if (!s) return '';
          return `<div style="font-weight:600;margin-bottom:4px">${item.name}</div>Tokens: <b style="color:${s.color}">${formatTokens(s.tokens)}</b> (${item.percent.toFixed(1)}%)<br/>Requests: <b>${s.requests.toLocaleString()}</b>`;
        },
      },
      series: [
        {
          type: 'pie',
          radius: ['58%', '82%'],
          center: ['50%', '50%'],
          avoidLabelOverlap: false,
          label: { show: false },
          labelLine: { show: false },
          emphasis: { scale: false },
          data: slices.map((s) => ({
            name: s.label,
            value: s.tokens,
            itemStyle: { color: s.color, borderColor: 'rgba(0,0,0,0.5)', borderWidth: 1 },
          })),
        },
      ],
    };
  }, [slices, totalTokens]);

  return (
    <section className="glass-card rounded-2xl p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Where tokens go</h3>
          <p className="font-mono text-[10px] text-muted-foreground/70">TOKEN SHARE · {formatTokens(totalTokens)} TOTAL</p>
        </div>
        <div className="inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5" role="tablist" aria-label="Group usage breakdown by">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={mode === m.id}
              onClick={() => setMode(m.id)}
              className={cn(
                'rounded-md px-2.5 py-1 text-[11px] transition-colors',
                mode === m.id ? 'bg-white/10 text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {totalTokens <= 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground/70">
          No token usage reported in this window. Requests from local providers may not include a usage block.
        </p>
      ) : (
        <div className="grid items-center gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
          <div className="relative h-[170px]">
            <EChartsContainer option={option} deps={[slices, totalTokens]} height={170} empty={!option} />
          </div>
          <ul className="flex min-w-0 flex-col gap-1">
            {slices.map((s) => (
              <li key={s.key} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[11px] odd:bg-white/[0.02]">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: s.color }} aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate text-foreground">{s.label}</span>
                    <span className="block truncate font-mono text-[10px] text-muted-foreground">{s.sublabel}</span>
                  </span>
                </span>
                <span className="shrink-0 text-right font-mono tabular-nums">
                  <span className="block text-foreground">{formatTokens(s.tokens)}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    {((s.tokens / totalTokens) * 100).toFixed(1)}% · {s.requests.toLocaleString()} req
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ── Requests by hour of day (UTC) ────────────────────────────────────────────

export function UsageHourChart({ analytics, height = 190 }: { analytics: UsageAnalytics; height?: number }) {
  const palette = useChartPalette();
  const { byHour } = analytics;
  const option = useMemo<EChartsOption | null>(() => {
    if (byHour.every((h) => h.requests === 0)) return null;
    const okColor = palette.candles.up;
    const failColor = palette.candles.down;
    return {
      ...usageBaseOption(palette),
      legend: {
        top: 0,
        right: 0,
        itemWidth: 8,
        itemHeight: 8,
        icon: 'roundRect',
        textStyle: { color: '#a3a3a3', fontSize: 10 },
        data: ['Worked', 'Failed'],
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...tooltipStyle,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex: number }).dataIndex;
          const h = byHour[idx];
          if (!h || h.requests === 0) return `${String(idx).padStart(2, '0')}:00 UTC — no requests`;
          return `<div style="font-weight:600;margin-bottom:4px">${String(h.hour).padStart(2, '0')}:00 UTC</div>Requests: <b>${h.requests}</b> (${h.failed} failed)<br/>Tokens: <b>${formatTokens(h.totalTokens)}</b><br/>Average: <b>${formatLatency(h.avgLatencyMs)}</b>`;
        },
      },
      xAxis: {
        type: 'category',
        data: byHour.map((h) => String(h.hour).padStart(2, '0')),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: AXIS_LABEL,
      },
      series: [
        {
          name: 'Worked',
          type: 'bar',
          stack: 'hour',
          barMaxWidth: 12,
          data: byHour.map((h) => h.requests - h.failed),
          itemStyle: { color: okColor },
        },
        {
          name: 'Failed',
          type: 'bar',
          stack: 'hour',
          barMaxWidth: 12,
          data: byHour.map((h) => h.failed),
          itemStyle: { color: failColor, borderRadius: [2, 2, 0, 0] },
        },
      ],
    };
  }, [byHour, palette]);

  return (
    <EChartsContainer
      option={option}
      deps={[byHour, palette]}
      height={height}
      title="Requests by hour"
      hint="UTC · LAST WINDOW"
      empty={!option}
      emptyText="No requests in this window."
    />
  );
}

// ── Response-time distribution ───────────────────────────────────────────────

export function UsageLatencyBucketsChart({ analytics, height = 190 }: { analytics: UsageAnalytics; height?: number }) {
  const palette = useChartPalette();
  const { latencyBuckets } = analytics;
  const hasData = latencyBuckets.some((b) => b.count > 0);
  const option = useMemo<EChartsOption | null>(() => {
    if (!hasData) return null;
    const color = palette.lines.primary;
    return {
      ...usageBaseOption(palette),
      grid: { left: 8, right: 36, top: 8, bottom: 0, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        ...tooltipStyle,
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const idx = (arr[0] as { dataIndex: number }).dataIndex;
          const b = latencyBuckets[idx];
          const total = latencyBuckets.reduce((sum, x) => sum + x.count, 0);
          const share = total > 0 ? (b.count / total) * 100 : 0;
          return `<div style="font-weight:600;margin-bottom:4px">${b.label}</div>Requests: <b style="color:${color}">${b.count.toLocaleString()}</b> (${share.toFixed(1)}%)`;
        },
      },
      xAxis: {
        type: 'value',
        splitLine: { show: false },
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { ...AXIS_LABEL, formatter: (v: number) => formatTokens(v) },
      },
      yAxis: {
        type: 'category',
        data: latencyBuckets.map((b) => b.label),
        axisLabel: { color: '#a3a3a3', fontSize: 10 },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      series: [
        {
          type: 'bar',
          data: latencyBuckets.map((b) => b.count),
          barMaxWidth: 16,
          itemStyle: { color, borderRadius: [0, 3, 3, 0] },
          label: {
            show: true,
            position: 'right',
            formatter: (p: { value?: unknown }) => formatTokens(Number(p.value ?? 0)),
            color: '#a3a3a3',
            fontSize: 9,
            fontFamily: 'monospace',
          },
        },
      ],
    };
  }, [hasData, latencyBuckets, palette]);

  return (
    <EChartsContainer
      option={option}
      deps={[hasData, latencyBuckets, palette]}
      height={height}
      title="Response-time spread"
      hint="MEASURED REQUESTS"
      empty={!option}
      emptyText="No response times measured in this window."
    />
  );
}
