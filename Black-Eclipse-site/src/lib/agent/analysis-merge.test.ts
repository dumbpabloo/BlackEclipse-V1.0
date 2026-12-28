import { describe, expect, it } from 'vitest';
import { mergeAnalysisResult } from './analysis-merge';

describe('mergeAnalysisResult', () => {
  it('keeps earlier figures, artifacts and captured payloads across analysis calls', () => {
    const first = {
      status: 'ok',
      outputs: { a: 1, __plotly_figures__: [{ data: [{ x: [1] }] }] },
      artifacts: [{ name: 'one.png', sha256: 'a', mediaType: 'image/png' }],
      figures: [{ kind: 'plotly', format: 'plotly', origin: 'plotly', artifact: null }],
    };
    const second = {
      status: 'ok',
      outputs: { b: 2, __plotly_figures__: [{ data: [{ x: [2] }] }] },
      artifacts: [{ name: 'two.png', sha256: 'b', mediaType: 'image/png' }],
      figures: [
        { kind: 'image', format: 'png', origin: 'matplotlib', artifact: 'two.png', sha256: 'b' },
      ],
    };
    const merged = mergeAnalysisResult(first, second) as typeof first;
    const outputs = merged.outputs as Record<string, unknown>;
    expect(outputs.a).toBe(1);
    expect(outputs.b).toBe(2);
    expect(outputs.__plotly_figures__).toHaveLength(2);
    expect(merged.artifacts.map((a) => a.name)).toEqual(['one.png', 'two.png']);
    expect(merged.figures).toHaveLength(2);
  });

  it('dedupes the same artifact figure and preserves non-object input fallback', () => {
    const first = {
      outputs: {},
      artifacts: [],
      figures: [{ kind: 'image', artifact: 'same.png', sha256: 'x' }],
    };
    const merged = mergeAnalysisResult(first, {
      outputs: {},
      artifacts: [],
      figures: [{ kind: 'image', artifact: 'same.png', sha256: 'x' }],
    }) as typeof first;
    expect(merged.figures).toHaveLength(1);
    expect(mergeAnalysisResult(first, null)).toBeNull();
    expect(mergeAnalysisResult(null, { status: 'ok' })).toEqual({ status: 'ok' });
  });

  it('preserves earlier plotly figures when a later run emits an empty array', () => {
    const first = {
      status: 'ok',
      outputs: { __plotly_figures__: [{ data: [{ x: [1] }] }] },
      artifacts: [],
      figures: [{ kind: 'plotly', format: 'plotly', origin: 'plotly', artifact: null }],
    };
    const second = {
      status: 'ok',
      outputs: { __plotly_figures__: [] },
      artifacts: [],
      figures: [],
    };
    const merged = mergeAnalysisResult(first, second) as typeof first;
    expect(merged.outputs.__plotly_figures__).toHaveLength(1);
    expect(merged.figures).toHaveLength(1);
  });
});
