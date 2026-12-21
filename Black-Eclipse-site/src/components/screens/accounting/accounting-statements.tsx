'use client';

import React, { useState } from 'react';
import { ledgerClient, type LedgerSummary, type StatementCheck } from '@/lib/harness/clients/ledger-client';

interface Props {
  ledger: LedgerSummary;
  onError: (msg: string) => void;
}

type StmtKind = 'tb' | 'bs' | 'pnl' | 'cf' | 'eq';

function CheckBadges({ checks }: { checks?: StatementCheck[] }) {
  if (!checks || checks.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {checks.map((c) => (
        <span
          key={c.name}
          title={c.detail}
          className={
            c.ok
              ? 'text-[11px] px-2 py-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'text-[11px] px-2 py-0.5 rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-300'
          }
        >
          {c.ok ? 'PASS' : 'FAIL'} · {c.name}
        </span>
      ))}
    </div>
  );
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadBase64(filename: string, b64: string, mime: string) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function AccountingStatements({ ledger, onError }: Props) {
  const [kind, setKind] = useState<StmtKind>('bs');
  const [cfMethod, setCfMethod] = useState<'direct' | 'indirect'>('direct');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);

  const load = async (target: StmtKind, method: 'direct' | 'indirect' = cfMethod) => {
    setKind(target);
    setLoading(true);
    try {
      let res: Record<string, unknown>;
      if (target === 'tb') res = await ledgerClient.trialBalance(ledger.id);
      else if (target === 'bs') res = await ledgerClient.balanceSheet(ledger.id);
      else if (target === 'pnl') res = await ledgerClient.incomeStatement(ledger.id);
      else if (target === 'cf') res = await ledgerClient.cashFlow(ledger.id, method);
      else res = await ledgerClient.equityStatement(ledger.id);
      setData(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load statement');
    } finally {
      setLoading(false);
    }
  };

  React.useEffect(() => {
    void load('bs');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger.id]);

  const handleExport = async (fmt: 'statement_pack_html' | 'journal_csv' | 'trial_balance_csv' | 'json' | 'xbrl') => {
    setExporting(fmt);
    try {
      const res = await ledgerClient.exportPack(ledger.id, fmt);
      downloadText(res.filename, res.content, res.contentType);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(null);
    }
  };

  const handleAuditZip = async () => {
    setExporting('zip');
    try {
      const res = await ledgerClient.auditPackage(ledger.id);
      downloadBase64(res.filename, res.contentBase64, res.contentType);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Audit package failed');
    } finally {
      setExporting(null);
    }
  };

  const tabs: Array<{ id: StmtKind; label: string }> = [
    { id: 'bs', label: 'Balance Sheet' },
    { id: 'pnl', label: 'Income Statement' },
    { id: 'cf', label: 'Cash Flow' },
    { id: 'eq', label: 'Equity Changes' },
    { id: 'tb', label: 'Trial Balance' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => void load(t.id)}
              className={
                kind === t.id
                  ? 'px-3 py-1.5 text-xs font-medium rounded-lg border border-white/20 bg-white/12 text-foreground'
                  : 'px-3 py-1.5 text-xs font-medium rounded-lg border border-white/8 bg-white/4 text-muted-foreground hover:bg-white/8'
              }
            >
              {t.label}
            </button>
          ))}
          {kind === 'cf' && (
            <select
              value={cfMethod}
              onChange={(e) => {
                const m = e.target.value as 'direct' | 'indirect';
                setCfMethod(m);
                void load('cf', m);
              }}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-white/10 bg-black/30 text-foreground"
            >
              <option value="direct">Direct method</option>
              <option value="indirect">Indirect method</option>
            </select>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('statement_pack_html')}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-white/12 bg-white/6 hover:bg-white/12 text-foreground disabled:opacity-50"
          >
            {exporting === 'statement_pack_html' ? 'Building…' : 'HTML Pack'}
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('trial_balance_csv')}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-white/12 bg-white/6 hover:bg-white/12 text-foreground disabled:opacity-50"
          >
            TB CSV
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('journal_csv')}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-white/12 bg-white/6 hover:bg-white/12 text-foreground disabled:opacity-50"
          >
            GL CSV
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleAuditZip()}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-emerald-500/30 bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-200 disabled:opacity-50"
          >
            {exporting === 'zip' ? 'Packing…' : 'CPA Audit ZIP'}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/[0.03] backdrop-blur-md p-4">
        {loading && <p className="text-xs text-muted-foreground">Computing from posted entries…</p>}
        {!loading && data && (
          <>
            {kind === 'tb' && <TrialBalanceView data={data} currency={ledger.baseCurrency} />}
            {kind === 'bs' && <SectionStatementView data={data} sections={['assets', 'liabilities', 'equity']} currency={ledger.baseCurrency} />}
            {kind === 'pnl' && <SectionStatementView data={data} sections={['revenue', 'costOfSales', 'operatingExpenses', 'depreciation']} extra={[
              { label: 'Gross Profit', key: 'grossProfit' },
              { label: 'Net Income', key: 'netIncome' },
            ]} currency={ledger.baseCurrency} />}
            {kind === 'cf' && <KeyValueView data={data} currency={ledger.baseCurrency} keys={
              cfMethod === 'direct'
                ? ['operating', 'investing', 'financing', 'unclassified', 'netChange', 'openingCash', 'closingCash']
                : ['netIncome', 'depreciation', 'operatingCashFlow', 'directOperatingCashFlow', 'difference', 'investing', 'financing', 'openingCash', 'closingCash']
            } />}
            {kind === 'eq' && <KeyValueView data={data} currency={ledger.baseCurrency} keys={['openingEquity', 'netIncome', 'closingEquity', 'balanceSheetEquity']} />}
            <CheckBadges checks={data.checks as StatementCheck[] | undefined} />
          </>
        )}
      </div>
    </div>
  );
}

