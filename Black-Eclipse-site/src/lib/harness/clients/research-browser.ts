// Client-safe Research Mode browser API. Calls go through the front door
// `/api/autonomy/*` passthrough to Python `/autonomy/*` (operator-gated).

export type ResearchStatusValue = 'active' | 'paused' | 'stopped' | 'completed' | 'blocked';
export type ResearchPhaseValue = 'idle' | 'work' | 'reviewing' | 'waiting';

export interface ResearchSession {
  id: string;
  sessionId: string;
  goal: string;
  status: ResearchStatusValue;
  phase: ResearchPhaseValue;
  workspaceId?: string | null;
  workTurns: number;
  reviewTurns: number;
  quietWakes: number;
  lastWakeAt?: string | null;
  nextWakeAt?: string | null;
  stopReason?: string | null;
  reportArtifactId?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string;
  budget: Record<string, unknown>;
  usage: Record<string, unknown>;
}

export interface ResearchTurn {
  id: string;
  ordinal: number;
  kind: 'work' | 'review';
  trigger: string;
  taskId?: string | null;
  runId?: string | null;
  status: string;
  summary?: Record<string, unknown>;
  error?: string | null;
  createdAt: string;
  finishedAt?: string | null;
}

export interface ResearchReview {
  id: string;
  verdict: 'continue' | 'done' | 'blocked' | 'wait';
  recommendedMove: 'refine' | 'pivot' | 'raise_bar' | 'wait' | 'stop';
  summary: string;
  nextIdea?: string | null;
  evidenceRefs: string[];
  createdAt: string;
}

export interface ResearchGrantView {
  id: string;
  status: string;
  tools: string[];
  expiresAt?: string | null;
  uses: number;
  approvalId?: string | null;
}

export type ResearchModeValue = 'off' | 'shadow' | 'on';

export interface ResearchGrantRow extends ResearchGrantView {
  researchId: string;
  sessionId: string;
  goal?: string | null;
  workspaceId?: string | null;
  limits?: Record<string, unknown>;
  revokedAt?: string | null;
  revokedBy?: string | null;
  sessionStatus?: ResearchStatusValue | null;
}

export interface ResearchStatusView {
  active: boolean;
  mode?: ResearchModeValue;
  session: ResearchSession | null;
  budgetView?: Record<string, unknown>;
  turns: ResearchTurn[];
  reviews: ResearchReview[];
  grant?: ResearchGrantView | null;
  latestReview?: ResearchReview | null;
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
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

export async function getResearchStatus(sessionId: string): Promise<ResearchStatusView> {
  return request<ResearchStatusView>(
    `/api/autonomy/research/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'GET' },
  );
}

export interface StartResearchPayload {
  goal: string;
  budget?: Record<string, unknown>;
  workspaceId?: string;
  reviewerModel?: string;
  provider?: string;
  model?: string;
  baseUrl?: string;
}

export async function startResearch(sessionId: string, payload: StartResearchPayload): Promise<ResearchStatusView> {
  const body = await request<{ success: boolean } & ResearchStatusView>(
    `/api/autonomy/research/sessions/${encodeURIComponent(sessionId)}/start`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
  return body;
}

export async function pauseResearch(sessionId: string, reason = 'operator paused'): Promise<ResearchStatusView> {
  return request<ResearchStatusView>(
    `/api/autonomy/research/sessions/${encodeURIComponent(sessionId)}/pause`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export async function resumeResearch(sessionId: string): Promise<ResearchStatusView> {
  return request<ResearchStatusView>(
    `/api/autonomy/research/sessions/${encodeURIComponent(sessionId)}/resume`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function stopResearch(sessionId: string, reason = 'operator stopped'): Promise<ResearchStatusView> {
  return request<ResearchStatusView>(
    `/api/autonomy/research/sessions/${encodeURIComponent(sessionId)}/stop`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export async function listResearchGrants(limit = 50): Promise<ResearchGrantRow[]> {
  const body = await request<{ grants?: ResearchGrantRow[] }>(
    `/api/autonomy/research/grants?limit=${Math.max(1, Math.min(200, limit))}`,
    { method: 'GET' },
  );
  return body.grants ?? [];
}

export async function revokeResearchGrant(
  grantId: string, reason = 'operator revoked grant from permissions UI',
): Promise<{ success: boolean; revoked: number; grant: ResearchGrantRow | null }> {
  return request(
    `/api/autonomy/research/grants/${encodeURIComponent(grantId)}/revoke`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}
