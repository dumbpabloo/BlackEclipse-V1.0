// Geometry for the PlanningNote narration rail (approved Soft elbow concept).
// The spine and every branch are emitted into ONE SVG path so they share one
// opaque gradient stroke: nothing overlaps at a different opacity and the
// first/last branch always meet the spine exactly at its own junction point.

export const PLANNING_RAIL_X = 12;
const CURVE = 8;
const BRANCH_REACH = 22;

export interface PlanningRailGeometry {
  /** One SVG path containing the spine and all branches. */
  d: string;
  /** Gradient stop (0..1) where the neutral rail starts warming toward brand. */
  gradStart: number;
  /** Gradient stop (0..1) where the last branch is fully brand color. */
  limeOffset: number;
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
  const lastCenter = valid[valid.length - 1];

  return {
    d: `M ${x} ${n(spineTop)} L ${x} ${n(spineBottom)}${branches}`,
    gradStart: Math.max(0, Math.min(1, (lastCenter - 78) / height)),
    limeOffset: Math.min(0.999, lastCenter / height),
  };
}
