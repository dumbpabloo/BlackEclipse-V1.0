"use client";

// Ordered, plain-language prerequisites for the MT5 demo trading flow. The
// Python readiness route owns the truth; this component only renders it and
// surfaces a stale "terminal not running" connection state proactively by
// refreshing the report (including an optional probe) rather than waiting for
// the operator to click Test.

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  getTradingReadiness,
  type BrokerReadiness,
} from "@/lib/harness/clients/trading-client";

export function DemoTradeReadiness({
  connectionId,
  symbol = "XAUUSD",
}: {
  connectionId?: string;
  symbol?: string;
}) {
  const [report, setReport] = useState<BrokerReadiness | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (probe = false) => {
      if (probe) setBusy(true);
      setError(null);
      try {
        const next = await getTradingReadiness({ connectionId, symbol, probe });
        setReport(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "readiness unavailable");
      } finally {
        if (probe) setBusy(false);
      }
    },
    [connectionId, symbol],
  );

  useEffect(() => {
    void load(false);
    // Surface a terminal that stopped after the last read without requiring a
    // manual reconnect/test click.
    const timer = window.setInterval(() => void load(false), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <div className="space-y-2 rounded-xl border border-border/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold text-foreground">Demo trading readiness</p>
          <p className="text-[10px] text-muted-foreground">
            {report?.summary ?? "Checking the four prerequisites in order…"}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void load(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/40 px-2.5 py-1 text-[10px] text-muted-foreground hover:bg-white/[0.04] disabled:opacity-60"
        >
          <RefreshCw size={11} className={busy ? "animate-spin" : ""} />
          Probe terminal
        </button>
      </div>
      {error && <p className="text-[10px] text-rose-300">{error}</p>}
      {report && (
        <ol className="space-y-1.5">
          {report.checks.map((check, index) => (
            <li key={check.id} className="flex gap-2 text-[10.5px] leading-relaxed">
              <span
                className={cn(
                  "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] font-semibold",
                  check.ok
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-200",
                )}
              >
                {index + 1}
              </span>
              <span className="min-w-0">
                <span className={cn("font-medium", check.ok ? "text-foreground" : "text-amber-100")}>
                  {check.label}:{" "}
                </span>
                <span className="text-muted-foreground">{check.plain}</span>
                {!check.ok && check.fix && (
                  <span className="mt-0.5 block text-muted-foreground/80">Fix: {check.fix}</span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
