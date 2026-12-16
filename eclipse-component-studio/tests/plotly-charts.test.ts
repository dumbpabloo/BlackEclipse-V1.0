import { describe, expect, it } from 'vitest';
import { PLOTLY_CHART_DEFINITIONS } from '../shared/plotly-charts';
import { scenePlotlyFigure } from '../preview/shims/harness-charts';

describe('135 Plotly chart recipes', () => {
  it('defines every recipe with a scenario and a non-empty scene fixture', () => {
    expect(PLOTLY_CHART_DEFINITIONS).toHaveLength(135);
    expect(new Set(PLOTLY_CHART_DEFINITIONS.map((entry) => entry.figure)).size).toBe(135);
    expect(new Set(PLOTLY_CHART_DEFINITIONS.map((entry) => entry.scenarioId)).size).toBe(135);
    for (const entry of PLOTLY_CHART_DEFINITIONS) {
      expect(entry.scenarioId).toBe(`plotly/charts/${entry.figure}`);
      expect(entry.panels.length).toBeGreaterThan(0);
      const figure = scenePlotlyFigure({ kind: 'scene', panels: entry.panels as unknown as Array<Record<string, unknown>>, title: entry.title });
      expect(figure.data.length, entry.figure).toBeGreaterThan(0);
      expect(Object.keys(figure.layout).length, entry.figure).toBeGreaterThan(0);
    }
  });
});
