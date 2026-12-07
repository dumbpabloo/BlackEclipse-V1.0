import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateBlock } from './contract';
import { chartBlockWarning } from './chart-capabilities';
import { fetchMlFigure } from './chart-data';
import { responseBlockMeta } from './schema-meta';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockFetch(payload: unknown, ok = true, status = 200) {
  const calls: string[] = [];
  global.fetch = vi.fn(async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return calls;
}

const spec = {
  kind: 'scene',
  panels: [{ marks: [{ type: 'regression', x: [1, 2], y: [2, 4] }] }],
};

describe('a computed ML figure block', () => {
  it('is a valid chart without carrying a series', () => {
    const validated = validateBlock({
      type: 'chart',
      chartType: 'auto',
      title: 'Fit',
      ml: { runId: 'run_1', figure: 'predicted_vs_actual' },
    });
    expect(validated.diagnostic).toBeUndefined();
    expect(validated.block.type).toBe('chart');
    if (validated.block.type !== 'chart') return;
    expect(validated.block.ml?.runId).toBe('run_1');
  });

  it('is in the LIVE schema the model reads, with its runId/figure fields', () => {
    const chart = responseBlockMeta().get('chart');
    const ml = chart?.fields.find((field) => field.name === 'ml');
    expect(ml?.kind).toBe('object');
    expect(ml?.fields?.map((field) => field.name).sort()).toEqual([
      'caption',
      'figure',
      'runId',
    ]);
  });

  it('is drawable before its figure is resolved', () => {
    const validated = validateBlock({
      type: 'chart',
      chartType: 'auto',
      ml: { runId: 'run_1', figure: 'residuals' },
    });
    if (validated.block.type !== 'chart') throw new Error('not a chart');
    expect(chartBlockWarning(validated.block)).toBeNull();
  });
});

describe('fetchMlFigure', () => {
  it('resolves the run figure through the front door and caches it', async () => {
    const calls = mockFetch({
      runId: 'run_1',
      figure: { name: 'residuals', title: 'Residuals', available: true, spec },
    });
    const first = await fetchMlFigure({ runId: 'run/1', figure: 'residuals' });
    expect(first.kind).toBe('scene');
    expect(calls[0]).toBe('/api/ml/runs/run%2F1/figures/residuals');

    const second = await fetchMlFigure({ runId: 'run/1', figure: 'residuals' });
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);
  });

  it('rejects with the runtime reason when the figure is unavailable', async () => {
    mockFetch({
      runId: 'run_1',
      figure: {
        name: 'roc',
        title: 'ROC',
        available: false,
        reason: 'an ROC curve needs a binary run with stored probabilities',
      },
    });
    await expect(
      fetchMlFigure({ runId: 'run_1', figure: 'roc' }),
    ).rejects.toThrow('binary run');
  });

  it('rejects with the server message on a failed request', async () => {
    mockFetch({ detail: { message: 'run run_1 has no stored result' } }, false, 404);
    await expect(
      fetchMlFigure({ runId: 'run_1', figure: 'residuals' }),
    ).rejects.toThrow('no stored result');
  });
});