function TrialBalanceView({ data, currency }: { data: Record<string, unknown>; currency: string }) {
  const rows = (data.rows as Array<Record<string, string>> | undefined) ?? [];
  const totals = (data.totals as Record<string, string> | undefined) ?? {};
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-white/10 text-muted-foreground">
            <th className="py-1.5 text-left">Code</th>
            <th className="py-1.5 text-left">Account</th>
            <th className="py-1.5 text-left">Type</th>
            <th className="py-1.5 text-right">Closing Dr ({currency})</th>
            <th className="py-1.5 text-right">Closing Cr ({currency})</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r) => (
            <tr key={r.code} className="border-b border-white/5">
              <td className="py-1.5 font-mono text-muted-foreground">{r.code}</td>
              <td className="py-1.5">{r.name}</td>
              <td className="py-1.5 text-muted-foreground">{r.type}</td>
              <td className="py-1.5 text-right">{r.closingDebit}</td>
              <td className="py-1.5 text-right">{r.closingCredit}</td>
            </tr>
          ))}
          <tr className="border-t border-white/15 font-semibold">
            <td colSpan={3} className="py-2">Totals</td>
            <td className="py-2 text-right">{totals.closingDebit ?? '0.00'}</td>
            <td className="py-2 text-right">{totals.closingCredit ?? '0.00'}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function SectionStatementView({
  data, sections, extra = [], currency,
}: {
  data: Record<string, unknown>;
  sections: string[];
  extra?: Array<{ label: string; key: string }>;
  currency: string;
}) {
  return (
    <div className="space-y-4">
      {sections.map((sec) => {
        const block = (data[sec] as { rows?: Array<Record<string, string>>; total?: string } | undefined) ?? {};
        const rows = block.rows ?? [];
        return (
          <div key={sec}>
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b border-white/10 pb-1">
              <span>{sec}</span>
              <span className="tabular-nums text-foreground">{block.total ?? '0.00'} {currency}</span>
            </div>
            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground py-1.5">No activity</p>
            ) : (
              <table className="w-full text-xs tabular-nums">
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={`${sec}-${r.code}-${i}`} className="border-b border-white/5">
                      <td className="py-1 w-20 font-mono text-muted-foreground">{r.code}</td>
                      <td className="py-1">{r.name}</td>
                      <td className="py-1 text-right">{r.amount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
      {extra.length > 0 && (
        <div className="border-t border-white/15 pt-2 space-y-1">
          {extra.map((e) => (
            <div key={e.key} className="flex justify-between text-sm font-semibold tabular-nums">
              <span>{e.label}</span>
              <span>{String(data[e.key] ?? '0.00')} {currency}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function KeyValueView({ data, keys, currency }: { data: Record<string, unknown>; keys: string[]; currency: string }) {
  return (
    <div className="space-y-1.5">
      {keys.map((k) => (
        <div key={k} className="flex justify-between text-xs border-b border-white/5 py-1.5 tabular-nums">
          <span className="text-muted-foreground">{k}</span>
          <span className="font-medium">{String(data[k] ?? 'UNAVAILABLE')} {currency}</span>
        </div>
      ))}
    </div>
  );
}
