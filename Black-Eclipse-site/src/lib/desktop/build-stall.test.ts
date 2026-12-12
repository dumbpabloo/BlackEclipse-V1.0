// Contract tests for the production-build stall watchdog.
//
// The policy lives in `scripts/lib/build-stall.js` (plain CJS, shared with the
// build wrappers). These tests pin the two decisions that matter:
//   - when a quiet compile counts as wedged rather than slow, and
//   - that a stall report is bounded and includes what the build last printed.
// A regression here is expensive in the way that hurt on 2026-12-11: a dead
// Turbopack compile held the build lock for 30 minutes with 0% CPU and no log.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const requireScript = createRequire(import.meta.url);

const stall = requireScript("../../../scripts/lib/build-stall.js") as {
  DEFAULT_STALL_MS: number;
  TAIL_LINES: number;
  stallMsFromEnv: (value: unknown) => number;
  isStalled: (silentForMs: number, stallMs?: number) => boolean;
  preferWebpack: (marker: unknown, env?: Record<string, string>) => boolean;
  pushTail: (tail: string[], chunk: unknown, limit?: number) => string[];
  describeStall: (input: { silentForMs: number; tail?: string[] }) => string;
};

const server = requireScript("../../../scripts/lib/server.js") as {
  build: unknown;
  hasPartialBuild: unknown;
  discardPartialBuild: unknown;
  shouldRetryWithWebpack: (err: unknown) => boolean;
};

describe("build stall watchdog", () => {
  it("treats a quiet build as wedged only at the threshold", () => {
    expect(stall.isStalled(0)).toBe(false);
    expect(stall.isStalled(stall.DEFAULT_STALL_MS - 1)).toBe(false);
    expect(stall.isStalled(stall.DEFAULT_STALL_MS)).toBe(true);
    expect(stall.isStalled(60_000, 60_000)).toBe(true);
  });

  it("keeps the default when BE_BUILD_STALL_MS is unusable", () => {
    expect(stall.stallMsFromEnv(undefined)).toBe(stall.DEFAULT_STALL_MS);
    expect(stall.stallMsFromEnv("")).toBe(stall.DEFAULT_STALL_MS);
    expect(stall.stallMsFromEnv("soon")).toBe(stall.DEFAULT_STALL_MS);
    expect(stall.stallMsFromEnv(0)).toBe(stall.DEFAULT_STALL_MS);
    expect(stall.stallMsFromEnv(-5)).toBe(stall.DEFAULT_STALL_MS);
    expect(stall.stallMsFromEnv("120000")).toBe(120_000);
  });

  it("bounds the remembered output and splits both line endings", () => {
    const tail: string[] = [];
    stall.pushTail(tail, "one\r\ntwo\n\nthree");
    expect(tail).toEqual(["one", "two", "three"]);

    const small: string[] = [];
    for (let i = 0; i < stall.TAIL_LINES + 5; i += 1) stall.pushTail(small, `line ${i}\n`, 3);
    expect(small).toEqual([
      `line ${stall.TAIL_LINES + 2}`,
      `line ${stall.TAIL_LINES + 3}`,
      `line ${stall.TAIL_LINES + 4}`,
    ]);
  });

  it("reports the minutes and the last output, including when there was none", () => {
    const withTail = stall.describeStall({
      silentForMs: 8 * 60 * 1000,
      tail: ["Creating an optimized production build ...", "⚠ webpack is configured"],
    });
    expect(withTail).toContain("8 min");
    expect(withTail).toContain("Creating an optimized production build");
    expect(withTail).toContain("⚠ webpack is configured");

    const empty = stall.describeStall({ silentForMs: 90_000 });
    expect(empty).toContain("2 min");
    expect(empty).toContain("printed nothing");
  });
});

describe("partial build detection", () => {
  it("is exported by the build module so every entry point shares it", () => {
    // `desktop:refresh`, `black build`, `release:build` and `npm run build` all
    // reach `build()`, which discards a `.next` with no BUILD_ID before
    // compiling. A stale partial tree is what wedged the 2026-12-11 retry.
    expect(typeof server.build).toBe("function");
    expect(typeof server.hasPartialBuild).toBe("function");
    expect(typeof server.discardPartialBuild).toBe("function");
  });
});

describe("remembered Turbopack wedge", () => {
  it("sends the next build to webpack only after a recorded wedge", () => {
    // A wedge is a property of this checkout + graph, not a per-build coin
    // flip: re-discovering it costs the whole stall window before the fallback.
    expect(stall.preferWebpack("")).toBe(false);
    expect(stall.preferWebpack(undefined)).toBe(false);
    expect(stall.preferWebpack("2026-12-12T10:00:00Z production build stalled\n")).toBe(true);
  });

  it("lets an operator retry Turbopack explicitly", () => {
    expect(stall.preferWebpack("stalled", { BE_BUILD_TURBOPACK: "1" })).toBe(false);
    expect(stall.preferWebpack("stalled", { BE_BUILD_TURBOPACK: "0" })).toBe(true);
  });
});

describe("webpack fallback", () => {
  it("retries only a stall, never a real compile error", () => {
    // Turbopack deadlocks on this graph (0% CPU, forever); webpack completes in
    // ~9 min, so a wedge must not leave the user without a build.
    const stalled = Object.assign(new Error("wedged"), { stalled: true });
    expect(server.shouldRetryWithWebpack(stalled)).toBe(true);

    expect(server.shouldRetryWithWebpack(new Error("parse error in foo.ts"))).toBe(false);
    expect(server.shouldRetryWithWebpack(null)).toBe(false);
    expect(server.shouldRetryWithWebpack(undefined)).toBe(false);
  });
});
