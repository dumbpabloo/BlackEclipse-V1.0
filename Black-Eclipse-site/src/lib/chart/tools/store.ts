// Client store for Chart Tools. The Python runtime is authoritative; the
// built-in examples are merged in so the Charts page works even when the
// runtime is briefly unavailable.

import { CHART_TOOL_EXAMPLES, exampleAsRecord } from './examples';
import type {
  ChartToolAttachment, ChartToolBar, ChartToolRecord, ChartToolSnapshot, ModelBundleOutput,
} from './types';

export interface ChartLayoutPatch {
  revision: number;
  patch: Record<string, unknown>;
  updatedAt?: string;
}

export interface ChartToolSnapshotResponse {
  tools: ChartToolRecord[];
  attachments: ChartToolAttachment[];
  examples?: unknown[];
  models?: ChartToolRecord[];
  layoutPatch?: ChartLayoutPatch | null;
  ok: boolean;
  error?: string;
}

export async function fetchChartTools(): Promise<ChartToolSnapshotResponse> {
  try {
    const res = await fetch('/api/chart-tools', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      tools?: ChartToolRecord[];
      attachments?: ChartToolAttachment[];
      models?: ChartToolRecord[];
      layoutPatch?: ChartLayoutPatch | null;
      error?: string;
    };
    return {
      tools: Array.isArray(body.tools) ? body.tools : [],
      attachments: Array.isArray(body.attachments) ? body.attachments : [],
      models: Array.isArray(body.models) ? body.models : [],
      layoutPatch: body.layoutPatch ?? null,
      ok: true,
    };
  } catch (err) {
    return {
      tools: [],
      attachments: [],
      models: [],
      ok: false,
      error: err instanceof Error ? err.message : 'chart tools unavailable',
    };
  }
}

export function builtinToolRecords(): ChartToolRecord[] {
  return CHART_TOOL_EXAMPLES.map(exampleAsRecord);
}

/** Active user tools + built-in examples/models, de-duplicated with user tools winning. */
export function mergeChartToolRecords(
  userTools: ChartToolRecord[],
  builtinModels: ChartToolRecord[] = [],
): ChartToolRecord[] {
  const map = new Map<string, ChartToolRecord>();
  for (const example of builtinToolRecords()) map.set(example.slug, example);
  for (const model of builtinModels) {
    if (model?.slug && model.manifest) map.set(model.slug, model);
  }
  for (const tool of userTools) {
    if (tool.status === 'active' || tool.status === 'tested') map.set(tool.slug, tool);
  }
  return [...map.values()];
}

