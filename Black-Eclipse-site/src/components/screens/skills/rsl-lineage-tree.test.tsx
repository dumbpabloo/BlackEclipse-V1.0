// The lineage tree renders the states the panel already fetched: best path,
// dips and an honest "not measured" point. No new fetch, no invented score.

import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { EvolutionHarnessState } from "@/lib/harness/clients/evolution-client";

vi.mock("@/lib/i18n/use-t", () => ({
  useT: () => (key: string) => key,
}));

import { RslLineageTree } from "./rsl-lineage-tree";

function state(
  id: string,
  parentStateId: string | null,
  utility: number | null,
): EvolutionHarnessState {
  return {
    id,
    parentStateId,
    scope: "global",
    snapshotDigest: `digest-${id}`,
    candidateId: null,
    acceptedRunId: null,
    utility,
    metrics: {},
    status: "stepping_stone",
    createdAt: "2026-12-05T00:00:00.000Z",
    promotedAt: null,
  };
}

describe("RslLineageTree", () => {
  it("draws the depth, the best path and a dip", () => {
    const html = renderToStaticMarkup(
      <RslLineageTree
        states={[
          state("root", null, 0.2),
          state("child", "root", 0.6),
          state("dip", "child", 0.4),
          state("best", "dip", 0.9),
        ]}
      />,
    );
    expect(html).toContain("evolution.lineage.title");
    expect(html).toContain("best");
    expect(html).toContain("evolution.lineage.dip");
    // exactly one dip ring
    expect(html.match(/stroke-dasharray="2 2"/g)?.length).toBe(1);
  });

  it("renders a hollow point for an unmeasured state", () => {
    const html = renderToStaticMarkup(
      <RslLineageTree states={[state("root", null, 0.2), state("new", "root", null)]} />,
    );
    expect(html).toContain("evolution.lineage.unmeasured");
    expect(html).toContain("fill-opacity=\"0\"");
  });

  it("shows an empty message instead of an empty chart", () => {
    const html = renderToStaticMarkup(<RslLineageTree states={[]} />);
    expect(html).toContain("evolution.lineage.empty");
    expect(html).not.toContain("<svg");
  });
});
