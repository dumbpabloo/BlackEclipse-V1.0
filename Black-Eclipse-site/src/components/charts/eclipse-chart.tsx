'use client';

/**
 * Instant Client-Side Chart Engine (`EclipseChart`) with Interactive Sliders.
 *
 * Replaces slow Python-PNG round-trips for everyday chat charts with a native
 * ECharts 6 renderer (<100ms paint, live crosshair tooltips, `dataZoom` range
 * slider, interactive parameter sliders/toggles, Reset, and Apply-to-Agent).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ECharts, EChartsOption } from 'echarts';
import { Bot, Code, Loader2, RotateCcw } from '@/lib/icons';
import { generateChartSource } from '@/lib/harness/clients/notebook-client';
import { openChartInNotebook } from '@/lib/chat/notebook-handoff';
import type { ChartSpec } from '@/lib/harness/charts';
import { cn } from '@/lib/utils';
import { useChartPalette } from '@/lib/chart-palette-store';
import { useThemeStore } from '@/lib/theme/store';
import {
  buildEclipseChartTheme,
  DEFAULT_ECLIPSE_CHART_THEME,
  type EclipseChartTheme,
} from './eclipse-chart-theme';
import { buildMlChartOption, type MlChartKind } from './ml-chart-options';
import { buildQuantChartOption, type QuantChartKind } from './quant-chart-options';

export type CoreChartKind =
  | 'line'
  | 'area'
  | 'bar'
  | 'stacked_bar'
  | 'candlestick'
  | 'scatter'
  | 'pie'
  | 'heatmap';

export type EclipseChartKind = CoreChartKind | MlChartKind | QuantChartKind;

const ML_KINDS = new Set<string>([
  'roc_curve',
  'pr_curve',
  'confusion_matrix',
  'calibration',
  'lift_gain',
  'threshold_sweep',
  'feature_importance',
  'learning_curve',
  'residuals',
  'distribution',
  'box_plot',
  'qq_plot',
]);

const QUANT_KINDS = new Set<string>([
  'equity_drawdown',
  'rolling_metric',
  'efficient_frontier',
  'correlation_matrix',
  'factor_exposure',
  'monte_carlo_fan',
  'options_payoff',
  'vol_surface',
  'orderbook_depth',
  'impact_curve',
]);

export type ChartControlEffect =
  | 'scale'
  | 'shift'
  | 'sma_window'
  | 'threshold'
  | 'log_scale'
  | 'top_k'
  | 'normalize'
  | 'min_abs_r';

export interface ChartControl {
  id: string;
  label: string;
  kind: 'slider' | 'toggle';
  min?: number;
  max?: number;
  step?: number;
  defaultValue: number | boolean;
  unit?: string;
  effect: ChartControlEffect;
}

export interface EclipseChartSeries {
  name: string;
  data: Array<
    | number
    | null
    | [number, number]
    | [number, number, number]
    | [number, number, number, number]
    | [number, number, number, number, number]
    | { name: string; value: number }
  >;
  color?: string;
}

export interface EclipseChartProps {
  title?: string;
  subtitle?: string;
  chartType?: EclipseChartKind;
  categories?: string[];
  yCategories?: string[];
  series: EclipseChartSeries[];
  controls?: ChartControl[];
  unit?: string;
  source?: string;
  asOf?: string;
  height?: number;
  onApplyControls?: (values: Record<string, number | boolean>) => void;
  className?: string;
}

const PALETTE_FALLBACK = [
  '#38bdf8',
  '#a78bfa',
  '#34d399',
  '#fbbf24',
  '#f472b6',
  '#fb7185',
];

const DEFAULT_SERIES = DEFAULT_ECLIPSE_CHART_THEME.series.length
  ? DEFAULT_ECLIPSE_CHART_THEME.series
  : PALETTE_FALLBACK;

function computeSma(values: Array<number | null>, window: number): Array<number | null> {
  const w = Math.max(2, Math.round(window));
  const out: Array<number | null> = [];
  for (let i = 0; i < values.length; i += 1) {
    if (i < w - 1) {
      out.push(null);
      continue;
    }
    let sum = 0;
    let valid = true;
    for (let j = i - w + 1; j <= i; j += 1) {
      const v = values[j];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        valid = false;
        break;
      }
      sum += v;
    }
    out.push(valid ? Number((sum / w).toFixed(4)) : null);
  }
  return out;
}

export function applyChartControls(
  seriesList: EclipseChartSeries[],
  controls: ChartControl[] = [],
  values: Record<string, number | boolean> = {},
  smaColor = '#fbbf24',
): {
  series: EclipseChartSeries[];
  threshold?: number;
  logScale: boolean;
  normalize: boolean;
  topK?: number;
  minAbsR?: number;
} {
  let scale = 1;
  let shift = 0;
  let smaWindow: number | undefined;
  let threshold: number | undefined;
  let logScale = false;
  let normalize = false;
  let topK: number | undefined;
  let minAbsR: number | undefined;

  for (const ctrl of controls) {
    const val = values[ctrl.id] ?? ctrl.defaultValue;
    if (ctrl.effect === 'scale' && typeof val === 'number') scale *= val;
    if (ctrl.effect === 'shift' && typeof val === 'number') shift += val;
    if (ctrl.effect === 'sma_window' && typeof val === 'number' && val >= 2) smaWindow = val;
    if (ctrl.effect === 'threshold' && typeof val === 'number') threshold = val;
    if (ctrl.effect === 'log_scale' && typeof val === 'boolean') logScale = val;
    if (ctrl.effect === 'normalize' && typeof val === 'boolean') normalize = val;
    if (ctrl.effect === 'top_k' && typeof val === 'number' && val >= 1) topK = val;
    if (ctrl.effect === 'min_abs_r' && typeof val === 'number') minAbsR = val;
  }

  const transformed: EclipseChartSeries[] = seriesList.map((s) => ({
    ...s,
    data: s.data.map((pt) => {
      if (typeof pt === 'number') return Number((pt * scale + shift).toFixed(4));
      return pt;
    }),
  }));

  if (smaWindow && transformed.length > 0) {
    const primary = transformed[0];
    const numeric = primary.data.map((d) => (typeof d === 'number' ? d : null));
    if (numeric.some((n) => n !== null)) {
      transformed.push({
        name: `${primary.name} SMA(${Math.round(smaWindow)})`,
        data: computeSma(numeric, smaWindow),
        color: smaColor,
      });
    }
  }

  return { series: transformed, threshold, logScale, normalize, topK, minAbsR };
}

export function buildEclipseChartOption(
  props: EclipseChartProps,
  controlValues?: Record<string, number | boolean>,
  chartTheme: EclipseChartTheme = DEFAULT_ECLIPSE_CHART_THEME,
): EChartsOption {
  const kind = props.chartType ?? 'line';
  const categories = props.categories ?? [];
  const rawSeries = Array.isArray(props.series) ? props.series : [];
  const {
    series: seriesList,
    threshold,
    logScale,
    normalize,
    topK,
    minAbsR,
  } = applyChartControls(
    rawSeries,
    props.controls,
    controlValues,
    chartTheme.series[3] ?? chartTheme.primary,
  );
  const seriesColor = (color: string | undefined, idx: number) =>
    color ?? chartTheme.series[idx % chartTheme.series.length] ?? DEFAULT_SERIES[idx % DEFAULT_SERIES.length];

  if (ML_KINDS.has(kind)) {
    return buildMlChartOption(kind as MlChartKind, props, seriesList, {
      threshold,
      logScale,
      normalize,
      topK,
    }, chartTheme);
  }

  if (QUANT_KINDS.has(kind)) {
    return buildQuantChartOption(kind as QuantChartKind, props, seriesList, {
      threshold,
      logScale,
      minAbsR,
    }, chartTheme);
  }

  if (kind === 'pie') {
    const first = seriesList[0];
    const pieData = (first?.data ?? []).map((item, idx) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) return item;
      return {
        name: categories[idx] ?? `Item ${idx + 1}`,
        value: typeof item === 'number' ? item : 0,
      };
    });
    return {
      backgroundColor: chartTheme.surface,
      color: chartTheme.series,
      tooltip: {
        trigger: 'item',
        backgroundColor: chartTheme.tooltipBg,
        borderColor: chartTheme.tooltipBorder,
        textStyle: { color: chartTheme.tooltipText, fontSize: 12 },
      },
      legend: { bottom: 0, textStyle: { color: chartTheme.mutedText, fontSize: 11 } },
      series: [
        {
          name: first?.name ?? props.title ?? 'Distribution',
          type: 'pie',
          radius: ['42%', '70%'],
          center: ['50%', '45%'],
          itemStyle: { borderRadius: 6, borderColor: chartTheme.surface, borderWidth: 2 },
          label: { show: false },
          data: pieData,
        },
      ],
    };
  }

  if (kind === 'heatmap') {
    const first = seriesList[0];
    return {
      backgroundColor: chartTheme.surface,
      tooltip: {
        position: 'top',
        backgroundColor: chartTheme.tooltipBg,
        borderColor: chartTheme.tooltipBorder,
        textStyle: { color: chartTheme.tooltipText, fontSize: 12 },
      },
      grid: { top: 16, right: 20, bottom: 40, left: 60, containLabel: true },
      xAxis: {
        type: 'category',
        data: categories,
        axisLabel: { color: chartTheme.axisDim, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        data: props.yCategories ?? categories,
        axisLabel: { color: chartTheme.axisDim, fontSize: 11 },
      },
      visualMap: {
        min: -1,
        max: 1,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        textStyle: { color: chartTheme.mutedText, fontSize: 10 },
        inRange: { color: chartTheme.heatmap },
      },
      series: [
        {
          name: first?.name ?? 'Matrix',
          type: 'heatmap',
          data: (first?.data ?? []) as Array<[number, number, number]>,
          label: { show: true, color: chartTheme.text, fontSize: 10 },
        },
      ],
    };
  }

  const isScatter = kind === 'scatter';
  const isCandlestick = kind === 'candlestick';
  const enableZoom = !isScatter && categories.length > 10;

  const echartsSeries = seriesList.map((s, idx) => {
    const color = seriesColor(s.color, idx);
    const markLine =
      idx === 0 && threshold !== undefined
        ? {
            silent: true,
            symbol: 'none',
            lineStyle: { color: chartTheme.series[3] ?? chartTheme.primary, type: 'dashed' as const, width: 1.5 },
            label: { color: chartTheme.series[3] ?? chartTheme.primary, formatter: `${threshold}${props.unit ?? ''}` },
            data: [{ yAxis: threshold }],
          }
        : undefined;

    if (isCandlestick) {
      return {
        name: s.name,
        type: 'candlestick' as const,
        data: s.data as Array<[number, number, number, number]>,
        itemStyle: {
          color: chartTheme.up,
          color0: chartTheme.down,
          borderColor: chartTheme.up,
          borderColor0: chartTheme.down,
        },
        markLine,
      };
    }
    if (kind === 'bar' || kind === 'stacked_bar') {
      return {
        name: s.name,
        type: 'bar' as const,
        stack: kind === 'stacked_bar' ? 'total' : undefined,
        data: s.data as Array<number | null>,
        itemStyle: { color, borderRadius: kind === 'stacked_bar' ? 0 : [4, 4, 0, 0] },
        barMaxWidth: 28,
        markLine,
      };
    }
    if (isScatter) {
      return {
        name: s.name,
        type: 'scatter' as const,
        data: s.data as Array<[number, number]>,
        symbolSize: 8,
        itemStyle: { color, opacity: 0.85 },
        markLine,
      };
    }
    return {
      name: s.name,
      type: 'line' as const,
      smooth: 0.25,
      showSymbol: (s.data?.length ?? 0) <= 24,
      symbolSize: 5,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      areaStyle: kind === 'area' ? { opacity: 0.18, color } : undefined,
      data: s.data as Array<number | null>,
      markLine,
    };
  });

  return {
    backgroundColor: chartTheme.surface,
    color: chartTheme.series,
    animationDuration: 220,
    grid: {
      top: 20,
      right: 16,
      bottom: enableZoom ? 56 : seriesList.length > 1 ? 36 : 24,
      left: 48,
      containLabel: true,
    },
    tooltip: {
      trigger: isScatter ? 'item' : 'axis',
      backgroundColor: chartTheme.tooltipBg,
      borderColor: chartTheme.tooltipBorder,
      textStyle: { color: chartTheme.tooltipText, fontSize: 12 },
      axisPointer: {
        type: isCandlestick ? 'cross' : 'line',
        lineStyle: { color: chartTheme.border },
      },
    },
    legend:
      seriesList.length > 1
        ? {
            bottom: enableZoom ? 28 : 0,
            textStyle: { color: chartTheme.mutedText, fontSize: 11 },
          }
        : undefined,
    dataZoom: enableZoom
      ? [
          { type: 'inside', throttle: 50 },
          {
            type: 'slider',
            height: 16,
            bottom: 4,
            borderColor: chartTheme.border,
            fillerColor: chartTheme.selection,
            handleStyle: { color: chartTheme.primary },
            textStyle: { color: chartTheme.mutedText, fontSize: 10 },
          },
        ]
      : undefined,
    xAxis: isScatter
      ? {
          type: 'value',
          splitLine: { lineStyle: { color: chartTheme.grid } },
          axisLabel: { color: chartTheme.axisDim, fontSize: 11 },
        }
      : {
          type: 'category',
          data: categories,
          axisLine: { lineStyle: { color: chartTheme.border } },
          axisLabel: { color: chartTheme.axisDim, fontSize: 11 },
        },
    yAxis: {
      type: logScale ? 'log' : 'value',
      scale: isCandlestick || logScale,
      splitLine: { lineStyle: { color: chartTheme.grid } },
      axisLabel: {
        color: chartTheme.axisDim,
        fontSize: 11,
        formatter: props.unit ? `{value}${props.unit}` : undefined,
      },
    },
    series: echartsSeries,
  };
}

/** Best-effort ChartSpec for the generated notebook starter, from ECharts props. */
export function eclipseChartSpec(props: EclipseChartProps): ChartSpec | null {
  const rawSeries = Array.isArray(props.series) ? props.series : [];
  if (rawSeries.length === 0) return null;
  const toNumber = (point: EclipseChartSeries['data'][number]): number | null => {
    if (typeof point === 'number' && Number.isFinite(point)) return point;
    if (Array.isArray(point)) {
      const value = Number(point.length >= 2 ? point[1] : point[0]);
      return Number.isFinite(value) ? value : null;
    }
    if (point && typeof point === 'object' && 'value' in point) {
      const value = Number((point as { value: unknown }).value);
      return Number.isFinite(value) ? value : null;
    }
    return null;
  };
  const rawKind = props.chartType ?? 'line';
  const base = {
    title: props.title,
    subtitle: props.subtitle,
    source: props.source,
  };
  if (rawKind === 'pie') {
    const data = rawSeries[0].data;
    return {
      kind: 'pie',
      ...base,
      labels: props.categories?.length ? props.categories : data.map((_, i) => `Item ${i + 1}`),
      values: data.map((point) => toNumber(point) ?? 0),
    };
  }
  if (rawKind === 'scatter') {
    const points = rawSeries[0].data
      .map((point, index) => {
        if (Array.isArray(point) && point.length >= 2) {
          const x = Number(point[0]);
          const y = Number(point[1]);
          return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
        }
        const y = toNumber(point);
        return y == null ? null : { x: index, y };
      })
      .filter((point): point is { x: number; y: number } => point !== null);
    return points.length ? { kind: 'scatter', ...base, points } : null;
  }
  const allowed = new Set([
    'line', 'area', 'bar', 'stackedBar', 'heatmap', 'candlestick', 'radar',
    'gauge', 'treemap', 'sunburst', 'funnel', 'waterfall',
  ]);
  const kind = (rawKind === 'stacked_bar' ? 'stackedBar' : rawKind) as ChartSpec['kind'];
  return {
    kind: allowed.has(String(kind)) ? kind : 'line',
    ...base,
    ...(props.unit ? { yLabel: props.unit } : {}),
    ...(props.categories?.length ? { categories: props.categories } : {}),
    series: rawSeries.map((item) => ({
      name: item.name || 'Series',
      data: item.data.map(toNumber),
      ...(item.color ? { color: item.color } : {}),
    })),
  } as ChartSpec;
}