export async function attachChartTool(payload: {
  slug: string;
  placement?: 'overlay' | 'pane' | 'dock';
  params?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  instanceId?: string;
}): Promise<ChartToolAttachment | null> {
  try {
    const res = await fetch('/api/chart-tools/attach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { attachment?: ChartToolAttachment };
    return body.attachment ?? null;
  } catch {
    return null;
  }
}

export async function detachChartTool(instanceId: string): Promise<boolean> {
  try {
    const res = await fetch('/api/chart-tools/detach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ackChartLayoutPatch(revision: number): Promise<boolean> {
  try {
    const res = await fetch('/api/chart-tools/layout/ack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface PublishedChartState {
  symbol: string;
  market: string;
  timeframe: string;
  chartType: string;
  capabilities: ChartToolSnapshot['capabilities'];
  tools: Array<{ slug: string; placement: string; params?: Record<string, unknown> }>;
  indicators: Array<{ id: string; settings: Record<string, unknown> }>;
  drawings?: Array<Record<string, unknown>>;
  visibleRange: { from?: number; to?: number; count?: number } | null;
  barCount?: number;
}

export async function computePythonModel(
  slug: string,
  payload: {
    symbol: string;
    market: string;
    timeframe: string;
    bars: ChartToolBar[];
    orderflow?: Record<string, unknown>;
    params?: Record<string, unknown>;
    instanceId?: string;
    version?: string;
    useCache?: boolean;
    freshness?: string;
    source?: string;
  },
  signal?: AbortSignal,
): Promise<{ bundle: ModelBundleOutput | null; error?: string }> {
  try {
    const res = await fetch(`/api/chart-tools/${encodeURIComponent(slug)}/compute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as {
      bundle?: ModelBundleOutput;
      detail?: { message?: string } | string;
      error?: string;
    };
    if (!res.ok || !body.bundle) {
      const msg = typeof body.detail === 'string'
        ? body.detail
        : body.detail?.message ?? body.error ?? `HTTP ${res.status}`;
      return { bundle: null, error: msg };
    }
    return { bundle: body.bundle };
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      return { bundle: null };
    }
    return { bundle: null, error: err instanceof Error ? err.message : 'compute failed' };
  }
}

export async function saveChartToolVersion(
  slug: string,
  payload: { manifest?: Record<string, unknown>; source: { source: string } | Record<string, unknown> },
): Promise<{ ok: boolean; tool?: ChartToolRecord; error?: string }> {
  try {
    const res = await fetch(`/api/chart-tools/${encodeURIComponent(slug)}/update`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as {
      tool?: ChartToolRecord;
      detail?: { message?: string } | string;
      error?: string;
    };
    if (!res.ok || !body.tool) {
      const msg = typeof body.detail === 'string'
        ? body.detail
        : body.detail?.message ?? body.error ?? `HTTP ${res.status}`;
      return { ok: false, error: msg };
    }
    return { ok: true, tool: body.tool };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'update failed' };
  }
}

export async function publishChartState(state: PublishedChartState): Promise<boolean> {
  try {
    const res = await fetch('/api/chart-tools/state', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Build the snapshot passed to Chart Tools from the Charts page's live data. */
export function buildChartToolSnapshot(input: {
  symbol: string;
  market: string;
  timeframe: string;
  bars: Array<{ date?: string; time?: number; open: number | null; high: number | null; low: number | null; close: number; volume?: number | null }>;
  trades?: Array<{ ts: number; price: number; qty: number; side: 'buy' | 'sell' }>;
  depth?: { bids?: Array<{ price: number; qty: number }>; asks?: Array<{ price: number; qty: number }>; ts?: number; available?: boolean; venue?: string | null } | null;
  liquidations?: Array<{ ts: number; price: number; qty: number; side: 'long' | 'short' }>;
  capabilities: ChartToolSnapshot['capabilities'];
  source?: string;
  freshness?: string;
  visible?: { from?: number; to?: number; count?: number } | null;
}): ChartToolSnapshot {
  const bars: ChartToolBar[] = [];
  for (const bar of input.bars) {
    const time = typeof bar.time === 'number' && Number.isFinite(bar.time)
      ? bar.time
      : bar.date ? Date.parse(`${bar.date}T00:00:00Z`) : Number.NaN;
    if (!Number.isFinite(time)) continue;
    if (bar.close == null || !Number.isFinite(bar.close)) continue;
    bars.push({
      time,
      open: bar.open ?? bar.close,
      high: bar.high ?? bar.close,
      low: bar.low ?? bar.close,
      close: bar.close,
      volume: bar.volume ?? undefined,
    });
  }
  const depth = input.depth && input.depth.available !== false
    ? { bids: input.depth.bids ?? [], asks: input.depth.asks ?? [], ts: input.depth.ts }
    : null;
  return {
    identity: { symbol: input.symbol, market: input.market, venue: input.depth?.venue ?? undefined, timeframe: input.timeframe },
    capabilities: input.capabilities,
    provenance: {
      source: input.source ?? 'eclipse',
      retrievedAt: new Date().toISOString(),
      freshness: input.freshness ?? 'live',
      reason: input.capabilities.reason ?? null,
      derived: input.capabilities.derived,
    },
    bars,
    trades: input.trades,
    depth,
    liquidations: input.liquidations,
    visible: input.visible ? { from: input.visible.from ?? 0, to: input.visible.to ?? 0, count: input.visible.count ?? 0 } : undefined,
  };
}
