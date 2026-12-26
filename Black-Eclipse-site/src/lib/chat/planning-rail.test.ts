import { describe, expect, it } from 'vitest';

import { buildPlanningRail } from './planning-rail';

describe('buildPlanningRail', () => {
  it('joins the spine exactly to the first and last branch junctions', () => {
    const rail = buildPlanningRail([20, 44, 68], 100);
    expect(rail).not.toBeNull();
    // Spine starts where the first branch leaves the rail (20 - 8 = 12) and
    // ends where the last branch leaves it (68 - 8 = 60) — no floating branch
    // at the top and no dangling tail at the bottom.
    expect(rail!.d).toContain('M 12 12 L 12 60 M 12 12 Q 12 20 20 20 L 34 20');
    expect(rail!.d).toContain('M 12 60 Q 12 68 20 68 L 34 68');
  });

  it('sizes the gradient stops from the rail height', () => {
    const rail = buildPlanningRail([20, 44, 120], 150);
    expect(rail).not.toBeNull();
    expect(rail!.gradStart).toBeCloseTo(0.28, 4);
    expect(rail!.limeOffset).toBeCloseTo(0.8, 4);
  });

  it('returns nothing until the list has measured geometry', () => {
    expect(buildPlanningRail([], 100)).toBeNull();
    expect(buildPlanningRail([20], 0)).toBeNull();
  });

  it('sizes the accent cycle from branch pitch so only one branch glows at a time', () => {
    const centers = [20, 50, 80, 110, 140, 170, 200];
    const rail = buildPlanningRail(centers, 220);
    expect(rail).not.toBeNull();
    // Painted band is 4/9 of the cycle and must stay under one branch pitch.
    const paintedBand = rail!.cycle * (4 / 9);
    expect(paintedBand).toBeLessThan(30);
    expect(paintedBand).toBeGreaterThan(0.7 * 30);
  });

  it('keeps the same sub-pitch band for every plan size (one rail, one glow)', () => {
    const small = buildPlanningRail([20, 50, 80], 110);
    const medium = buildPlanningRail([20, 50, 80, 110, 140, 170], 190);
    const big = buildPlanningRail(
      Array.from({ length: 10 }, (_, i) => 20 + i * 30),
      310,
    );
    for (const rail of [small, medium, big]) {
      expect(rail).not.toBeNull();
      const paintedBand = rail!.cycle * (4 / 9);
      expect(paintedBand).toBeLessThan(30);
      expect(paintedBand).toBeGreaterThan(0.7 * 30);
    }
  });
});
