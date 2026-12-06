import { describe, expect, it } from "vitest";
import { buildLineageLayout } from "./rsl-lineage";

const ROOT = { id: "root", parentStateId: null, utility: 0.2, status: "current" };
const CHILD = { id: "child", parentStateId: "root", utility: 0.6, status: "stepping_stone" };
const DIP = { id: "dip", parentStateId: "child", utility: 0.4, status: "stepping_stone" };
const BEST = { id: "best", parentStateId: "dip", utility: 0.9, status: "candidate" };

describe("buildLineageLayout", () => {
  it("derives depth, positions and edges from parentage", () => {
    const layout = buildLineageLayout([ROOT, CHILD, DIP, BEST]);
    const depth = Object.fromEntries(layout.points.map((point) => [point.id, point.depth]));
    expect(depth).toEqual({ root: 0, child: 1, dip: 2, best: 3 });
    expect(layout.edges).toContainEqual({ from: "child", to: "dip" });
    expect(layout.points.find((point) => point.id === "root")?.x).toBe(24);
    expect(layout.points.find((point) => point.id === "child")?.x).toBe(116);
    expect(layout.maxDepth).toBe(3);
  });

  it("marks the highest measured node and its path", () => {
    const layout = buildLineageLayout([ROOT, CHILD, DIP, BEST]);
    expect(layout.bestStateId).toBe("best");
    expect(layout.bestPath).toEqual(["best", "dip", "child", "root"]);
    expect(layout.points.filter((point) => point.onBestPath)).toHaveLength(4);
    expect(layout.points.find((point) => point.id === "best")?.isBest).toBe(true);
  });

  it("marks a dip on the winning path", () => {
    const layout = buildLineageLayout([ROOT, CHILD, DIP, BEST]);
    expect(layout.dips).toEqual(["dip"]);
    expect(layout.points.find((point) => point.id === "dip")?.dip).toBe(true);
  });

  it("keeps an unmeasured utility null, never zero", () => {
    const layout = buildLineageLayout([
      ROOT,
      { id: "unmeasured", parentStateId: "root", utility: null },
    ]);
    const point = layout.points.find((item) => item.id === "unmeasured");
    expect(point?.utility).toBeNull();
    expect(layout.bestStateId).toBe("root");
  });

  it("treats a parent outside the window as a root, without inventing a node", () => {
    const layout = buildLineageLayout([
      { id: "orphan", parentStateId: "absent", utility: 0.3 },
    ]);
    expect(layout.points).toHaveLength(1);
    expect(layout.edges).toHaveLength(0);
    expect(layout.roots).toEqual(["orphan"]);
    expect(layout.points[0].parentStateId).toBeNull();
  });

  it("returns an empty layout for an empty archive", () => {
    const layout = buildLineageLayout([]);
    expect(layout.points).toEqual([]);
    expect(layout.bestStateId).toBeNull();
    expect(layout.maxDepth).toBe(0);
  });
});
