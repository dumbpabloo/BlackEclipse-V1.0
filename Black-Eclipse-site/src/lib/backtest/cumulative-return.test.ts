import type { LineSeriesOption } from 'echarts';
import { describe, expect, it } from 'vitest';
import {
  buildCumulativeReturnOption,
  formatTimeAxisLabel,
  hasCumulativeReturnData,
  normalizeBenchmark,
  normalizeCumulativeReturn,
} from './cumulative-return';

const curve = [
  { index: 0, ts: '2025-07-01T00:00:00Z', equity: 100_000 },
  { index: 1, ts: '2025-08-01T00:00:00Z', equity: 110_000 },
  { index: 2, ts: '2025-09-01T00:00:00Z', equity: 105_000 },
];

describe('normalizeCumulativeReturn', () => {
  it('normalizes equity to percent return from the first positive point', () => {
    const { x, values } = normalizeCumulativeReturn(curve);
    expect(x).toEqual([
      '2025-07-01T00:00:00Z',
      '2025-08-01T00:00:00Z',
      '2025-09-01T00:00:00Z',
    ]);
    expect(values[0]).toBe(0);
    expect(values[1]).toBeCloseTo(10);
    expect(values[2]).toBeCloseTo(5);
    expect(hasCumulativeReturnData(curve)).toBe(true);
  });

  it('returns no usable values for empty or non-positive equity curves', () => {
    expect(normalizeCumulativeReturn([])).toEqual({ x: [], values: [] });
    expect(hasCumulativeReturnData([])).toBe(false);
    const nonPositive = normalizeCumulativeReturn([
      { index: 0, equity: 0 },
      { index: 1, equity: -5 },
    ]);
    expect(nonPositive.values).toEqual([null, null]);
    // A leading zero is not a usable baseline; never fake a -100% drop.
    const leadingZero = normalizeCumulativeReturn([
      { index: 0, equity: 0 },
      { index: 1, equity: 100 },
    ]);
    expect(leadingZero.values).toEqual([null, null]);
    expect(hasCumulativeReturnData([{ index: 0, equity: 0 }])).toBe(false);
    expect(hasCumulativeReturnData([{ index: 0, equity: 100 }])).toBe(false);
  });

  it('keeps finite points after a missing value as gaps', () => {
    const { values } = normalizeCumulativeReturn([
      { index: 0, equity: 100 },
      { index: 1, equity: Number.NaN },
      { index: 2, equity: 120 },
    ]);
    expect(values[0]).toBe(0);
    expect(values[1]).toBeNull();
    expect(values[2]).toBeCloseTo(20);
  });
});

describe('normalizeBenchmark', () => {
  it('normalizes a timestamp-aligned benchmark', () => {
    const { x } = normalizeCumulativeReturn(curve);
    const values = normalizeBenchmark(
      curve.map((point, index) => ({ ts: point.ts, value: [100, 120, 130][index] })),
      x,
    );
    expect(values[0]).toBeCloseTo(0);
    expect(values[1]).toBeCloseTo(20);
    expect(values[2]).toBeCloseTo(30);
  });

  it('refuses to align a benchmark with mismatched timestamps or lengths', () => {
    expect(normalizeBenchmark([{ ts: '2024-01-01', value: 1 }], ['2025-07-01'])).toEqual([]);
    expect(normalizeBenchmark([{ value: 100 }], ['a', 'b', 'c'])).toEqual([]);
    expect(normalizeBenchmark(undefined, ['a'])).toEqual([]);
  });

  it('does not fabricate a -100% benchmark when its baseline is zero', () => {
    expect(normalizeBenchmark(
      [
        { value: 0 },
        { value: 100 },
      ],
      ['a', 'b'],
    )).toEqual([]);
  });
});

describe('buildCumulativeReturnOption', () => {
  it('builds one lime cumulative-return series with no fake benchmark', () => {
    const option = buildCumulativeReturnOption(curve);
    const series = option.series as LineSeriesOption[];
    expect(series).toHaveLength(1);
    expect(series[0].name).toBe('Cumulative return');
    const line = series[0].lineStyle as { color?: string };
    expect(line.color).toBe('#b4ff42');
    expect((series[0].data as number[])[1]).toBeCloseTo(10);
  });

  it('adds the dashed Buy & hold series only when benchmark points align', () => {
    const benchmark = curve.map((point, index) => ({
      ts: point.ts,
      value: [100, 120, 130][index],
    }));
    const option = buildCumulativeReturnOption(curve, benchmark);
    const series = option.series as LineSeriesOption[];
    expect(series).toHaveLength(2);
    expect(series[1].name).toBe('Buy & hold');
    const line = series[1].lineStyle as { color?: string; type?: string };
    expect(line.color).toBe('#8d9095');
    expect(line.type).toBe('dashed');
  });
});

describe('formatTimeAxisLabel', () => {
  it('formats ISO timestamps and leaves non-date indices alone', () => {
    expect(formatTimeAxisLabel('2025-07-01T00:00:00Z', 180)).toBe('Jul');
    expect(formatTimeAxisLabel('2025-07-01T00:00:00Z', 7)).toBe('Jul 1');
    expect(formatTimeAxisLabel('2025-07-01T00:00:00Z', 500)).toBe('Jul 25');
    expect(formatTimeAxisLabel('12', 180)).toBe('12');
  });
});
