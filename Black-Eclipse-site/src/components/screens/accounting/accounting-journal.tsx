'use client';

import React, { useState } from 'react';
import { ledgerClient, type LedgerAccount, type LedgerEntryRow, type LedgerSummary } from '@/lib/harness/clients/ledger-client';

interface Props {
  ledger: LedgerSummary;
  onError: (msg: string) => void;
}

export function AccountingJournal({ ledger, onError }: Props) {
  const [entries, setEntries] = useState<LedgerEntryRow[]>([]);
  const [accounts, setAccounts] = useState<LedgerAccount[]>([]);
  const [suspense, setSuspense] = useState<{ netBalance: string; itemCount: number; items: Array<Record<string, unknown>> } | null>(null);
  const [loading, setLoading] = useState(false);

  // Manual entry draft
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [memo, setMemo] = useState('');
  const [drCode, setDrCode] = useState('6100');
  const [crCode, setCrCode] = useState('1010');
  const [amount, setAmount] = useState('');
  const [posting, setPosting] = useState(false);

  const refresh = React.useCallback(async () => {
    setLoading(true);
    try {
      const [eRes, aRes, sRes] = await Promise.all([
        ledgerClient.listEntries(ledger.id, 100),
        ledgerClient.listAccounts(ledger.id),
        ledgerClient.suspense(ledger.id),
      ]);
      setEntries(eRes.entries ?? []);
      setAccounts(aRes.accounts ?? []);
      setSuspense(sRes);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load journal');
    } finally {
      setLoading(false);
    }
  }, [ledger.id, onError]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amount.trim()) return;
    setPosting(true);
    try {
      await ledgerClient.postEntry(ledger.id, {
        entry_date: date,
        memo: memo || 'Manual journal entry',
        lines: [
          { account_code: drCode, debit: amount.trim() },
          { account_code: crCode, credit: amount.trim() },
        ],
      });
      setAmount('');
      setMemo('');
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Posting refused');
    } finally {
      setPosting(false);
    }
  };

  const handleReverse = async (entryId: string) => {
    try {
      await ledgerClient.reverseEntry(ledger.id, entryId, 'Reversed from Accounting UI');
      await refresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Reversal failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <form onSubmit={handlePost} className="lg:col-span-2 rounded-xl border border-white/10 bg-white/[0.03] backdrop-blur-md p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Post Balanced Entry</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground" required />
            <input type="text" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground tabular-nums" required />
            <select value={drCode} onChange={(e) => setDrCode(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground">
              {accounts.map((a) => <option key={`dr-${a.code}`} value={a.code}>Dr {a.code} {a.name}</option>)}
            </select>
            <select value={crCode} onChange={(e) => setCrCode(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground">
              {accounts.map((a) => <option key={`cr-${a.code}`} value={a.code}>Cr {a.code} {a.name}</option>)}
            </select>
          </div>
          <div className="flex gap-2">
            <input type="text" placeholder="Memo / description" value={memo} onChange={(e) => setMemo(e.target.value)}
              className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground" />
            <button type="submit" disabled={posting}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-white/20 bg-white/12 hover:bg-white/20 text-foreground disabled:opacity-50">
              {posting ? 'Posting…' : 'Post Entry'}
            </button>
          </div>
        </form>

        <div className="rounded-xl border border-white/10 bg-white/[0.03] backdrop-blur-md p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Suspense (9999)</h3>
            <span className="text-xs font-mono tabular-nums">{suspense?.netBalance ?? '0.00'}</span>
          </div>
          <p className="text-xs text-muted-foreground">
            {suspense && suspense.itemCount > 0
              ? `${suspense.itemCount} line(s) parked in suspense. Clear before period close.`
              : 'Clean — no items parked in suspense.'}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/[0.03] backdrop-blur-md p-4">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Journal Entries ({entries.length})</h3>
          <button type="button" onClick={() => void refresh()} className="text-xs text-muted-foreground hover:text-foreground">
            Refresh
          </button>
        </div>
        {loading ? (
          <p className="text-xs text-muted-foreground">Loading entries…</p>
        ) : entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">No journal entries posted yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-white/10 text-muted-foreground">
                  <th className="py-1.5 text-left">#</th>
                  <th className="py-1.5 text-left">Date</th>
                  <th className="py-1.5 text-left">Memo</th>
                  <th className="py-1.5 text-left">Source</th>
                  <th className="py-1.5 text-right">Dr / Cr</th>
                  <th className="py-1.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {entries.map((entry) => (
                  <tr key={entry.id} className="border-b border-white/5">
                    <td className="py-1.5 font-mono text-muted-foreground">#{entry.entryNo}</td>
                    <td className="py-1.5">{entry.entryDate}</td>
                    <td className="py-1.5">{entry.memo || '—'}</td>
                    <td className="py-1.5 text-muted-foreground">{entry.source}</td>
                    <td className="py-1.5 text-right">{entry.totalDebit}</td>
                    <td className="py-1.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleReverse(entry.id)}
                        className="text-[11px] px-2 py-0.5 rounded border border-white/12 hover:bg-white/10 text-muted-foreground hover:text-foreground"
                      >
                        Reverse
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