export function EclipseChart(props: EclipseChartProps) {
  const { title, subtitle, controls = [], source, asOf, height = 280, onApplyControls, className } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ECharts | null>(null);
  const [openingNotebook, setOpeningNotebook] = useState(false);
  const [notebookError, setNotebookError] = useState<string | null>(null);
  const notebookSpec = useMemo(() => eclipseChartSpec(props), [props]);
  const openInNotebook = async () => {
    if (!notebookSpec || openingNotebook) return;
    setOpeningNotebook(true);
    setNotebookError(null);
    try {
      const generated = await generateChartSource(notebookSpec);
      openChartInNotebook({
        source: generated.source,
        inputs: { chart: generated.spec ?? notebookSpec },
        unsupported: generated.unsupported,
      });
    } catch (err) {
      setNotebookError(err instanceof Error ? err.message : 'Could not open this chart in the notebook');
    } finally {
      setOpeningNotebook(false);
    }
  };

  const initialValues = useMemo(() => {
    const map: Record<string, number | boolean> = {};
    for (const c of controls) map[c.id] = c.defaultValue;
    return map;
  }, [controls]);

  const [values, setValues] = useState<Record<string, number | boolean>>(initialValues);
  const activeTheme = useThemeStore((s) => s.previewTheme ?? s.theme);
  const chartPalette = useChartPalette();
  const chartTheme = useMemo(
    () => buildEclipseChartTheme(activeTheme, chartPalette),
    [activeTheme, chartPalette],
  );
  const option = useMemo(
    () => buildEclipseChartOption(props, values, chartTheme),
    [props, values, chartTheme],
  );

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | null = null;

    void import('@/lib/chart/echarts').then((echarts) => {
      if (disposed || !containerRef.current) return;
      const instance = echarts.init(containerRef.current, undefined, { renderer: 'canvas' });
      chartRef.current = instance;
      instance.setOption(option);

      observer = new ResizeObserver(() => {
        instance.resize();
      });
      observer.observe(containerRef.current);
    });

    return () => {
      disposed = true;
      observer?.disconnect();
      chartRef.current?.dispose();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div className={cn('glass-card-subtle w-full rounded-xl p-3.5', className)}>
      {(title || subtitle || notebookSpec) && (
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            {title && <h4 className="text-sm font-semibold text-foreground">{title}</h4>}
            {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
            {notebookError && <p className="text-[10px] text-amber-400/80">{notebookError}</p>}
          </div>
          {notebookSpec && (
            <button
              type="button"
              onClick={() => void openInNotebook()}
              disabled={openingNotebook}
              aria-label="Open in Notebook"
              title="Open this chart's Python code in the notebook"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border/50 px-2 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
            >
              {openingNotebook ? <Loader2 size={12} className="animate-spin" /> : <Code size={12} />}
              <span>Open in Notebook</span>
            </button>
          )}
        </div>
      )}

      <div ref={containerRef} className="w-full" style={{ height }} />

      {controls.length > 0 && (
        <div className="mt-3 flex flex-col gap-2.5 border-t border-border/50 pt-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {controls.map((ctrl) => {
              const current = values[ctrl.id] ?? ctrl.defaultValue;
              if (ctrl.kind === 'toggle') {
                return (
                  <label
                    key={ctrl.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-accent/20 px-2.5 py-1.5 text-xs cursor-pointer"
                  >
                    <span className="text-muted-foreground">{ctrl.label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(current)}
                      onChange={(e) =>
                        setValues((prev) => ({ ...prev, [ctrl.id]: e.target.checked }))
                      }
                      className="accent-primary"
                    />
                  </label>
                );
              }
              return (
                <div
                  key={ctrl.id}
                  className="flex flex-col gap-1 rounded-lg border border-border/50 bg-accent/20 px-2.5 py-1.5"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-muted-foreground">{ctrl.label}</span>
                    <span className="font-mono font-medium text-foreground">
                      {String(current)}
                      {ctrl.unit ?? ''}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={ctrl.min ?? 0}
                    max={ctrl.max ?? 100}
                    step={ctrl.step ?? 1}
                    value={typeof current === 'number' ? current : 0}
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [ctrl.id]: Number(e.target.value) }))
                    }
                    className="h-1.5 w-full cursor-pointer accent-primary"
                  />
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setValues(initialValues)}
              className="inline-flex items-center gap-1 rounded-lg border border-border/50 bg-accent/20 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>
            {onApplyControls && (
              <button
                type="button"
                onClick={() => onApplyControls(values)}
                className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 cursor-pointer"
              >
                <Bot size={11} />
                <span>Apply to Agent</span>
              </button>
            )}
          </div>
        </div>
      )}

      {(source || asOf) && (
        <p className="mt-2 font-mono text-[10px] text-muted-foreground/60">
          {source}
          {source && asOf ? ' · ' : ''}
          {asOf}
        </p>
      )}
    </div>
  );
}
