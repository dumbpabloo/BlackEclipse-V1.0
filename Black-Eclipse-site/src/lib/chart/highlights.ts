// ── Per-bar highlights for the live financial chart ───────────────────────────
//
// Pure, framework-free helpers shared by the Eclipse chart provider and its
// tests. A `financial_chart` block may name bars to recolour by `index` or by
// `time` (a bar's date/category label, or an epoch-ms timestamp). Matching is
// deterministic and never invents a bar: a highlight that points nowhere is
// skipped, and non-highlighted bars keep the exact tuple/colour they had.

import type { ChartBarHighlight, ChartType, PriceBar } from './types';

export interface CandleHighlightStyle {
  color: string;
  color0: string;
  borderColor: string;
  borderColor0: string;
  borderWidth: number;
}

/** An ECharts candlestick datum: the raw [open, close, low, high] tuple, or a
 *  highlighted item carrying the same tuple plus its per-bar style. */
export type CandleDatum =
  | number[]
  | { value: number[]; itemStyle: CandleHighlightStyle };

/** Resolve a highlight to a 0-based bar index, or null when it matches none. */
export function resolveHighlightIndex(
  highlight: ChartBarHighlight,
  bars: PriceBar[],
  labels?: string[],
): number | null {
  if (bars.length === 0) return null;
  if (typeof highlight.index === 'number' && Number.isInteger(highlight.index)) {
    const index = highlight.index;
    return index >= 0 && index < bars.length ? index : null;
  }
  const time = highlight.time;
  if (time === undefined) return null;

  const text = String(time).trim();
  if (!text) return null;

  // Exact label / date match first (the chart's own displayed labels win).
  for (let i = 0; i < bars.length; i += 1) {
    if (labels?.[i] === text || bars[i].date === text) return i;
  }

  if (typeof time === 'number' && Number.isFinite(time)) {
    for (let i = 0; i < bars.length; i += 1) {
      const bar = bars[i];
      const stamp = bar.time ?? Date.parse(`${bar.date}T00:00:00Z`);
      if (Number.isFinite(stamp) && stamp === time) return i;
    }
    return null;
  }

  // An ISO timestamp (e.g. `2026-11-03T00:00:00Z`) matches a daily bar by date,
  // but only when that date is unambiguous in the series (intraday bars share it).
  const parsed = Date.parse(text);
  if (Number.isFinite(parsed)) {
    const day = new Date(parsed).toISOString().slice(0, 10);
    const matches: number[] = [];
    for (let i = 0; i < bars.length; i += 1) {
      if (bars[i].date === day) matches.push(i);
    }
    if (matches.length === 1) return matches[0];
  }

  return null;
}

/**
 * Apply per-bar highlights to the ECharts candlestick data (tuple order is
 * ECharts' own `[open, close, low, high]`). Non-highlighted bars are returned
 * as the same plain tuples the provider built before highlights existed, so a
 * block that omits `highlights` behaves exactly as today.
 */
export function applyCandleHighlights(
  candleData: number[][],
  highlights: ChartBarHighlight[] | undefined,
  bars: PriceBar[],
  labels?: string[],
  chartType: ChartType = 'candlestick',
): CandleDatum[] {
  if (!highlights || highlights.length === 0) return candleData.map((tuple) => tuple);

  const byIndex = new Map<number, ChartBarHighlight>();
  for (const highlight of highlights) {
    const index = resolveHighlightIndex(highlight, bars, labels);
    if (index != null) byIndex.set(index, highlight);
  }
  if (byIndex.size === 0) return candleData.map((tuple) => tuple);

  return candleData.map((tuple, index) => {
    const highlight = byIndex.get(index);
    if (!highlight) return tuple;
    const border = highlight.borderColor ?? highlight.color;
    const hollow = chartType === 'ohlc';
    const style: CandleHighlightStyle = {
      color: hollow ? 'transparent' : highlight.color,
      color0: hollow ? 'transparent' : highlight.color,
      borderColor: border,
      borderColor0: border,
      borderWidth: highlight.borderColor ? 1.5 : 1,
    };
    return { value: tuple, itemStyle: style };
  });
}
