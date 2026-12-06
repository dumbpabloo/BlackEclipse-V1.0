// The archive as a lineage tree. Pure and deterministic: the panel hands in the
// states it already fetched, and this module only derives positions and the
// winning path. It never invents a score — an unmeasured state is `null`.

export interface LineageInput {
  id: string;
  parentStateId?: string | null;
  status?: string | null;
  utility?: number | null;
  visitCount?: number | null;
}

export interface LineagePoint {
  id: string;
  parentStateId: string | null;
  depth: number;
  x: number;
  y: number;
  utility: number | null;
  status: string;
  visitCount: number;
  isBest: boolean;
  onBestPath: boolean;
  dip: boolean;
}

export interface LineageEdge {
  from: string;
  to: string;
}

export interface LineageLayout {
  points: LineagePoint[];
  edges: LineageEdge[];
  roots: string[];
  bestStateId: string | null;
  bestPath: string[];
  dips: string[];
  maxDepth: number;
  width: number;
  height: number;
}

export interface LineageOptions {
  gapX?: number;
  gapY?: number;
  margin?: number;
}

const DEFAULTS = { gapX: 92, gapY: 34, margin: 24 };

function utilityOf(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function buildLineageLayout(
  nodes: readonly LineageInput[],
  options: LineageOptions = {},
): LineageLayout {
  const { gapX, gapY, margin } = { ...DEFAULTS, ...options };
  const byId = new Map<string, LineageInput>();
  for (const node of nodes) {
    if (node?.id) byId.set(node.id, node);
  }

  const depths = new Map<string, number>();
  const depthOf = (id: string, seen: ReadonlySet<string>): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    const parent = byId.get(id)?.parentStateId ?? null;
    if (!parent || !byId.has(parent) || seen.has(parent)) {
      depths.set(id, 0);
      return 0;
    }
    const value = depthOf(parent, new Set([...seen, id])) + 1;
    depths.set(id, value);
    return value;
  };

  const ordered = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  const rows = new Map<number, LineageInput[]>();
  for (const node of ordered) {
    const depth = depthOf(node.id, new Set());
    const row = rows.get(depth) ?? [];
    row.push(node);
    rows.set(depth, row);
  }

  const points: LineagePoint[] = [];
  const edges: LineageEdge[] = [];
  let widest = 0;
  let maxDepth = 0;
  for (const [depth, row] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    widest = Math.max(widest, row.length);
    maxDepth = Math.max(maxDepth, depth);
    row.forEach((node, index) => {
      const parent = node.parentStateId ?? null;
      const parentStateId = parent && byId.has(parent) ? parent : null;
      points.push({
        id: node.id,
        parentStateId,
        depth,
        x: margin + depth * gapX,
        y: margin + index * gapY,
        utility: utilityOf(node.utility),
        status: String(node.status ?? "unknown"),
        visitCount: Number(node.visitCount ?? 0),
        isBest: false,
        onBestPath: false,
        dip: false,
      });
      if (parentStateId) edges.push({ from: parentStateId, to: node.id });
    });
  }

  const pointById = new Map(points.map((point) => [point.id, point]));
  const measured = points.filter((point) => point.utility !== null);
  const best = measured.length
    ? measured.reduce((a, b) => ((b.utility ?? 0) > (a.utility ?? 0) ? b : a))
    : null;

  const bestPath: string[] = [];
  const dips: string[] = [];
  const seen = new Set<string>();
  let cursor = best?.id ?? null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    bestPath.push(cursor);
    const point = pointById.get(cursor);
    if (!point) break;
    const parent = point.parentStateId ? pointById.get(point.parentStateId) : null;
    if (
      point.utility !== null &&
      parent &&
      parent.utility !== null &&
      point.utility < parent.utility
    ) {
      dips.push(cursor);
    }
    cursor = point.parentStateId;
  }
  for (const point of points) {
    point.isBest = point.id === best?.id;
    point.onBestPath = seen.has(point.id);
    point.dip = dips.includes(point.id);
  }

  return {
    points,
    edges,
    roots: points.filter((point) => point.parentStateId === null).map((point) => point.id),
    bestStateId: best?.id ?? null,
    bestPath,
    dips,
    maxDepth,
    width: margin * 2 + maxDepth * gapX,
    height: margin * 2 + Math.max(1, widest - 1) * gapY,
  };
}
