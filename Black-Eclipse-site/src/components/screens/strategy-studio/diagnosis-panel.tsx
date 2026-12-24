'use client';

// ── Experiment Diagnostics Panel (Strategy Studio) ──────────────────────────
// Fetches deterministic failure-mode evidence for an experiment: zero-trade
// flags, cost drag, long/short asymmetry, worst-5 trades, intraday hour loss
// clusters, and concrete suggestions for v2/v3.

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from '@/lib/icons';

interface DiagnosisIssue {
  kind: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | string;
  evidence: string;
}

interface SideSummary {
  trades: number;
  netPnl: number;
}

interface DiagnosisReport {
  experimentId: string | null;
  tradeCount: number;
  grossPnl: number;
  netPnl: number;
  totalCosts: number;
  longSummary: SideSummary;
  shortSummary: SideSummary;
  issues: DiagnosisIssue[];
  nextIterationSuggestions: string[];
}

export interface DiagnosisPanelProps {
  experimentId: string | null;
}

export function DiagnosisPanel({ experimentId }: DiagnosisPanelProps) {
  const [report, setReport] = useState<DiagnosisReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!experimentId) {
      setReport(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/backtest/experiments/${encodeURIComponent(experimentId)}/diagnose`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { detail?: { message?: string }; error?: string };
        throw new Error(body.detail?.message || body.error || `diagnosis failed (${res.status})`);
      }
      setReport((await res.json()) as DiagnosisReport);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'could not load experiment diagnosis');
    } finally {
      setLoading(false);
    }
  }, [experimentId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!experimentId) return null;

  return (
    <div className="glass-card rounded-2xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {report?.issues.length ? (
            <AlertTriangle className="h-4 w-4 text-amber-400" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          )}
          <h3 className="text-sm font-semibold">Failure-mode diagnosis</h3>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Refresh
        </button>
      </div>

      {error && <p className="text-xs text-rose-400">{error}</p>}

      {report && (
        <>
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div className="rounded-xl bg-white/5 px-3 py-2">
              <div className="text-muted-foreground">Gross P&amp;L</div>
              <div className="font-mono font-medium">{report.grossPnl.toFixed(2)}</div>
            </div>
            <div className="rounded-xl bg-white/5 px-3 py-2">
              <div className="text-muted-foreground">Net P&amp;L</div>
              <div className="font-mono font-medium">{report.netPnl.toFixed(2)}</div>
            </div>
            <div className="rounded-xl bg-white/5 px-3 py-2">
              <div className="text-muted-foreground">Total costs</div>
              <div className="font-mono font-medium">{report.totalCosts.toFixed(2)}</div>
            </div>
            <div className="rounded-xl bg-white/5 px-3 py-2">
              <div className="text-muted-foreground">Long / Short</div>
              <div className="font-mono font-medium">
                {report.longSummary.trades} / {report.shortSummary.trades}
              </div>
            </div>
          </div>

          {report.issues.length > 0 ? (
            <ul className="space-y-1.5 text-xs">
              {report.issues.map((issue, idx) => (
                <li key={`${issue.kind}-${idx}`} className="rounded-xl border border-amber-400/20 bg-amber-400/5 px-3 py-2">
                  <span className="font-mono uppercase text-[10px] text-amber-300 mr-2">{issue.severity}</span>
                  <span className="font-medium mr-1">{issue.kind}:</span>
                  <span className="text-muted-foreground">{issue.evidence}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              No major structural failure modes detected in trade-level diagnostics.
            </p>
          )}

          {report.nextIterationSuggestions.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">Next iteration ideas</div>
              <ul className="list-disc pl-4 space-y-1 text-xs text-foreground/90">
                {report.nextIterationSuggestions.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
