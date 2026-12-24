// Options Lab BROWSER client: thin fetch over the Python `/options/*` routes.
// No analytics live here; Python computes every number and TypeScript renders it.

export interface OptionLeg {
  type: 'call' | 'put';
  side?: 'long' | 'short';
  strike: number;
  premium?: number;
  quantity?: number;
  expiration?: string;
}

export interface OptionStrategyRecord {
  strategyId: string;
  name: string;
  underlying?: string;
  description?: string;
  legs: OptionLeg[];
  assumptions?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface OptionsAnalysis {
  model?: string;
  strategyId?: string;
  name?: string;
  payoffCurve?: Array<{ spot: number; pnl: number }>;
  greeks?: Record<string, number | null>;
  breakevens?: number[];
  maxProfit?: number | null;
  maxLoss?: number | null;
  labels?: Record<string, string>;
  notes?: string[];
  [key: string]: unknown;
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

export async function optionsCapabilities(): Promise<{
  available: boolean;
  analytics: string[];
  models: string[];
  labels: string[];
}> {
  return api('/api/options/capabilities');
}

export async function listOptionStrategies(): Promise<OptionStrategyRecord[]> {
  const body = await api<{ strategies: OptionStrategyRecord[] }>('/api/options/strategies');
  return body.strategies ?? [];
}

export async function createOptionStrategy(input: {
  name: string;
  underlying?: string;
  description?: string;
  legs: OptionLeg[];
}): Promise<OptionStrategyRecord> {
  const body = await api<{ strategy: OptionStrategyRecord }>('/api/options/strategies', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return body.strategy;
}

export async function deleteOptionStrategy(id: string): Promise<void> {
  await api(`/api/options/strategies/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function analyzeOptionStrategy(
  id: string,
  input: {
    spotMin: number;
    spotMax: number;
    points?: number;
    timeToExpiry: number;
    iv?: number;
    valuationSpot?: number;
  },
): Promise<OptionsAnalysis> {
  return api<OptionsAnalysis>(
    `/api/options/strategies/${encodeURIComponent(id)}/analyze`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function optionExportUrl(id: string, format: 'json' | 'csv', query: {
  spotMin: number; spotMax: number; timeToExpiry: number; iv?: number;
}): string {
  const params = new URLSearchParams({
    format,
    spotMin: String(query.spotMin),
    spotMax: String(query.spotMax),
    timeToExpiry: String(query.timeToExpiry),
  });
  if (query.iv !== undefined) params.set('iv', String(query.iv));
  return `/api/options/strategies/${encodeURIComponent(id)}/export?${params.toString()}`;
}
