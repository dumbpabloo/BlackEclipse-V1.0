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
import { RotateCcw, Sparkles } from '@/lib/icons';
import { cn } from '@/lib/utils';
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

const PALETTE = [
  '#38bdf8',
  '#a78bfa',
  '#34d399',
  '#fbbf24',
  '#f472b6',
  '#fb7185',
];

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
        color: '#fbbf24',
      });
    }
  }

  return { series: transformed, threshold, logScale, normalize, topK, minAbsR };
}

export function buildEclipseChartOption(
  props: EclipseChartProps,
  controlValues?: Record<string, number | boolean>,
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
  } = applyChartControls(rawSeries, props.controls, controlValues);

  if (ML_KINDS.has(kind)) {
    return buildMlChartOption(kind as MlChartKind, props, seriesList, {
      threshold,
      logScale,
      normalize,
      topK,
    });
  }

  if (QUANT_KINDS.has(kind)) {
    return buildQuantChartOption(kind as QuantChartKind, props, seriesList, {
      threshold,
      logScale,
      minAbsR,
    });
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
      backgroundColor: 'transparent',
      color: PALETTE,
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(15, 18, 25, 0.92)',
        borderColor: 'rgba(255,255,255,0.12)',
        textStyle: { color: '#e5e7eb', fontSize: 12 },
      },
      legend: { bottom: 0, textStyle: { color: 'rgba(229,231,235,0.75)', fontSize: 11 } },
      series: [
        {
          name: first?.name ?? props.title ?? 'Distribution',
          type: 'pie',
          radius: ['42%', '70%'],
          center: ['50%', '45%'],
          itemStyle: { borderRadius: 6, borderColor: 'rgba(10,12,18,0.8)', borderWidth: 2 },
          label: { show: false },
          data: pieData,
        },
      ],
    };
  }

  if (kind === 'heatmap') {
    const first = seriesList[0];
    return {
      backgroundColor: 'transparent',
      tooltip: {
        position: 'top',
        backgroundColor: 'rgba(15, 18, 25, 0.92)',
        borderColor: 'rgba(255,255,255,0.12)',
        textStyle: { color: '#e5e7eb', fontSize: 12 },
      },
      grid: { top: 16, right: 20, bottom: 40, left: 60, containLabel: true },
      xAxis: {
        type: 'category',
        data: categories,
        axisLabel: { color: 'rgba(229,231,235,0.7)', fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        data: props.yCategories ?? categories,
        axisLabel: { color: 'rgba(229,231,235,0.7)', fontSize: 11 },
      },
      visualMap: {
        min: -1,
        max: 1,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        textStyle: { color: 'rgba(229,231,235,0.65)', fontSize: 10 },
        inRange: { color: ['#fb7185', '#1e293b', '#34d399'] },
      },
      series: [
        {
          name: first?.name ?? 'Matrix',
          type: 'heatmap',
          data: (first?.data ?? []) as Array<[number, number, number]>,
          label: { show: true, color: '#e5e7eb', fontSize: 10 },
        },
      ],
    };
  }

  const isScatter = kind === 'scatter';
  const isCandlestick = kind === 'candlestick';
  const enableZoom = !isScatter && categories.length > 10;

  const echartsSeries = seriesList.map((s, idx) => {
    const color = s.color ?? PALETTE[idx % PALETTE.length];
    const markLine =
      idx === 0 && threshold !== undefined
        ? {
            silent: true,
            symbol: 'none',
            lineStyle: { color: '#fbbf24', type: 'dashed' as const, width: 1.5 },
            label: { color: '#fbbf24', formatter: `${threshold}${props.unit ?? ''}` },
            data: [{ yAxis: threshold }],
          }
        : undefined;

    if (isCandlestick) {
      return {
        name: s.name,
        type: 'candlestick' as const,
        data: s.data as Array<[number, number, number, number]>,
        itemStyle: {
          color: '#34d399',
          color0: '#fb7185',
          borderColor: '#34d399',
          borderColor0: '#fb7185',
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
    backgroundColor: 'transparent',
    color: PALETTE,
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
      backgroundColor: 'rgba(15, 18, 25, 0.92)',
      borderColor: 'rgba(255,255,255,0.12)',
      textStyle: { color: '#e5e7eb', fontSize: 12 },
      axisPointer: {
        type: isCandlestick ? 'cross' : 'line',
        lineStyle: { color: 'rgba(255,255,255,0.2)' },
      },
    },
    legend:
      seriesList.length > 1
        ? {
            bottom: enableZoom ? 28 : 0,
            textStyle: { color: 'rgba(229,231,235,0.75)', fontSize: 11 },
          }
        : undefined,
    dataZoom: enableZoom
      ? [
          { type: 'inside', throttle: 50 },
          {
            type: 'slider',
            height: 16,
            bottom: 4,
            borderColor: 'rgba(255,255,255,0.12)',
            fillerColor: 'rgba(56, 189, 248, 0.18)',
            handleStyle: { color: '#38bdf8' },
            textStyle: { color: 'rgba(229,231,235,0.55)', fontSize: 10 },
          },
        ]
      : undefined,
    xAxis: isScatter
      ? {
          type: 'value',
          splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
          axisLabel: { color: 'rgba(229,231,235,0.6)', fontSize: 11 },
        }
      : {
          type: 'category',
          data: categories,
          axisLine: { lineStyle: { color: 'rgba(255,255,255,0.12)' } },
          axisLabel: { color: 'rgba(229,231,235,0.6)', fontSize: 11 },
        },
    yAxis: {
      type: logScale ? 'log' : 'value',
      scale: isCandlestick || logScale,
      splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)' } },
      axisLabel: {
        color: 'rgba(229,231,235,0.6)',
        fontSize: 11,
        formatter: props.unit ? `{value}${props.unit}` : undefined,
      },
    },
    series: echartsSeries,
  };
}

export function EclipseChart(props: EclipseChartProps) {
  const { title, subtitle, controls = [], source, asOf, height = 280, onApplyControls, className } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ECharts | null>(null);

  const initialValues = useMemo(() => {
    const map: Record<string, number | boolean> = {};
    for (const c of controls) map[c.id] = c.defaultValue;
    return map;
  }, [controls]);

  const [values, setValues] = useState<Record<string, number | boolean>>(initialValues);
  const option = useMemo(() => buildEclipseChartOption(props, values), [props, values]);

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | null = null;

    void import('echarts').then((echarts) => {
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
      {(title || subtitle) && (
        <div className="mb-2 flex flex-col gap-0.5 pr-16">
          {title && <h4 className="text-sm font-semibold text-foreground">{title}</h4>}
          {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
        </div>
      )}

      <div ref={containerRef} className="w-full" style={{ height }} />

      {controls.length > 0 && (
        <div className="mt-3 flex flex-col gap-2.5 border-t border-white/10 pt-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {controls.map((ctrl) => {
              const current = values[ctrl.id] ?? ctrl.defaultValue;
              if (ctrl.kind === 'toggle') {
                return (
                  <label
                    key={ctrl.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs cursor-pointer"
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
                  className="flex flex-col gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5"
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
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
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
                <Sparkles size={11} />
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
