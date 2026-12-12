'use client';

import React, { useMemo } from 'react';
import { Bell, Trash2 } from '@/lib/icons';
import {
  computeEdgeBuckets,
  type OrderFlowAlert,
} from '@/lib/order-flow/rules-and-alerts';

interface OrderFlowAlertsPanelProps {
  alerts: OrderFlowAlert[];
  currency: string;
  onClearAlerts: () => void;
  onSelectSymbol: (symbol: string) => void;
}

export function OrderFlowAlertsPanel({
  alerts,
  currency,
  onClearAlerts,
  onSelectSymbol,
}: OrderFlowAlertsPanelProps) {
  const buckets = useMemo(() => computeEdgeBuckets(alerts), [alerts]);

  if (alerts.length === 0) {
    return (
      <div className="glass-card flex flex-col items-center justify-center gap-2 rounded-xl border border-white/10 p-10 text-center">
        <Bell size={22} className="text-muted-foreground" />
        <div className="text-sm font-medium text-foreground">
          No live flow alerts recorded yet
        </div>
        <p className="max-w-md text-xs text-muted-foreground">
          As the Order Flow Terminal polls, setups hitting IN ZONE, APPROACHING OB, or strong
          confluence (4+/5) are logged here with live MFE/MAE and T1/Stop tracking.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Edge Report Summary Table */}
      <div className="glass-card rounded-xl border border-white/10 p-3">
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              Edge Report (Post-Alert Follow-Through)
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Live MFE / MAE and T1 (1.5R) vs Stop (0.5× ATR) tracking across {alerts.length} alerts
            </p>
          </div>
          <button
            type="button"
            onClick={onClearAlerts}
            className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-muted-foreground hover:bg-white/10 hover:text-foreground"
          >
            <Trash2 size={12} /> Clear Log
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full font-mono text-[11px]">
            <thead>
              <tr className="border-b border-white/10 text-left text-[10px] text-muted-foreground">
                <th className="py-1.5 pr-3">Alert Type</th>
                <th className="py-1.5 pr-3">Count</th>
                <th className="py-1.5 pr-3">Win %</th>
                <th className="py-1.5 pr-3">Avg Ret</th>
                <th className="py-1.5 pr-3">Avg MFE</th>
                <th className="py-1.5 pr-3">Avg MAE</th>
                <th className="py-1.5">T1 / Stop</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.label} className="border-b border-white/5">
                  <td className="py-1.5 pr-3 font-medium text-foreground">{b.label}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{b.count}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{b.winRate.toFixed(1)}%</td>
                  <td
                    className={`py-1.5 pr-3 tabular-nums ${
                      b.avgReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {b.avgReturnPct >= 0 ? '+' : ''}
                    {b.avgReturnPct.toFixed(2)}%
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums text-emerald-300">
                    +{b.avgMfePct.toFixed(2)}%
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums text-rose-300">
                    {b.avgMaePct.toFixed(2)}%
                  </td>
                  <td className="py-1.5 tabular-nums">
                    <span className="text-emerald-300">{b.t1Hits}</span> /{' '}
                    <span className="text-rose-300">{b.stopHits}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Alerts Feed */}
      <div className="glass-card rounded-xl border border-white/10 p-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-foreground">
          Alert Feed
        </div>
        <div className="flex flex-col gap-1.5">
          {alerts.slice(0, 40).map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onSelectSymbol(a.symbol)}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/5 bg-black/20 px-2.5 py-2 text-left font-mono text-[11px] transition hover:border-white/20"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                    a.side === 'BULL'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {a.side}
                </span>
                <span className="font-semibold text-foreground">{a.symbol}</span>
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {a.kind.replace('_', ' ')}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {a.agree}/{a.totalChecks} · Setup {a.setupScore.toFixed(0)}
                </span>
              </div>

              <div className="flex items-center gap-3 tabular-nums">
                <span className="text-muted-foreground">
                  Entry {currency}
                  {a.entryPrice.toFixed(2)}
                </span>
                {a.refStop !== null && (
                  <span className="text-rose-300/80">
                    Stop {currency}
                    {a.refStop.toFixed(2)}
                  </span>
                )}
                {a.targetPrice !== null && (
                  <span className="text-emerald-300/80">
                    T1 {currency}
                    {a.targetPrice.toFixed(2)}
                  </span>
                )}
                <span
                  className={`font-semibold ${
                    a.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {a.returnPct >= 0 ? '+' : ''}
                  {a.returnPct.toFixed(2)}%
                </span>
                {a.outcome !== 'OPEN' && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                      a.outcome === 'TARGET_HIT'
                        ? 'bg-emerald-500/20 text-emerald-200'
                        : 'bg-rose-500/20 text-rose-200'
                    }`}
                  >
                    {a.outcome.replace('_', ' ')}
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
