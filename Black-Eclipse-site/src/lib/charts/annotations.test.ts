import { describe, expect, it } from 'vitest';
import {
  annotationMarkLabel,
  annotationProvenance,
  applyChartMarks,
  hasChartMarks,
  toChartMarks,
  type ChartAnnotation,
} from './annotations';

function annotation(overrides: Partial<ChartAnnotation>): ChartAnnotation {
  return {
    id: 'ann_1',
    symbol: 'AAPL',
    timeframe: '1D',
    kind: 'line',
    payload: { price: 200 },
    label: 'Resistance',
    note: '',
    source: '10-K',
    isOpinion: false,
    createdAt: '2026-11-29T00:00:00Z',
    ...overrides,
  };
}

const DATES = ['2026-11-24', '2026-11-25', '2026-11-26'];

describe('chart annotation marks', () => {
  it('maps a line, a zone and an on-axis marker', () => {
    const marks = toChartMarks([
      annotation({}),
      annotation({ id: 'ann_2', kind: 'zone', payload: { low: 180, high: 190 }, label: 'Support' }),
      annotation({ id: 'ann_3', kind: 'marker', payload: { price: 195, time: '2026-11-25' }, label: 'Earnings' }),
    ], DATES);
    expect(marks.markLine.data).toHaveLength(1);
    expect(marks.markLine.data[0]).toMatchObject({ yAxis: 200, name: 'Resistance' });
    expect(marks.markArea.data).toHaveLength(1);
    expect(marks.markArea.data[0][0]).toMatchObject({ yAxis: 180 });
    expect(marks.markPoint.data[0]).toMatchObject({ coord: [1, 195], name: 'Earnings' });
    expect(hasChartMarks(marks)).toBe(true);
  });

  it('drops a marker whose time is off the visible axis instead of guessing', () => {
    const marks = toChartMarks([
      annotation({ kind: 'marker', payload: { price: 195, time: '2025-01-02' } }),
    ], DATES);
    expect(marks.markPoint.data).toEqual([]);
    expect(hasChartMarks(marks)).toBe(false);
  });

  it('ignores malformed annotations rather than drawing nonsense', () => {
    const marks = toChartMarks([
      annotation({ kind: 'line', payload: {} }),
      annotation({ kind: 'zone', payload: { low: 1 } }),
      annotation({ kind: 'marker', payload: {} }),
    ], DATES);
    expect(hasChartMarks(marks)).toBe(false);
  });

  it('merges marks into the price series only', () => {
    const option = { series: [{ name: 'Close', data: [1, 2, 3] }, { name: 'Volume', data: [4, 5, 6] }] };
    const marks = toChartMarks([annotation({})], DATES);
    const next = applyChartMarks(option, marks) as typeof option & { series: Array<Record<string, unknown>> };
    expect(next.series[0]).toHaveProperty('markLine');
    expect(next.series[1]).not.toHaveProperty('markLine');
    expect(next.series[1]).toMatchObject({ name: 'Volume', data: [4, 5, 6] });
  });

  it('leaves the option untouched when there are no marks', () => {
    const option = { series: [{ name: 'Close', data: [] }] };
    expect(applyChartMarks(option, toChartMarks([], DATES))).toBe(option);
  });

  it('shows an annotation comment count on its mark label', () => {
    expect(annotationMarkLabel(annotation({}))).toBe('Resistance');
    expect(annotationMarkLabel(annotation({ commentCount: 2 }))).toBe('Resistance ? 2');
    const marks = toChartMarks([annotation({ commentCount: 3 })], DATES);
    expect(marks.markLine.data[0].label).toMatchObject({ formatter: 'Resistance ? 3' });
  });

  it('always names a provenance: the source or an explicit opinion', () => {
    expect(annotationProvenance(annotation({ source: 'SEC filing' }))).toBe('SEC filing');
    expect(annotationProvenance(annotation({ source: '', isOpinion: true }))).toBe('Eclipse opinion');
    expect(annotationProvenance(annotation({ source: '', isOpinion: false }))).toBe('Unavailable');
  });
});
