/**
 * Families C & D: Quantitative Finance, Risk, Portfolio Analytics,
 * Derivatives, Volatility & Market Microstructure chart option builders.
 */

import type { EChartsOption } from 'echarts';
import type { EclipseChartProps, EclipseChartSeries } from './eclipse-chart';
import { DEFAULT_ECLIPSE_CHART_THEME, type EclipseChartTheme } from './eclipse-chart-theme';

export type QuantChartKind =
  | 'equity_drawdown'
  | 'rolling_metric'
  | 'efficient_frontier'
  | 'correlation_matrix'
  | 'factor_exposure'
  | 'monte_carlo_fan'
  | 'options_payoff'
  | 'vol_surface'
  | 'orderbook_depth'
  | 'impact_curve';

export interface QuantControlState {
  threshold?: number;
  logScale: boolean;
  minAbsR?: number;
}

export function buildQuantChartOption(
  kind: QuantChartKind,
  props: EclipseChartProps,
  seriesList: EclipseChartSeries[],
  ctrl: QuantControlState,
  theme: EclipseChartTheme = DEFAULT_ECLIPSE_CHART_THEME,
): EChartsOption {
  const categories = props.categories ?? [];
  const PALETTE = theme.series;
  const BASE_TOOLTIP = {
    backgroundColor: theme.tooltipBg,
    borderColor: theme.tooltipBorder,
    textStyle: { color: theme.tooltipText, fontSize: 12 },
  };
  const AXIS_LABEL = { color: theme.axisDim, fontSize: 11 };
  const SPLIT_LINE = { lineStyle: { color: theme.grid } };

  if (kind === 'equity_drawdown') {
    const equity = seriesList[0];
    const drawdown = seriesList[1];
    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, trigger: 'axis' },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { top: 16, right: 16, left: 52, height: '52%', containLabel: true },
        { top: '72%', right: 16, left: 52, height: '20%', containLabel: true },
      ],
      xAxis: [
        { type: 'category', data: categories, axisLabel: { show: false } },
        { type: 'category', gridIndex: 1, data: categories, axisLabel: AXIS_LABEL },
      ],
      yAxis: [
        { type: ctrl.logScale ? 'log' : 'value', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
        { type: 'value', gridIndex: 1, max: 0, splitLine: SPLIT_LINE, axisLabel: { ...AXIS_LABEL, formatter: '{value}%' } },
      ],
      series: [
        {
          name: equity?.name ?? 'Equity',
          type: 'line',
          showSymbol: false,
          lineStyle: { width: 2, color: theme.series[0] ?? theme.primary },
          areaStyle: { color: theme.series[0] ?? theme.primary, opacity: 0.12 },
          data: (equity?.data ?? []) as Array<number | null>,
        },
        ...(drawdown
          ? [
              {
                name: drawdown.name || 'Drawdown',
                type: 'line' as const,
                xAxisIndex: 1,
                yAxisIndex: 1,
                showSymbol: false,
                lineStyle: { width: 1.5, color: theme.series[5] ?? theme.down },
                areaStyle: { color: theme.series[5] ?? theme.down, opacity: 0.22 },
                data: drawdown.data as Array<number | null>,
              },
            ]
          : []),
      ],
    };
  }

  if (kind === 'correlation_matrix') {
    const minAbs = ctrl.minAbsR ?? 0;
    const raw = (seriesList[0]?.data ?? []) as Array<[number, number, number]>;
    const filtered = raw.map(([x, y, v]) => [x, y, Math.abs(v) >= minAbs ? v : 0]);
    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, position: 'top' },
      grid: { top: 16, right: 20, bottom: 44, left: 64, containLabel: true },
      xAxis: { type: 'category', data: categories, axisLabel: AXIS_LABEL },
      yAxis: { type: 'category', data: props.yCategories ?? categories, axisLabel: AXIS_LABEL },
      visualMap: {
        min: -1,
        max: 1,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        textStyle: AXIS_LABEL,
        inRange: { color: theme.heatmap },
      },
      series: [
        {
          name: 'Correlation',
          type: 'heatmap',
          data: filtered,
          label: { show: true, color: theme.text, fontSize: 10 },
        },
      ],
    };
  }

  if (kind === 'factor_exposure') {
    const first = seriesList[0];
    const items = (first?.data ?? []).map((v, i) => ({
      name: categories[i] ?? `Factor ${i + 1}`,
      value: typeof v === 'number' ? v : 0,
    }));
    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { top: 12, right: 24, bottom: 24, left: 96, containLabel: true },
      xAxis: { type: 'value', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      yAxis: { type: 'category', data: items.map((i) => i.name), axisLabel: AXIS_LABEL },
      series: [
        {
          name: first?.name ?? 'Exposure',
          type: 'bar',
          barMaxWidth: 22,
          data: items.map((i) => ({
            value: i.value,
            itemStyle: {
              color: i.value >= 0 ? (theme.series[0] ?? theme.primary) : (theme.series[5] ?? theme.down),
              borderRadius: i.value >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4],
            },
          })),
        },
      ],
    };
  }

  if (kind === 'orderbook_depth') {
    const bids = seriesList[0];
    const asks = seriesList[1];
    return {
      backgroundColor: 'transparent',
      tooltip: { ...BASE_TOOLTIP, trigger: 'axis' },
      legend: { bottom: 0, textStyle: AXIS_LABEL },
      grid: { top: 20, right: 16, bottom: 36, left: 52, containLabel: true },
      xAxis: { type: 'category', data: categories, axisLabel: AXIS_LABEL },
      yAxis: { type: 'value', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      series: [
        ...(bids
          ? [
              {
                name: bids.name || 'Bids',
                type: 'line' as const,
                step: 'end' as const,
                showSymbol: false,
                lineStyle: { width: 2, color: theme.up },
                areaStyle: { color: theme.up, opacity: 0.22 },
                data: bids.data as Array<number | null>,
              },
            ]
          : []),
        ...(asks
          ? [
              {
                name: asks.name || 'Asks',
                type: 'line' as const,
                step: 'start' as const,
                showSymbol: false,
                lineStyle: { width: 2, color: theme.down },
                areaStyle: { color: theme.down, opacity: 0.22 },
                data: asks.data as Array<number | null>,
              },
            ]
          : []),
      ],
    };
  }

  if (kind === 'efficient_frontier') {
    return {
      backgroundColor: 'transparent',
      color: PALETTE,
      tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
      legend: { bottom: 0, textStyle: AXIS_LABEL },
      grid: { top: 20, right: 20, bottom: 36, left: 52, containLabel: true },
      xAxis: { type: 'value', name: 'Volatility (%)', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      yAxis: { type: 'value', name: 'Expected Return (%)', splitLine: SPLIT_LINE, axisLabel: AXIS_LABEL },
      series: seriesList.map((s, idx) => ({
        name: s.name,
        type: idx === 0 ? ('line' as const) : ('scatter' as const),
        smooth: idx === 0 ? 0.25 : undefined,
        symbolSize: idx === 0 ? 4 : 10,
        itemStyle: { color: s.color ?? PALETTE[idx % PALETTE.length] },
        data: s.data as Array<[number, number]>,
      })),
    };
  }

  // `rolling_metric`, `monte_carlo_fan`, `options_payoff`, `vol_surface`, `impact_curve`
  const zeroLine =
    kind === 'options_payoff' || kind === 'rolling_metric'
      ? {
          silent: true,
          symbol: 'none',
          lineStyle: { color: theme.reference, type: 'dashed' as const, width: 1.5 },
          data: [{ yAxis: 0 }],
        }
      : undefined;

  return {
    backgroundColor: 'transparent',
    color: PALETTE,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis' },
    legend: seriesList.length > 1 ? { bottom: 0, textStyle: AXIS_LABEL } : undefined,
    grid: { top: 20, right: 16, bottom: 36, left: 52, containLabel: true },
    xAxis: { type: 'category', data: categories, axisLabel: AXIS_LABEL },
    yAxis: {
      type: ctrl.logScale ? 'log' : 'value',
      splitLine: SPLIT_LINE,
      axisLabel: {
        ...AXIS_LABEL,
        formatter: props.unit ? `{value}${props.unit}` : undefined,
      },
    },
    series: seriesList.map((s, idx) => ({
      name: s.name,
      type: 'line' as const,
      smooth: 0.2,
      showSymbol: false,
      lineStyle: { width: kind === 'monte_carlo_fan' && idx !== 2 ? 1.2 : 2, color: s.color ?? PALETTE[idx % PALETTE.length] },
      areaStyle: kind === 'monte_carlo_fan' ? { opacity: 0.08, color: s.color ?? PALETTE[idx % PALETTE.length] } : undefined,
      data: s.data as Array<number | null>,
      markLine: idx === 0 ? zeroLine : undefined,
    })),
  };
}
