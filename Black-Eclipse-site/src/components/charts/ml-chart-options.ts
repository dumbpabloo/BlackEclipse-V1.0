/**
 * Families A & B: Classification, ML Evaluation, Interpretability, Regression
 * & Training Dynamics chart option builders for `<EclipseChart />`.
 */

import type { EChartsOption } from 'echarts';
import type { EclipseChartProps, EclipseChartSeries } from './eclipse-chart';

export type MlChartKind =
  | 'roc_curve'
  | 'pr_curve'
  | 'confusion_matrix'
  | 'calibration'
  | 'lift_gain'
  | 'threshold_sweep'
  | 'feature_importance'
  | 'learning_curve'
  | 'residuals'
  | 'distribution'
  | 'box_plot'
  | 'qq_plot';

const PALETTE = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#fb7185'];

const BASE_TOOLTIP = {
  backgroundColor: 'rgba(15, 18, 25, 0.92)',
  borderColor: 'rgba(255,255,255,0.12)',
  textStyle: { color: '#e5e7eb', fontSize: 12 },
};

const AXIS_LABEL = { color: 'rgba(229,231,235,0.65)', fontSize: 11 };
const SPLIT_LINE = { lineStyle: { color: 'rgba(255,255,255,0.06)' } };

export interface MlControlState {
  threshold?: number;
  logScale: boolean;
  normalize: boolean;
  topK?: number;
}

