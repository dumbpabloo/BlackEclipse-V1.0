'use client';

import React, { useState } from 'react';
import { ledgerClient, type LedgerSummary } from '@/lib/harness/clients/ledger-client';
import { AccountingStatements } from './accounting-statements';
import { AccountingJournal } from './accounting-journal';
import { AccountingControls } from './accounting-controls';

type SubTab = 'statements' | 'journal' | 'controls';

export function AccountingScreen() {
  const [ledgers, setLedgers] = useState<LedgerSummary[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [subTab, setSubTab] = useState<SubTab>('statements');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newCurrency, setNewCurrency] = useState('USD');
  const [creating, setCreating] = useState(false);

  const loadLedgers = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await ledgerClient.listLedgers();
      const rows = res.ledgers ?? [];
      setLedgers(rows);
      if (rows.length > 0 && !rows.some((r) => r.id === activeId)) {
        setActiveId(rows[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'General Ledger runtime unavailable');
    } finally {
      setLoading(false);
    }
  }, [activeId]);

  React.useEffect(() => {
    void loadLedgers();
  }, [loadLedgers]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const created = await ledgerClient.createLedger({
        name: newName.trim(),
        base_currency: newCurrency.trim().toUpperCase() || 'USD',
        chart_template: 'standard',
      });
      setNewName('');
      await loadLedgers();
      if (created.id) setActiveId(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create ledger');
    } finally {
      setCreating(false);
    }
  };

  const activeLedger = ledgers.find((l) => l.id === activeId) ?? null;

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Accounting</h1>
          <p className="text-xs text-muted-foreground">
            Double-entry book of record powered by the Python ledger engine. All figures are derived on read.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {ledgers.length > 0 && (
            <select
              value={activeId}
              onChange={(e) => setActiveId(e.target.value)}
              className="px-3 py-1.5 text-xs rounded-lg border border-white/12 bg-black/30 text-foreground"
            >
              {ledgers.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.baseCurrency})
                </option>
              ))}
            </select>
          )}
          <form onSubmit={handleCreate} className="flex items-center gap-1.5">
            <input
              type="text"
              placeholder="New ledger name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-36 px-2.5 py-1.5 text-xs rounded-lg border border-white/12 bg-black/30 text-foreground"
            />
            <input
              type="text"
              maxLength={3}
              value={newCurrency}
              onChange={(e) => setNewCurrency(e.target.value)}
              className="w-14 px-2 py-1.5 text-xs rounded-lg border border-white/12 bg-black/30 text-foreground uppercase"
            />
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-white/20 bg-white/10 hover:bg-white/20 text-foreground disabled:opacity-50"
            >
              {creating ? 'Creating…' : 'Create'}
            </button>
          </form>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300 hover:text-white ml-4">Dismiss</button>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-8 text-center text-xs text-muted-foreground">
          Loading ledgers…
        </div>
      ) : !activeLedger ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-8 text-center space-y-2">
          <p className="text-sm font-medium">No accounting ledger yet</p>
          <p className="text-xs text-muted-foreground">Create one above (installs the standard chart of accounts automatically).</p>
        </div>
      ) : (
        <>
          <div className="flex gap-1.5 border-b border-white/10 pb-2">
            {([
              ['statements', 'Statements & Exports'],
              ['journal', 'Journal & Suspense'],
              ['controls', 'Close, Audit & SoD'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={
                  subTab === id
                    ? 'px-3 py-1.5 text-xs font-medium rounded-lg bg-white/12 text-foreground'
                    : 'px-3 py-1.5 text-xs font-medium rounded-lg text-muted-foreground hover:bg-white/6 hover:text-foreground'
                }
              >
                {label}
              </button>
            ))}
          </div>

          {subTab === 'statements' && <AccountingStatements ledger={activeLedger} onError={setError} />}
          {subTab === 'journal' && <AccountingJournal ledger={activeLedger} onError={setError} />}
          {subTab === 'controls' && <AccountingControls ledger={activeLedger} onError={setError} />}
        </>
      )}
    </div>
  );
}
