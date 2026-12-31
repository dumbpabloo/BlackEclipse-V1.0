import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

interface FeaturePacksModule {
  FEATURE_PACKS: Record<string, string[]>;
  CORE_CHART_PACKAGES: string[];
}

// The packaging split lives in a plain JS script under scripts/, so test the
// same table the installer consumes instead of a copy of it.
const require = createRequire(import.meta.url);
const { FEATURE_PACKS, CORE_CHART_PACKAGES } = require("../../../scripts/lib/feature-packs.js") as FeaturePacksModule;

describe("desktop feature packs", () => {
  it("keeps the Python chart engine stack in the core install", () => {
    // The chat chart engine imports matplotlib/plotly/numpy from the runtime;
    // moving them into an optional pack makes every chart fail with
    // CHART_RENDER_UNAVAILABLE on a slim install.
    const packed = new Set(Object.values(FEATURE_PACKS).flat());
    for (const pkg of ["PIL", "matplotlib", "seaborn", "mplfinance", "plotly", "numpy"]) {
      expect(CORE_CHART_PACKAGES).toContain(pkg);
      expect(packed.has(pkg)).toBe(false);
    }
  });

  it("has exactly the five optional capability packs", () => {
    expect(Object.keys(FEATURE_PACKS)).toEqual(["browser", "ml", "documents", "computer", "bayesian"]);
  });
});
