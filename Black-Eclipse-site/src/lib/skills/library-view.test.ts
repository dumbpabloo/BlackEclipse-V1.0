import { describe, expect, it } from "vitest";

import {
  DEFAULT_LIBRARY_VIEW,
  libraryHref,
  libraryViewQuery,
  parseLibraryView,
  skillOriginBucket,
} from "./library-view";

describe("skills library view state", () => {
  it("defaults an empty search", () => {
    expect(parseLibraryView("")).toEqual(DEFAULT_LIBRARY_VIEW);
    expect(parseLibraryView("?")).toEqual(DEFAULT_LIBRARY_VIEW);
  });

  it("round-trips filters, sort, origin and view", () => {
    const view = {
      query: "earnings call",
      category: "finance",
      status: "enabled",
      risk: "high",
      origin: "learned" as const,
      sort: "risk" as const,
      view: "table" as const,
    };
    expect(parseLibraryView(`?${libraryViewQuery(view)}`)).toEqual(view);
  });

  it("ignores unknown origin and view values", () => {
    const parsed = parseLibraryView("?origin=aliens&view=kanban");
    expect(parsed.origin).toBe("all");
    expect(parsed.view).toBe("grid");
  });

  it("buckets skills into the origin pills", () => {
    expect(skillOriginBucket({ origin: "learning", provenance: "generated" })).toBe("learned");
    expect(skillOriginBucket({ origin: "author", provenance: "profile" })).toBe("yours");
    expect(skillOriginBucket({ provenance: "project" })).toBe("project");
    expect(skillOriginBucket({ origin: "builtin", provenance: "bundled" })).toBe("builtin");
  });

  it("omits default values from the URL", () => {
    expect(libraryViewQuery(DEFAULT_LIBRARY_VIEW)).toBe(
      "tab=skills&sub=skills.library",
    );
  });

  it("ignores an unknown sort and keeps the default", () => {
    expect(parseLibraryView("?sort=recent").sort).toBe("name");
  });

  it("accepts the recently-updated sort", () => {
    expect(parseLibraryView("?sort=updated").sort).toBe("updated");
  });

  it("builds a detail href with the focus id and current filters", () => {
    const view = { ...DEFAULT_LIBRARY_VIEW, query: "aapl" };
    expect(libraryViewQuery(view, { subroute: "skills.detail", focus: "finance.market-data" })).toBe(
      "tab=skills&sub=skills.detail&q=aapl&focus=finance.market-data",
    );
  });

  it("emits an absolute href from a base", () => {
    expect(libraryHref(DEFAULT_LIBRARY_VIEW, {}, "/x")).toBe(
      "/x?tab=skills&sub=skills.library",
    );
  });
});
