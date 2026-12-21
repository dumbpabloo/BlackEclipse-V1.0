'use client';

import React, { useState } from 'react';
import { ledgerClient, sodClient, type LedgerSummary, type SodPolicy } from '@/lib/harness/clients/ledger-client';

interface Props {
  ledger: LedgerSummary;
  onError: (msg: string) => void;
}

export function AccountingControls({ ledger, onError }: Props) {
  const [audit, setAudit] = useState<{ status: string; checked?: number; head?: string } | null>(null);
  const [closePreview, setClosePreview] = useState<Record<string, unknown> | null>(null);
  const [policies, setPolicies] = useState<SodPolicy[]>([]);
  const [effect, setEffect] = useState('ledger.write');
  const [threshold, setThreshold] = useState('1000');
  const [approvals, setApprovals] = useState(2);

  const refresh = React.useCallback(async () => {
    try {
      const [aRes, pRes] = await Promise.all([
        ledgerClient.auditVerify(ledger.id),
        sodClient.listPolicies().catch(() => ({ policies: [] })),
      ]);
      setAudit(aRes);
      setPolicies(pRes.policies ?? []);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load controls');
    }
  }, [ledger.id, onError]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const runCloseCheck = async () => {
    try {
      const res = await ledgerClient.closePreview(ledger.id);
      setClosePreview(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Close preview failed');
    }
  };

  const addPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await sodClient.setPolicy({
        effect,
        threshold_amount: threshold,
        required_approvals: approvals,
        separate_requester: true,
      });
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save SoD policy');
    }
  };

  const removePolicy = async (id: string) => {
    try {
      await sodClient.deletePolicy(id);
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to remove policy');
    }
  };

  const findings = (closePreview?.findings as Array<{ severity: string; code: string; detail: string }> | undefined) ?? [];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="rounded-xl border border-white/10 bg-white/[0.03] backdrop-blur-md p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Audit Hash Chain & Close Readiness</h3>
          <button type="button" onClick={() => void refresh()} className="text-xs text-muted-foreground hover:text-foreground">
            Verify
          </button>
        </div>
        <div className="text-xs space-y-1">
          <div>Status: <span className={audit?.status === 'OK' ? 'text-emerald-300 font-semibold' : 'text-amber-300 font-semibold'}>{audit?.status ?? 'CHECKING…'}</span></div>
          {audit?.checked != null && <div className="text-muted-foreground">Events checked: {audit.checked}</div>}
          {audit?.head && <div className="font-mono text-[11px] text-muted-foreground truncate">Head: {audit.head}</div>}
        </div>
        <button type="button" onClick={() => void runCloseCheck()}
          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-white/8 hover:bg-white/15 text-foreground">
          Run Close Checklist
        </button>
        {closePreview && (
          <div className="space-y-1.5 pt-1">
            <div className="text-xs font-medium">
              Close status: {String(closePreview.status)} ({String(closePreview.blockerCount ?? 0)} blocker(s), {String(closePreview.warningCount ?? 0)} warning(s))
            </div>
            {findings.map((f, i) => (
              <div key={`${f.code}-${i}`} className="text-[11px] px-2 py-1 rounded border border-white/10 bg-white/5">
                <span className="font-semibold">{f.severity}</span> · {f.code}: {f.detail}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-white/10 bg-white/[0.03] backdrop-blur-md p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Segregation of Duties (SoD) Policies</h3>
        <form onSubmit={addPolicy} className="grid grid-cols-3 gap-2">
          <input type="text" value={effect} onChange={(e) => setEffect(e.target.value)} placeholder="effect"
            className="px-2 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground" />
          <input type="text" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="threshold"
            className="px-2 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground tabular-nums" />
          <input type="number" min={2} max={10} value={approvals} onChange={(e) => setApprovals(Number(e.target.value))}
            className="px-2 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground tabular-nums" />
          <button type="submit" className="col-span-3 px-3 py-1.5 text-xs font-medium rounded-lg border border-white/15 bg-white/8 hover:bg-white/15 text-foreground">
            Add / Update SoD Rule
          </button>
        </form>
        {policies.length === 0 ? (
          <p className="text-xs text-muted-foreground">No SoD policies configured (single-user approval mode).</p>
        ) : (
          <div className="space-y-1.5">
            {policies.map((p) => (
              <div key={p.id} className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/5">
                <span>
                  <span className="font-mono">{p.effect}</span> ≥ {p.thresholdAmount} · {p.requiredApprovals} approvers
                </span>
                <button type="button" onClick={() => void removePolicy(p.id)} className="text-[11px] text-rose-300 hover:text-rose-200">
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
