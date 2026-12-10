import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SignalDiagnostics } from "@/lib/backtest/backtest-client";
import { SignalDiagnosticsPanel } from "./signal-diagnostics-panel";

function diagnostics(over: Partial<SignalDiagnostics> = {}): SignalDiagnostics {
  return {
    consulted: true,
    entryBars: 280,
    entryFired: 0,
    sides: {
      "entry.long": {
        evaluated: 280,
        fired: 0,
        label: "rsi_2 < 10",
        strategies: ["rsi_mr"],
      },
    },
    nodes: [],
    deadConditions: [
      { path: "rules.entry.long.conditions[0]", label: "rsi_2 < 10", evaluated: 280 },
    ],
    ...over,
  };
}

describe("SignalDiagnosticsPanel", () => {
  it("names the conditions that never fired", () => {
    const html = renderToStaticMarkup(
      <SignalDiagnosticsPanel diagnostics={diagnostics()} tradeCount={0} />,
    );
    expect(html).toContain("Why it never traded");
    expect(html).toContain("rsi_2 &lt; 10");
    expect(html).toContain("0/280 bars");
    // The claim is about activation, never about the strategy being bad.
    expect(html).toContain("never opened a position");
  });

  it("separates 'fired but nothing filled' from 'never fired'", () => {
    const html = renderToStaticMarkup(
      <SignalDiagnosticsPanel
        diagnostics={diagnostics({ entryFired: 12, deadConditions: [] })}
        tradeCount={0}
      />,
    );
    expect(html).toContain("Why it did not fill");
    expect(html).toContain("no order filled");
  });

  it("renders nothing when the strategy acted", () => {
    const html = renderToStaticMarkup(
      <SignalDiagnosticsPanel
        diagnostics={diagnostics({ entryFired: 40, deadConditions: [] })}
        tradeCount={18}
      />,
    );
    expect(html).toBe("");
  });

  it("renders nothing without diagnostics", () => {
    expect(renderToStaticMarkup(<SignalDiagnosticsPanel tradeCount={0} />)).toBe("");
  });
});
