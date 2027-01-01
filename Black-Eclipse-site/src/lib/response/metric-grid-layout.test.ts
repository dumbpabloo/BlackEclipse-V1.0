import { describe, it, expect } from 'vitest';
import type { Metric } from './contract';
import { autoColumnCount, metricMinWidth, planMetricGrid } from './metric-grid-layout';

const metric = (label: string, value: number | string = 1, extra: Partial<Metric> = {}): Metric => ({
  label,
  value,
  ...extra,
});

const eight = (): Metric[] => [
  metric('Last 5 min', 5081.41, { prefix: '$', unit: 'USD', hint: '4 events, all short' }),
  metric('Last 60 min', 545583.58, { prefix: '$', unit: 'USD', hint: '52 events' }),
  metric('Short share of USD', 100, { unit: '%' }),
  metric('Short share of events', 98.1, { unit: '%' }),
  metric('Largest event', 256090.35, { prefix: '$', unit: 'USD' }),
  metric('Median event', 588.3, { prefix: '$', unit: 'USD' }),
  metric('90th percentile event', 7440.45, { prefix: '$', unit: 'USD' }),
  metric('Short-dominant buckets', 88.9, { unit: '%', hint: '8 of 9 active buckets' }),
];

describe('metric grid planner', () => {
  it('fits as many equal columns as the panel width allows (max 4)', () => {
    expect(autoColumnCount(280)).toBe(1);
    expect(autoColumnCount(360)).toBe(2);
    expect(autoColumnCount(681)).toBe(4);
    expect(autoColumnCount(1200)).toBe(4);
    expect(autoColumnCount(Number.NaN)).toBeGreaterThan(0);
  });

  it('renders every metric as an equal single-column-span card — no hero/long cards', () => {
    const plan = planMetricGrid({ metrics: eight(), panelWidth: 681 });
    expect(plan.mode).toBe('auto');
    expect(plan.hero).toBeNull();
    expect(plan.secondary).toBeNull();
    expect(plan.supporting).toHaveLength(8);
    expect(plan.supporting.every((card) => card.span === 1)).toBe(true);
    expect(plan.supporting.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('adapts column count to the measured width', () => {
    expect(planMetricGrid({ metrics: eight(), panelWidth: 280 }).columns).toBe(1);
    expect(planMetricGrid({ metrics: eight(), panelWidth: 520 }).columns).toBe(3);
    expect(planMetricGrid({ metrics: eight(), panelWidth: 900 }).columns).toBe(4);
  });

  it('keeps equal columns even when one metric has a very long value/label', () => {
    const long = metric('90th percentile single-day loss event, USD notional (1,000 BTC position)', '$2,671,360.00 USD', {
      hint: 'One-in-ten losing session moves a 1,000 BTC book by at least this much.',
    });
    expect(metricMinWidth(long)).toBeGreaterThan(200);
    const plan = planMetricGrid({ metrics: [long, metric('A', 1), metric('B', 2), long], panelWidth: 681 });
    expect(plan.columns).toBe(4);
    expect(plan.supporting.every((card) => card.span === 1)).toBe(true);
  });

  it('never stretches cards or hides metrics when there are odd counts', () => {
    for (const count of [1, 2, 3, 5, 7, 8]) {
      const metrics = Array.from({ length: count }, (_, i) => metric(`Metric ${i}`, i + 1));
      const plan = planMetricGrid({ metrics, panelWidth: 681 });
      expect(plan.supporting).toHaveLength(count);
      expect(plan.supporting.every((card) => card.span === 1)).toBe(true);
    }
  });

  it('respects grid/list opt-outs and column hints', () => {
    const grid = planMetricGrid({ metrics: eight(), panelWidth: 681, layout: 'grid', columns: 3 });
    expect(grid.mode).toBe('grid');
    expect(grid.columns).toBe(3);
    expect(grid.hero).toBeNull();
    expect(grid.supporting).toHaveLength(8);

    const list = planMetricGrid({ metrics: eight(), panelWidth: 681, layout: 'list' });
    expect(list.mode).toBe('list');
    expect(list.columns).toBe(1);
    expect(list.supporting).toHaveLength(8);

    const hinted = planMetricGrid({ metrics: eight(), panelWidth: 900, columns: 2 });
    expect(hinted.columns).toBe(2);
  });
});
