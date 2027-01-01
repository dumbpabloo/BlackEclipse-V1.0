import { describe, expect, it } from 'vitest';
import { computeRiskMetrics } from './risk';

function closesFromReturns(start: number, returns: number[]): number[] {
  const out = [start];
  for (const r of returns) out.push(out[out.length - 1] * (1 + r));
  return out;
}

function dates(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
}

describe('computeRiskMetrics OLS regression fields', () => {
  it('recovers beta=2, an exact intercept, alpha and zero residual risk on synthetic data', () => {
    const benchReturns = [0.01, -0.02, 0.03, -0.01, 0.015, -0.005];
    const portReturns = benchReturns.map((b) => 0.001 + 2 * b);
    const benchCloses = closesFromReturns(100, benchReturns);
    const portCloses = closesFromReturns(100, portReturns);
    const risk = computeRiskMetrics(
      [{ symbol: 'PORT', weight: 100 }],
      { PORT: portCloses },
      { PORT: dates(portCloses.length) },
      benchCloses,
    );
    const rfDaily = 0.04 / 252;
    expect(risk.beta).toBeCloseTo(2, 6);
    expect(risk.observations).toBe(benchReturns.length);
    // alpha daily = (meanP - rf) - beta * (meanB - rf) = 0.001 + rf
    expect(risk.alpha).toBeCloseTo((0.001 + rfDaily) * 252 * 100, 5);
    expect(risk.residualVol).toBeCloseTo(0, 5);
    expect(risk.rSquared).toBeCloseTo(100, 5);
  });

  it('reports beta=1, zero alpha and residual vol for identical series', () => {
    const returns = [0.02, -0.01, 0.03, -0.02, 0.01];
    const closes = closesFromReturns(100, returns);
    const risk = computeRiskMetrics(
      [{ symbol: 'PORT', weight: 1 }],
      { PORT: closes },
      { PORT: dates(closes.length) },
      closes,
    );
    expect(risk.beta).toBeCloseTo(1, 6);
    expect(risk.alpha).toBeCloseTo(0, 5);
    expect(risk.residualVol).toBeCloseTo(0, 5);
    expect(risk.rSquared).toBeCloseTo(100, 5);
  });

  it('leaves regression fields null when the benchmark has zero variance', () => {
    const bench = [100, 100, 100, 100, 100];
    const port = [100, 102, 101, 105, 104];
    const risk = computeRiskMetrics(
      [{ symbol: 'PORT', weight: 1 }],
      { PORT: port },
      { PORT: dates(port.length) },
      bench,
    );
    expect(risk.beta).toBeNull();
    expect(risk.alpha).toBeNull();
    expect(risk.residualVol).toBeNull();
    expect(risk.rSquared).toBeNull();
    expect(risk.observations).toBe(4);
  });

  it('requires at least 3 return observations for residual vol and R-squared', () => {
    const bench = [100, 101, 102];
    const port = [100, 101.5, 103];
    const risk = computeRiskMetrics(
      [{ symbol: 'PORT', weight: 1 }],
      { PORT: port },
      { PORT: dates(port.length) },
      bench,
    );
    expect(risk.observations).toBe(2);
    expect(risk.residualVol).toBeNull();
    expect(risk.rSquared).toBeNull();
  });

  it('returns the empty shape when no holding has usable closes', () => {
    const risk = computeRiskMetrics([{ symbol: 'X', weight: 1 }], {}, {}, []);
    expect(risk.beta).toBeNull();
    expect(risk.alpha).toBeNull();
    expect(risk.residualVol).toBeNull();
    expect(risk.rSquared).toBeNull();
    expect(risk.observations).toBe(0);
  });
});
