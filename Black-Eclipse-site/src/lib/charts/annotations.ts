// ─── Chart annotations → ECharts marks (W22) ─────────────────────────────────
// The store is UI-agnostic; this module is the ONE mapping from a stored
// annotation to the markLine / markArea / markPoint the price chart renders.
// A marker whose time is not on the visible axis is DROPPED, not guessed.

export type AnnotationKind = 'line' | 'zone' | 'marker';

export interface ChartAnnotation {
  id: string;
  symbol: string;
  timeframe: string;
  kind: AnnotationKind;
  payload: { price?: number; low?: number; high?: number; time?: string };
  label: string;
  note: string;
  source: string;
  isOpinion: boolean;
  /** Annotation-level comments (W22); shown on the mark label. */
  commentCount?: number;
  createdAt: string;
}

export interface ChartMarks {
  markLine: { silent: boolean; symbol: 'none'; data: Array<Record<string, unknown>> };
  markArea: { silent: boolean; data: Array<Array<Record<string, unknown>>> };
  markPoint: { symbolSize: number; data: Array<Record<string, unknown>> };
}

const LINE_COLOR = '#f59e0b';
const ZONE_COLOR = 'rgba(245,158,11,0.14)';
const MARKER_COLOR = '#38bdf8';

/** A source citation, or the explicit opinion label. Never an empty string. */
/** Label plus a comment count, so a mark shows that a discussion exists. */
export function annotationMarkLabel(annotation: ChartAnnotation): string {
  const count = Number(annotation.commentCount ?? 0);
  return count > 0 ? `${annotation.label} ? ${count}` : annotation.label;
}

export function annotationProvenance(annotation: ChartAnnotation): string {
  if (annotation.source) return annotation.source;
  return annotation.isOpinion ? 'Eclipse opinion' : 'Unavailable';
}

export function toChartMarks(
  annotations: ChartAnnotation[],
  dates: string[],
): ChartMarks {
  const lineData: Array<Record<string, unknown>> = [];
  const areaData: Array<Array<Record<string, unknown>>> = [];
  const pointData: Array<Record<string, unknown>> = [];
  const index = new Map(dates.map((date, i) => [date, i]));

  for (const annotation of annotations) {
    if (annotation.kind === 'line' && typeof annotation.payload.price === 'number') {
      lineData.push({
        yAxis: annotation.payload.price,
        name: annotation.label,
        lineStyle: { color: LINE_COLOR, type: 'dashed', width: 1.2 },
        label: {
          show: true,
          position: 'insideEndTop',
          formatter: annotationMarkLabel(annotation),
          color: LINE_COLOR,
          fontSize: 9,
          backgroundColor: 'rgba(10,10,12,0.65)',
          padding: [2, 4],
          borderRadius: 4,
        },
      });
    } else if (
      annotation.kind === 'zone'
      && typeof annotation.payload.low === 'number'
      && typeof annotation.payload.high === 'number'
    ) {
      areaData.push([
        {
          yAxis: annotation.payload.low,
          name: annotation.label,
          itemStyle: { color: ZONE_COLOR },
          label: { show: true, formatter: annotationMarkLabel(annotation), color: LINE_COLOR, fontSize: 9 },
        },
        { yAxis: annotation.payload.high },
      ]);
    } else if (
      annotation.kind === 'marker'
      && typeof annotation.payload.price === 'number'
      && typeof annotation.payload.time === 'string'
    ) {
      const at = index.get(annotation.payload.time);
      if (at === undefined) continue; // off-axis: dropped honestly, never placed at 0
      pointData.push({
        name: annotation.label,
        coord: [at, annotation.payload.price],
        value: annotationMarkLabel(annotation),
        itemStyle: { color: MARKER_COLOR },
        label: { show: true, formatter: annotation.label, fontSize: 9, color: MARKER_COLOR },
      });
    }
  }

  return {
    markLine: { silent: true, symbol: 'none', data: lineData },
    markArea: { silent: true, data: areaData },
    markPoint: { symbolSize: 18, data: pointData },
  };
}

export function hasChartMarks(marks: ChartMarks): boolean {
  return marks.markLine.data.length > 0 || marks.markArea.data.length > 0 || marks.markPoint.data.length > 0;
}

/** Merge the marks into the FIRST (price) series of an ECharts option. */
export function applyChartMarks<T extends { series?: unknown }>(option: T, marks: ChartMarks): T {
  if (!hasChartMarks(marks)) return option;
  const series = option.series;
  if (!Array.isArray(series) || series.length === 0) return option;
  const first = series[0];
  if (!first || typeof first !== 'object') return option;
  const next = { ...(first as Record<string, unknown>) };
  if (marks.markLine.data.length) next.markLine = marks.markLine;
  if (marks.markArea.data.length) next.markArea = marks.markArea;
  if (marks.markPoint.data.length) next.markPoint = marks.markPoint;
  return { ...option, series: [next, ...series.slice(1)] };
}
