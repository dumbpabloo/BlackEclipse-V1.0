'use client';

// ── Thin browser client for the Python General Ledger & SoD engines ──────────
// Zero accounting arithmetic here. Every balance, statement, aging bucket,
// close check, and audit-chain result is returned verbatim from Python.

export interface LedgerSummary {
  id: string;
  name: string;
  baseCurrency: string;
  chartTemplate: string;
  fiscalYearStartMonth: number;
  status: string;
  createdAt?: string;
}

export interface StatementCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface LedgerAccount {
  code: string;
  name: string;
  type: string;
  subtype?: string;
  normalBalance?: string;
  active: boolean;
  isCash?: boolean;
}

export interface LedgerEntryRow {
  id: string;
  entryNo: number;
  entryDate: string;
  memo: string;
  source: string;
  externalId?: string | null;
  status: string;
  totalDebit: string;
  totalCredit: string;
  lineCount: number;
  lines?: Array<{
    accountCode: string;
    baseDebit: string;
    baseCredit: string;
    memo?: string | null;
  }>;
}

export interface SodPolicy {
  id: string;
  effect: string;
  thresholdAmount: string;
  requiredApprovals: number;
  separateRequester: boolean;
  active: boolean;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { detail?: string; error?: string }).detail
      ?? (data as { error?: string }).error
      ?? `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export const ledgerClient = {
  listLedgers: () => reqJson<{ ledgers: LedgerSummary[] }>('/api/ledger/list'),
  createLedger: (body: { name: string; base_currency: string; chart_template: string; fiscal_year_start_month?: number }) =>
    reqJson<{ id: string; name: string }>('/api/ledger/create', { method: 'POST', body: JSON.stringify(body) }),
  listAccounts: (id: string) => reqJson<{ accounts: LedgerAccount[] }>(`/api/ledger/${encodeURIComponent(id)}/accounts`),
  listEntries: (id: string, limit = 100) =>
    reqJson<{ entries: LedgerEntryRow[] }>(`/api/ledger/${encodeURIComponent(id)}/entries?limit=${limit}`),
  postEntry: (id: string, body: { entry_date: string; memo: string; lines: Array<{ account_code: string; debit?: string; credit?: string }> }) =>
    reqJson<LedgerEntryRow>(`/api/ledger/${encodeURIComponent(id)}/entries`, { method: 'POST', body: JSON.stringify(body) }),
  reverseEntry: (id: string, entryId: string, memo = '') =>
    reqJson<LedgerEntryRow>(`/api/ledger/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ memo }),
    }),
  trialBalance: (id: string) => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/trial-balance`),
  balanceSheet: (id: string) => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/balance-sheet`),
  incomeStatement: (id: string) => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/income-statement`),
  cashFlow: (id: string, method: 'direct' | 'indirect' = 'direct') =>
    reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/cash-flow?method=${method}`),
  equityStatement: (id: string) => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/equity-statement`),
  aging: (id: string, kind: 'AR' | 'AP') => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/aging?kind=${kind}`),
  suspense: (id: string) => reqJson<{ accountCode: string; netBalance: string; itemCount: number; items: Array<Record<string, unknown>> }>(
    `/api/ledger/${encodeURIComponent(id)}/suspense`,
  ),
  reclassifySuspense: (id: string, body: { entry_date: string; target_account: string; amount: string; direction: 'DEBIT_EXPENSE' | 'CREDIT_INCOME'; memo?: string }) =>
    reqJson<LedgerEntryRow>(`/api/ledger/${encodeURIComponent(id)}/suspense/reclassify`, { method: 'POST', body: JSON.stringify(body) }),
  closePreview: (id: string) => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/close/preview`, { method: 'POST', body: JSON.stringify({}) }),
  auditVerify: (id: string) => reqJson<{ ok?: boolean; status: string; checked?: number; head?: string }>(
    `/api/ledger/${encodeURIComponent(id)}/audit/verify`,
  ),
  exportPack: (id: string, format: 'journal_csv' | 'trial_balance_csv' | 'json' | 'xbrl' | 'statement_pack_html') =>
    reqJson<{ filename: string; contentType: string; content: string }>(`/api/ledger/${encodeURIComponent(id)}/export?format=${format}`),
  auditPackage: (id: string) =>
    reqJson<{ filename: string; contentType: string; contentBase64: string; sha256: string; byteSize: number }>(
      `/api/ledger/${encodeURIComponent(id)}/audit-package`,
    ),
  runway: (id: string) => reqJson<Record<string, unknown>>(`/api/ledger/${encodeURIComponent(id)}/runway`),
};

export const sodClient = {
  listPolicies: () => reqJson<{ policies: SodPolicy[] }>('/api/sod/policies'),
  setPolicy: (body: { effect: string; threshold_amount: string; required_approvals: number; separate_requester: boolean }) =>
    reqJson<SodPolicy>('/api/sod/policies', { method: 'POST', body: JSON.stringify(body) }),
  deletePolicy: (id: string) => reqJson<{ deactivated: boolean }>(`/api/sod/policies/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
