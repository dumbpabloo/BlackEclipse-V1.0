// The ONE ECharts entry for the SPA.
//
// Importing the full `echarts` package pulls every chart type, component and
// renderer into one ~1.1 MB shared chunk. Register only what Eclipse renders
// (line/bar/pie/scatter/candlestick/heatmap/treemap/map/graph/lines) plus the
// components those options use, on top of `echarts/core` and the canvas
// renderer. Every call site imports this module instead of `echarts`.
import * as echarts from 'echarts/core';
import {
  BarChart,
  CandlestickChart,
  EffectScatterChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  LinesChart,
  MapChart,
  PieChart,
  ScatterChart,
  TreemapChart,
} from 'echarts/charts';
import {
  AxisPointerComponent,
  AriaComponent,
  BrushComponent,
  CalendarComponent,
  DataZoomComponent,
  DatasetComponent,
  GeoComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  ParallelComponent,
  PolarComponent,
  RadarComponent,
  SingleAxisComponent,
  TimelineComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  TransformComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  LineChart,
  BarChart,
  PieChart,
  ScatterChart,
  EffectScatterChart,
  CandlestickChart,
  HeatmapChart,
  TreemapChart,
  MapChart,
  GraphChart,
  LinesChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  GeoComponent,
  TitleComponent,
  MarkPointComponent,
  MarkLineComponent,
  MarkAreaComponent,
  DatasetComponent,
  TransformComponent,
  AxisPointerComponent,
  GraphicComponent,
  AriaComponent,
  ToolboxComponent,
  RadarComponent,
  PolarComponent,
  ParallelComponent,
  SingleAxisComponent,
  CalendarComponent,
  TimelineComponent,
  BrushComponent,
  CanvasRenderer,
]);

export * from 'echarts/core';

// Type-only aliases so callers can keep `echarts.EChartsOption`,
// `echarts.SeriesOption` and `echarts.ECharts` in type positions. These are
// erased at build time and pull no runtime code from the full package.
import type {
  ECharts as FullECharts,
  EChartsOption as FullEChartsOption,
  SeriesOption as FullSeriesOption,
} from 'echarts';

export type ECharts = FullECharts;
export type EChartsOption = FullEChartsOption;
export type SeriesOption = FullSeriesOption;
