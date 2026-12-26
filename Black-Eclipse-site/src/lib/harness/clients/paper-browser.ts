// Forward paper-trading BROWSER client: thin fetch over the Python `/paper/*`
// routes. The ledger is simulation-only; no broker route is ever called here.

export interface PaperAccountView {
  accountId: string;
  name?: string;
  baseCurrency?: string;
  initialCash?: number;
  cash: number;
  realizedPnl: number;
  createdAt?: string;
  updatedAt?: string;
  positions?: Array<{
    symbol: string;
    quantity: number;
    avgCost: number;
    market?: string;
    tokenId?: string;
    outcome?: string;
  }>;
  binding?: Record<string, unknown> | null;
}

export interface PaperOrderView {
  orderId: string;
  symbol: string;
  side: string;
  quantity: number;
  orderType?: string;
  status: string;
  filledQuantity?: number;
  filledPrice?: number | null;
  reason?: string | null;
  market?: string;
  tokenId?: string;
  outcome?: string;
  createdAt?: string;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    detail?: string | { code?: string; message?: string };
  };
  if (!res.ok) {
    const detail = body.detail;
    const message = typeof detail === 'string'
      ? detail
      : detail?.message ?? body.error ?? `request failed (${res.status})`;
    throw new Error(message);
  }
  return body;
}

export async function paperCapabilities(): Promise<{
  available: boolean;
  mode: string;
  simulation: boolean;
  liveBrokerAccess: boolean;
}> {
  return api('/api/paper/capabilities');
}

export async function listPaperAccounts(): Promise<PaperAccountView[]> {
  const body = await api<{ accounts: PaperAccountView[] }>('/api/paper/accounts');
  return body.accounts ?? [];
}

export async function createPaperAccount(input: {
  name: string;
  initialCash: number;
  baseCurrency?: string;
}): Promise<PaperAccountView> {
  return api<PaperAccountView>('/api/paper/accounts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getPaperAccount(accountId: string): Promise<PaperAccountView> {
  return api<PaperAccountView>(`/api/paper/accounts/${encodeURIComponent(accountId)}`);
}

export async function listPaperOrders(accountId: string): Promise<PaperOrderView[]> {
  const body = await api<{ orders: PaperOrderView[] }>(
    `/api/paper/accounts/${encodeURIComponent(accountId)}/orders`,
  );
  return body.orders ?? [];
}

export async function submitPaperOrder(accountId: string, input: {
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  orderType?: 'market' | 'limit' | 'stop';
  limitPrice?: number;
  stopPrice?: number;
  price?: number;
  commission?: number;
  idempotencyKey?: string;
}): Promise<PaperOrderView> {
  return api<PaperOrderView>(
    `/api/paper/accounts/${encodeURIComponent(accountId)}/orders`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function markPaperAccount(
  accountId: string,
  prices: Record<string, number>,
): Promise<{ nav: number; drawdown: number }> {
  return api(`/api/paper/accounts/${encodeURIComponent(accountId)}/marks`, {
    method: 'POST',
    body: JSON.stringify({ prices }),
  });
}

export async function reconcilePaperAccount(accountId: string): Promise<{
  ok: boolean;
  differences: unknown[];
}> {
  return api(`/api/paper/accounts/${encodeURIComponent(accountId)}/reconcile`, {
    method: 'POST',
  });
}

export function paperExportUrl(accountId: string, format: 'json' | 'csv'): string {
  return `/api/paper/accounts/${encodeURIComponent(accountId)}/export?format=${format}`;
}
