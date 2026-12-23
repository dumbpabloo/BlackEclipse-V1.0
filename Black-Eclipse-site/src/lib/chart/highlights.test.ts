import { describe, it, expect } from 'vitest';
import { applyCandleHighlights, resolveHighlightIndex } from './highlights';
import type { ChartBarHighlight, PriceBar } from './types';

/** ECharts candlestick tuple: [open, close, low, high]. */
function candleTuple(bar: PriceBar): number[] {
  const open = bar.open ?? bar.close;
  return [open, bar.close, bar.low ?? bar.close, bar.high ?? bar.close];
}

/** Strict 3-candle swing pivots over a daily series (the definition under test:
 *  middle bar's high exceeds both neighbours, or middle low is below both). */
function threeCandlePivots(bars: PriceBar[]): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = 1; i < bars.length - 1; i += 1) {
    const prev = bars[i - 1];
    const mid = bars[i];
    const next = bars[i + 1];
    const hi = mid.high ?? mid.close;
    if (hi > (prev.high ?? prev.close) && hi > (next.high ?? next.close)) highs.push(i);
    const lo = mid.low ?? mid.close;
    if (lo < (prev.low ?? prev.close) && lo < (next.low ?? next.close)) lows.push(i);
  }
  return { highs, lows };
}

function series60(): PriceBar[] {
  const bars: PriceBar[] = [];
  for (let i = 0; i < 60; i += 1) {
    const base = 100 + Math.sin(i * 0.9) * 10;
    const open = base + Math.sin(i * 1.7) * 1.3;
    const close = base + Math.cos(i * 1.3) * 1.7;
    const high = Math.max(open, close) + 0.4 + Math.abs(Math.sin(i * 2.1)) * 1.8;
    const low = Math.min(open, close) - 0.4 - Math.abs(Math.cos(i * 1.9)) * 1.8;
    const date = new Date(Date.UTC(2026, 7, 1 + i)).toISOString().slice(0, 10);
    bars.push({ date, open, high, low, close, volume: 1_000 + i });
  }
  return bars;
}

describe('financial chart per-bar highlights', () => {
  it('colours every 3-candle swing pivot on a 60-bar daily series and leaves the rest untouched', () => {
    const bars = series60();
    const labels = bars.map((b) => b.date);
    const candles = bars.map(candleTuple);
    const { highs, lows } = threeCandlePivots(bars);
    expect(highs.length).toBeGreaterThan(0);
    expect(lows.length).toBeGreaterThan(0);
    expect(new Set([...highs, ...lows]).size).toBeGreaterThan(4);

    const highlights: ChartBarHighlight[] = [
      ...highs.map((index) => ({ index, color: '#ffffff', borderColor: '#0f172a', label: 'swing high' })),
      ...lows.map((index) => ({ index, color: '#fbbf24', label: 'swing low' })),
    ];
    const out = applyCandleHighlights(candles, highlights, bars, labels);
    expect(out).toHaveLength(60);

    const pivotSet = new Set([...highs, ...lows]);
    for (let i = 0; i < bars.length; i += 1) {
      const item = out[i];
      if (!pivotSet.has(i)) {
        expect(Array.isArray(item)).toBe(true);
        expect(item).toEqual(candles[i]);
        continue;
      }
      expect(Array.isArray(item)).toBe(false);
      const styled = item as { value: number[]; itemStyle: { color: string; color0: string; borderColor: string; borderColor0: string; borderWidth: number } };
      expect(styled.value).toEqual(candles[i]);
      if (highs.includes(i)) {
        expect(styled.itemStyle.color).toBe('#ffffff');
        expect(styled.itemStyle.color0).toBe('#ffffff');
        expect(styled.itemStyle.borderColor).toBe('#0f172a');
        expect(styled.itemStyle.borderColor0).toBe('#0f172a');
      } else {
        expect(styled.itemStyle.color).toBe('#fbbf24');
        expect(styled.itemStyle.color0).toBe('#fbbf24');
        expect(styled.itemStyle.borderColor).toBe('#fbbf24');
      }
    }

    // Bullish and bearish pivots both receive the requested highlight colour.
    const bullishPivot = lows.find((i) => bars[i].close >= (bars[i].open ?? bars[i].close));
    const bearishPivot = lows.find((i) => bars[i].close < (bars[i].open ?? bars[i].close));
    if (bullishPivot != null) {
      const item = out[bullishPivot] as { itemStyle: { color: string; borderWidth: number } };
      expect(item.itemStyle.color).toBe('#fbbf24');
      expect(item.itemStyle.borderWidth).toBe(1);
    }
    if (bearishPivot != null) {
      const item = out[bearishPivot] as { itemStyle: { color: string; borderWidth: number } };
      expect(item.itemStyle.color).toBe('#fbbf24');
      expect(item.itemStyle.borderWidth).toBe(1);
    }
  });

  it('matches highlights by date label, ISO timestamp or epoch ms and skips unmatched bars', () => {
    const bars = series60();
    const first = bars[3].date;
    const epoch = Date.parse(`${bars[5].date}T00:00:00Z`);
    const candles = bars.map(candleTuple);

    expect(resolveHighlightIndex({ time: first, color: '#fff' }, bars)).toBe(3);
    expect(resolveHighlightIndex({ time: `${first}T00:00:00Z`, color: '#fff' }, bars)).toBe(3);
    expect(resolveHighlightIndex({ time: epoch, color: '#fff' }, bars)).toBe(5);
    expect(resolveHighlightIndex({ index: 999, color: '#fff' }, bars)).toBeNull();
    expect(resolveHighlightIndex({ time: 'not-a-date', color: '#fff' }, bars)).toBeNull();

    const out = applyCandleHighlights(
      candles,
      [
        { time: first, color: '#ffffff' },
        { time: '1999-01-01', color: '#ffffff' },
      ],
      bars,
    );
    expect(Array.isArray(out[3])).toBe(false);
    expect((out[4] as unknown[]).length).toBe(4);
  });

  it('returns the original tuples unchanged when no highlights are supplied', () => {
    const bars = series60();
    const candles = bars.map(candleTuple);
    expect(applyCandleHighlights(candles, undefined, bars)).toEqual(candles);
    expect(applyCandleHighlights(candles, [], bars)).toEqual(candles);
  });

  it('keeps OHLC highlights outlined (hollow body) with a visible border', () => {
    const bars = series60();
    const candles = bars.map(candleTuple);
    const out = applyCandleHighlights(
      candles,
      [{ index: 2, color: '#ffffff', borderColor: '#111827' }],
      bars,
      undefined,
      'ohlc',
    );
    const item = out[2] as { itemStyle: { color: string; borderColor: string; borderWidth: number } };
    expect(item.itemStyle.color).toBe('transparent');
    expect(item.itemStyle.borderColor).toBe('#111827');
    expect(item.itemStyle.borderWidth).toBe(1.5);
  });
});
