// Geometry for the PlanningNote narration rail (approved Soft elbow concept).
// The spine and every branch are emitted into ONE SVG path so they share one
// opaque gradient stroke: nothing overlaps at a different opacity and the
// first/last branch always meet the spine exactly at its own junction point.

export const PLANNING_RAIL_X = 12;
const CURVE = 8;
const BRANCH_REACH = 22;

export interface PlanningRailGeometry {
  /** One SVG path containing the spine and all branches (for the glow stroke). */
  d: string;
  /** Neutral root/spine only, so the long line can be slightly heavier. */
  spine: string;
  /** Neutral branch paths only. */
  branches: string;
  /** Gradient stop (0..1) where the neutral rail starts warming toward brand. */
  gradStart: number;
  /** Gradient stop (0..1) where the last branch is fully brand color. */
  limeOffset: number;
  /**
   * Physical length (px) of the accent ramp span. Its painted portion is 4/9
   * of this, sized from the branch pitch so the band lights one branch.
   */
  cycle: number;
}

const n = (value: number) => Math.round(value * 100) / 100;

/** `centers` are the first-line vertical centers of each visible step. */
export function buildPlanningRail(centers: number[], height: number): PlanningRailGeometry | null {
  const valid = centers.filter((value) => Number.isFinite(value));
  if (valid.length === 0 || !Number.isFinite(height) || height <= 0) return null;

  const x = PLANNING_RAIL_X;
  const branches = valid
    .map((center) => ` M ${x} ${n(center - CURVE)} Q ${x} ${n(center)} ${n(x + CURVE)} ${n(center)} L ${n(x + BRANCH_REACH)} ${n(center)}`)
    .join('');
  const spineTop = valid[0] - CURVE;
  const spineBottom = valid[valid.length - 1] - CURVE;
  const spine = `M ${x} ${n(spineTop)} L ${x} ${n(spineBottom)}`;
  const lastCenter = valid[valid.length - 1];

  // Always ONE continuous rail with ONE traveling band: small, medium and big
  // plans share the same single-glow look (no repeated cycles or gaps). The band
  // stays narrower than one branch pitch so it lights one branch as it passes.
  const pitches = valid
    .slice(1)
    .map((center, i) => center - valid[i])
    .filter((gap) => gap > 0);
  pitches.sort((a, b) => a - b);
  const pitch = pitches.length > 0 ? pitches[Math.floor(pitches.length / 2)] : 28;
  const paintedFraction = 4 / 9;
  const cycle = Math.max(48, (pitch * 0.85) / paintedFraction);

  return {
    d: `${spine}${branches}`,
    spine,
    branches,
    gradStart: Math.max(0, Math.min(1, (lastCenter - 78) / height)),
    limeOffset: Math.min(0.999, lastCenter / height),
    cycle,
  };
}
