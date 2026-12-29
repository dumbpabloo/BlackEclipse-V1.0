// Client-safe Experiments browser API over the existing `/api/experiments/*`
// Rust passthrough to Python `/experiments/*` (operator-gated).
//
// `GET /experiments` returns `{ success, tree: { rootId, tree: ExperimentTreeNode[], count } }`
// (see `python/harness/routers/experiments.py` + `experiments/service.py::tree`).

export interface ExperimentNode {
  id: string;
  name: string;
  hypothesis: string;
  parentId?: string | null;
  rootId: string;
  branch?: string;
  status: 'PLANNED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'ARCHIVED' | string;
  archived?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  children?: ExperimentNode[];
}

export interface ExperimentMetricRow {
  id: string;
  experimentId: string;
  name: string;
  value: number;
  unit?: string | null;
  status: string;
  comparison?: {
    delta?: number;
    outcome?: string;
  } | null;
}

interface ExperimentTreeEnvelope {
  rootId?: string | null;
  tree?: ExperimentNode[];
  count?: number;
}

interface ExperimentListResponse {
  success?: boolean;
  tree?: ExperimentTreeEnvelope | ExperimentNode[];
  experiments?: ExperimentNode[];
}

/** Flatten nested `children` arrays from `ExperimentService.tree()` safely (cycle-guarded). */
export function flattenExperimentTree(nodes: ExperimentNode[]): ExperimentNode[] {
  const out: ExperimentNode[] = [];
  const seen = new Set<string>();
  const walk = (list: ExperimentNode[]) => {
    for (const node of list) {
      if (!node || typeof node.id !== 'string' || seen.has(node.id)) continue;
      seen.add(node.id);
      const { children, ...rest } = node;
      out.push(rest);
      if (Array.isArray(children) && children.length > 0) {
        walk(children);
      }
    }
  };
  walk(nodes);
  return out;
}

async function request<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; detail?: unknown };
  if (!res.ok) {
    const detail = body?.detail;
    const message =
      typeof detail === 'object' && detail && typeof (detail as { message?: string }).message === 'string'
        ? (detail as { message: string }).message
        : typeof detail === 'string'
          ? detail
          : body?.error || `request failed (${res.status})`;
    throw new Error(message);
  }
  return body;
}

export async function listExperiments(rootId?: string): Promise<ExperimentNode[]> {
  const qs = rootId ? `?rootId=${encodeURIComponent(rootId)}` : '';
  const body = await request<ExperimentListResponse>(`/api/experiments${qs}`);
  if (Array.isArray(body.experiments)) {
    return flattenExperimentTree(body.experiments);
  }
  if (Array.isArray(body.tree)) {
    return flattenExperimentTree(body.tree);
  }
  if (body.tree && Array.isArray(body.tree.tree)) {
    return flattenExperimentTree(body.tree.tree);
  }
  return [];
}

export async function listExperimentMetrics(
  experimentId: string,
  okOnly = true,
): Promise<ExperimentMetricRow[]> {
  const qs = okOnly ? '?okOnly=true' : '';
  const body = await request<{ metrics?: ExperimentMetricRow[] }>(
    `/api/experiments/${encodeURIComponent(experimentId)}/metrics${qs}`,
  );
  return Array.isArray(body.metrics) ? body.metrics : [];
}
