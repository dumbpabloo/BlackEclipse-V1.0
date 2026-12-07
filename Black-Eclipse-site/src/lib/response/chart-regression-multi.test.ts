import { describe, expect, it } from 'vitest';
import { parseResponsePayload } from './contract';
import { chartBlockToSpec } from './chart-spec';
import { chartBlockWarning } from './chart-capabilities';
import type { ChartBlock } from './contract';

function chartBlockFrom(raw: Record<string, unknown>): ChartBlock {
  const parsed = parseResponsePayload({ blocks: [raw] });
  const block = parsed.blocks[0];
  if (block.type !== 'chart') throw new Error('the block is not a chart');
  return block;
}

describe('a regression with more than one series', () => {
  it('fits every series instead of silently dropping the rest', () => {
    const block = chartBlockFrom({
      type: 'chart',
      chartType: 'regression',
      categories: [1, 2, 3],
      series: [
        { name: 'Price', data: [2, 4, 6] },
        { name: 'Volume', data: [10, 9, 8] },
      ],
    });
    const plan = chartBlockToSpec(block);
    const marks = plan?.spec.panels?.[0]?.marks ?? [];
    expect(marks).toHaveLength(2);
    expect(marks[0]).toMatchObject({ type: 'regression', name: 'Price', x: [1, 2, 3] });
    expect(marks[1]).toMatchObject({ type: 'regression', name: 'Volume', x: [1, 2, 3] });
    expect(plan?.notes).toEqual([]);
  });

  it('keeps a pair series and a plain series apart', () => {
    const block = chartBlockFrom({
      type: 'chart',
      chartType: 'regression',
      series: [
        { name: 'Pairs', data: [[10, 3], [20, 5], [30, 7]] },
        { name: 'Plain', data: [[1, 2], [2, 4]] },
      ],
    });
    const marks = chartBlockToSpec(block)?.spec.panels?.[0]?.marks ?? [];
    expect(marks).toHaveLength(2);
    expect(marks[0]?.x).toEqual([10, 20, 30]);
    expect(marks[1]?.y).toEqual([2, 4]);
  });
});

describe('the drawability check for a regression mark', () => {
  it('accepts the pair form the engine splits itself', () => {
    const block = chartBlockFrom({
      type: 'chart',
      chartType: 'auto',
      panels: [
        {
          marks: [
            { type: 'regression', name: 'Fit', y: [[1, 2], [2, 4], [3, 6]] },
          ],
        },
      ],
    });
    expect(chartBlockWarning(block)).toBeNull();
  });

  it('names a mark that cannot be fitted', () => {
    const block = chartBlockFrom({
      type: 'chart',
      chartType: 'auto',
      panels: [{ marks: [{ type: 'regression', y: [[1, 2]] }] }],
    });
    expect(chartBlockWarning(block)).toContain('two numeric');
  });

  it('refuses a fit with no variation in x', () => {
    const block = chartBlockFrom({
      type: 'chart',
      chartType: 'auto',
      panels: [{ marks: [{ type: 'regression', y: [[5, 2], [5, 4], [5, 6]] }] }],
    });
    expect(chartBlockWarning(block)).toContain('variation in x');
  });

  it('refuses a label axis instead of drawing an empty cloud', () => {
    const block = chartBlockFrom({
      type: 'chart',
      chartType: 'auto',
      panels: [
        {
          marks: [
            { type: 'regression', name: 'Fit', x: ['Jan', 'Feb'], y: [2, 4] },
          ],
        },
      ],
    });
    expect(chartBlockWarning(block)).toContain('two numeric');
  });
});