export function buildMlChartOption(
  kind: MlChartKind,
  props: EclipseChartProps,
  seriesList: EclipseChartSeries[],
  ctrl: MlControlState,
): EChartsOption {
  const categories = props.categories ?? [];

  if (kind === 'confusion_matrix') {
    const raw = (seriesList[0]?.data ?? []) as Array<[number, number, number]>;
    let data = raw;
    if (ctrl.normalize && raw.length > 0) {
      const rowSums = new Map<number, number>();
      for (const [, y, v] of raw) {
        rowSums.set(y, (rowSums.get(y) ?? 0) + (typeof v === 'number' ? v : 0));
      }
      data = raw.map(([x, y, v]) => {
        const sum = rowSums.get(y) || 1;
        return [x, y, Number(((v / sum) * 100).toFixed(1))];
      });
    }
    const maxVal = Math.max(1, ...data.map((d) => (typeof d[2] === 'number' ? d[2] : 0)));
    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, position: 'top' },
      grid: { top: 16, right: 20, bottom: 44, left: 68, containLabel: true },
      xAxis: { type: 'category', name: 'Predicted', data: categories, axisLabel: AXIS_LABEL },
      yAxis: {
        type: 'category',
        name: 'Actual',
        data: props.yCategories ?? categories,
        axisLabel: AXIS_LABEL,
      },
      visualMap: {
        min: 0,
        max: ctrl.normalize ? 100 : maxVal,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        textStyle: AXIS_LABEL,
        inRange: { color: ['#0f172a', '#0284c7', '#38bdf8'] },
      },
      series: [
        {
          name: seriesList[0]?.name ?? 'Confusion Matrix',
          type: 'heatmap',
          data,
          label: {
            show: true,
            color: '#f8fafc',
            fontSize: 11,
            formatter: ctrl.normalize ? '{@[2]}%' : '{@[2]}',
          },
        },
      ],
    };
  }

  if (kind === 'feature_importance') {
    const first = seriesList[0];
    const pairs = (first?.data ?? []).map((val, idx) => ({
      name: categories[idx] ?? `F${idx + 1}`,
      value: typeof val === 'number' ? val : 0,
    }));
    pairs.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const sliced = ctrl.topK ? pairs.slice(0, Math.max(1, Math.round(ctrl.topK))) : pairs;
    const ordered = [...sliced].reverse();

    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { top: 12, right: 24, bottom: 24, left: 100, containLabel: true },
      xAxis: { type: 'value', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      yAxis: { type: 'category', data: ordered.map((p) => p.name), axisLabel: AXIS_LABEL },
      series: [
        {
          name: first?.name ?? 'Importance',
          type: 'bar',
          barMaxWidth: 22,
          data: ordered.map((p) => ({
            value: p.value,
            itemStyle: {
              color: p.value >= 0 ? '#34d399' : '#fb7185',
              borderRadius: p.value >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4],
            },
          })),
        },
      ],
    };
  }

  if (kind === 'roc_curve' || kind === 'pr_curve' || kind === 'calibration' || kind === 'lift_gain') {
    const isRocOrCal = kind === 'roc_curve' || kind === 'calibration';
    const xName =
      kind === 'roc_curve'
        ? 'FPR'
        : kind === 'pr_curve'
          ? 'Recall'
          : kind === 'calibration'
            ? 'Mean Predicted Prob'
            : 'Sample Fraction';
    const yName =
      kind === 'roc_curve'
        ? 'TPR'
        : kind === 'pr_curve'
          ? 'Precision'
          : kind === 'calibration'
            ? 'Fraction of Positives'
            : 'Cumulative Gain';

    const baselineSeries = {
      name: 'Baseline',
      type: 'line' as const,
      silent: true,
      showSymbol: false,
      lineStyle: { color: 'rgba(255,255,255,0.28)', type: 'dashed' as const, width: 1.5 },
      data: isRocOrCal || kind === 'lift_gain' ? [[0, 0], [1, 1]] : [[0, 0.5], [1, 0.5]],
    };

    return {
      backgroundColor: 'transparent',
      color: PALETTE,
      tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
      legend: { bottom: 0, textStyle: AXIS_LABEL },
      grid: { top: 20, right: 20, bottom: 42, left: 52, containLabel: true },
      xAxis: { type: 'value', name: xName, min: 0, max: 1, splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      yAxis: { type: 'value', name: yName, min: 0, max: 1, splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      series: [
        ...seriesList.map((s, idx) => ({
          name: s.name,
          type: 'line' as const,
          smooth: 0.15,
          showSymbol: kind === 'calibration',
          symbolSize: 6,
          lineStyle: { width: 2, color: s.color ?? PALETTE[idx % PALETTE.length] },
          itemStyle: { color: s.color ?? PALETTE[idx % PALETTE.length] },
          data: s.data as Array<[number, number]>,
        })),
        baselineSeries,
      ],
    };
  }

  if (kind === 'residuals' || kind === 'qq_plot') {
    const allPts = seriesList.flatMap((s) =>
      (s.data as Array<[number, number]>).filter((p) => Array.isArray(p) && p.length >= 2),
    );
    const xs = allPts.map((p) => p[0]);
    const minX = xs.length ? Math.min(...xs) : 0;
    const maxX = xs.length ? Math.max(...xs) : 1;

    return {
      backgroundColor: 'transparent',
      color: PALETTE,
      tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
      legend: seriesList.length > 1 ? { bottom: 0, textStyle: AXIS_LABEL } : undefined,
      grid: { top: 20, right: 20, bottom: 36, left: 52, containLabel: true },
      xAxis: {
        type: 'value',
        name: kind === 'qq_plot' ? 'Theoretical Quantiles' : 'Predicted',
        splitLine: SPLIT_LINE,
        axisLabel: AXIS_LABEL,
      },
      yAxis: {
        type: 'value',
        name: kind === 'qq_plot' ? 'Sample Quantiles' : 'Actual / Residual',
        splitLine: SPLIT_LINE,
        axisLabel: AXIS_LABEL,
      },
      series: [
        ...seriesList.map((s, idx) => ({
          name: s.name,
          type: 'scatter' as const,
          symbolSize: 7,
          itemStyle: { color: s.color ?? PALETTE[idx % PALETTE.length], opacity: 0.85 },
          data: s.data as Array<[number, number]>,
        })),
        {
          name: 'Reference',
          type: 'line' as const,
          silent: true,
          showSymbol: false,
          lineStyle: { color: 'rgba(251, 191, 36, 0.55)', type: 'dashed' as const, width: 1.5 },
          data: [[minX, minX], [maxX, maxX]],
        },
      ],
    };
  }

  if (kind === 'box_plot') {
    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
      grid: { top: 20, right: 20, bottom: 32, left: 52, containLabel: true },
      xAxis: { type: 'category', data: categories, axisLabel: AXIS_LABEL },
      yAxis: {
        type: ctrl.logScale ? 'log' : 'value',
        splitLine: SPLIT_LINE,
        axisLabel: AXIS_LABEL,
      },
      series: seriesList.map((s, idx) => ({
        name: s.name,
        type: 'boxplot' as const,
        itemStyle: {
          color: 'rgba(56, 189, 248, 0.2)',
          borderColor: s.color ?? PALETTE[idx % PALETTE.length],
          borderWidth: 1.5,
        },
        data: s.data as Array<[number, number, number, number, number]>,
      })),
    };
  }

  if (kind === 'distribution') {
    return {
      backgroundColor: 'transparent',
      color: PALETTE,
      tooltip: { ...BASE_TOOLTIP, trigger: 'axis' },
      legend: seriesList.length > 1 ? { bottom: 0, textStyle: AXIS_LABEL } : undefined,
      grid: { top: 20, right: 16, bottom: 36, left: 48, containLabel: true },
      xAxis: { type: 'category', data: categories, axisLabel: AXIS_LABEL },
      yAxis: { type: 'value', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      series: seriesList.map((s, idx) => ({
        name: s.name,
        type: idx === 0 ? ('bar' as const) : ('line' as const),
        smooth: idx > 0 ? 0.35 : undefined,
        showSymbol: false,
        itemStyle: { color: s.color ?? PALETTE[idx % PALETTE.length], opacity: idx === 0 ? 0.72 : 1 },
        data: s.data as Array<number | null>,
      })),
    };
  }

  // `learning_curve` & `threshold_sweep`
  const markLine =
    ctrl.threshold !== undefined
      ? {
          silent: true,
          symbol: 'none',
          lineStyle: { color: '#fbbf24', type: 'dashed' as const, width: 1.5 },
          data: [{ xAxis: String(ctrl.threshold) }],
        }
      : undefined;

  return {
    backgroundColor: 'transparent',
    color: PALETTE,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis' },
    legend: { bottom: 0, textStyle: AXIS_LABEL },
    grid: { top: 20, right: 16, bottom: 36, left: 48, containLabel: true },
    xAxis: { type: 'category', data: categories, axisLabel: AXIS_LABEL },
    yAxis: {
      type: ctrl.logScale ? 'log' : 'value',
      splitLine: SPLIT_LINE,
      axisLabel: AXIS_LABEL,
    },
    series: seriesList.map((s, idx) => ({
      name: s.name,
      type: 'line' as const,
      smooth: 0.2,
      showSymbol: false,
      lineStyle: { width: 2, color: s.color ?? PALETTE[idx % PALETTE.length] },
      itemStyle: { color: s.color ?? PALETTE[idx % PALETTE.length] },
      data: s.data as Array<number | null>,
      markLine: idx === 0 ? markLine : undefined,
    })),
  };
}
