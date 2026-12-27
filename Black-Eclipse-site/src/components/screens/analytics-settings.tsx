"use client";

// ── Settings › Analytics ──────────────────────────────────────────────────
// The same usage dashboard as the sidebar Analytics dialog: charts over the
// persisted model-request ledger (tokens, requests, latency, cost, token share,
// hour of day) plus per-model rows, allowances and recent requests. Unknown
// cost stays "Not priced", never a fabricated $0.

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, BarChart3, Loader2, RefreshCcw } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { SectionHeader } from "./settings-ui";
import { Button } from "@/components/ui/button";
import { getRuntimeUsage } from "@/lib/harness/clients/model-runtime-browser";
import type { RuntimeUsageView } from "@/lib/harness/clients/model-runtime-browser";
import { UsagePane } from "@/components/screens/model-runtime/usage-pane";

export function AnalyticsSettingsPanel() {
  const [days, setDays] = useState(30);
  const [usage, setUsage] = useState<RuntimeUsageView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (windowDays: number) => {
    setLoading(true);
    setError(null);
    try {
      setUsage(await getRuntimeUsage(windowDays));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load usage analytics");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(days);
  }, [days, load]);

  return (
    <div className="animate-fade-in-up">
      <SectionHeader
        icon={BarChart3}
        title="Usage Analytics"
        description="Real model-request usage recorded by the agent runtime: tokens, requests, response time, estimated cost and where usage goes. Providers that do not report pricing or tokens are shown honestly rather than estimated."
      />

      <div className="mb-3 flex justify-end">
        <Button
          variant="outline"
          size="sm"
          className="cursor-pointer rounded-xl"
          onClick={() => void load(days)}
          disabled={loading}
        >
          <RefreshCcw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
        </Button>
      </div>

      {error ? (
        <div className="rounded-2xl border border-white/10 dark:border-white/5 glass-card overflow-hidden p-8 text-center">
          <AlertCircle className="mx-auto mb-3 h-7 w-7 text-rose-400" />
          <p className="text-xs text-muted-foreground">{error}</p>
          <p className="mt-2 text-[10px] text-muted-foreground/70">
            Analytics require the Python agent runtime. Install it with <span className="font-mono">npm run setup:python</span>.
          </p>
        </div>
      ) : loading && !usage ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 dark:border-white/5 glass-card overflow-hidden p-8">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span className="text-xs text-muted-foreground">Loading usage…</span>
        </div>
      ) : usage ? (
        <UsagePane usage={usage} days={days} onDaysChange={setDays} />
      ) : null}
    </div>
  );
}
