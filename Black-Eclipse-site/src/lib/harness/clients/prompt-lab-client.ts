// Prompt Lab front door types and runtime calls. Kept OUT of evolution-client
// so the shared RSL client stays under the source-size ceiling. Every function
// reaches the Python runtime through the ONE operator-token request helper.

import { evolutionRequest as request } from "./evolution-client";

export interface PromptLabSignals {
  volumePerWeek: number;
  headroom: number;
  measurability: number;
  risk: number;
  confidence: number;
  estimatedCostUsd: number;
}

export interface PromptLabOpportunity {
  id: string;
  targetId: string;
  triggerKind: string;
  evidenceSignature: string;
  signals: PromptLabSignals;
  priority: number;
  eligible: boolean;
  reasons: string[];
  tier: number;
  window: string;
  status: string;
  shouldRun: boolean;
  createdAt: string;
}

export interface PromptLabTarget {
  id: string;
  kind: string;
  slot: string;
  baseText: string;
  immutablePrefix: string;
  immutableSuffix: string;
  maxChars: number;
  description: string;
  requiredInvariants: string[];
  optimizable: boolean;
}

export interface PromptLabCandidate {
  id: string;
  sessionId: string;
  step: number;
  targetId: string;
  text: string;
  digest: string;
  parentIds: string[];
  source: string;
  score: number | null;
  measured: boolean;
  runId: string | null;
  trials: number;
  costUsd: number | null;
  totalTokens: number | null;
  status: string;
  violations: string[];
  rationale: string;
  createdAt: string;
}

export interface PromptLabSession {
  id: string;
  status: string;
  step: number;
  target: PromptLabTarget;
  config: Record<string, unknown>;
  baselineScore: number | null;
  bestId: string | null;
  taskIds: string[];
  bestScore: number | null;
  stopReason: string;
  costUsd: number | null;
  totalTokens: number | null;
  stepRecords: Array<Record<string, unknown>>;
  trajectory: {
    targetId: string;
    scoreBuckets: number;
    candidates: PromptLabCandidate[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface PromptLabBinding {
  targetId: string;
  scope: string;
  variantId: string;
  variantVersion: string;
  activationState: "shadow" | "canary" | "active" | "rolled_back";
  evidenceRunIds: string[];
  rollbackTo: string;
  activatedBy: string;
  activatedAt: string;
  target?: PromptLabTarget;
  variantText?: string;
}

export interface PromptLabOpportunityInput {
  target: PromptLabTarget;
  triggerKind: string;
  evidenceSignature: string;
  signals: PromptLabSignals;
  window?: string;
  protectedByPolicy?: boolean;
}

export interface PromptLabSessionInput {
  target: PromptLabTarget;
  baseSnapshot?: Record<string, unknown>;
  dataset?: string;
  taskIds?: string[];
  split?: string;
  config?: Record<string, unknown>;
  live?: boolean;
  scorerModel?: Record<string, unknown>;
  optimizerModel?: Record<string, unknown>;
  exemplars?: Array<Record<string, unknown>>;
  stage?: boolean;
  stageSplit?: string;
  opportunityId?: string;
  agent?: string;
  /** Server-side only: resolve the stored provider key; never sent to Python. */
  useStoredModel?: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
}

export interface PromptLabSessionResult {
  success: boolean;
  session: PromptLabSession;
  staged?: Record<string, unknown> | null;
}

export async function listPromptLabOpportunities(
  input: { status?: string; limit?: number } = {},
): Promise<PromptLabOpportunity[]> {
  const params = new URLSearchParams();
  if (input.status) params.set("status", input.status);
  params.set("limit", String(input.limit ?? 50));
  const body = await request<{ opportunities: PromptLabOpportunity[] }>(
    `/evolution/prompt-lab/opportunities?${params.toString()}`,
    { method: "GET" },
  );
  return body.opportunities ?? [];
}

export async function createPromptLabOpportunity(
  input: PromptLabOpportunityInput,
): Promise<PromptLabOpportunity> {
  const body = await request<{ opportunity: PromptLabOpportunity }>(
    "/evolution/prompt-lab/opportunities",
    { method: "POST", body: JSON.stringify(input) },
  );
  return body.opportunity;
}

export async function listPromptLabSessions(limit = 50): Promise<PromptLabSession[]> {
  const body = await request<{ sessions: PromptLabSession[] }>(
    `/evolution/prompt-lab/sessions?limit=${encodeURIComponent(String(limit))}`,
    { method: "GET" },
  );
  return body.sessions ?? [];
}

export async function getPromptLabSession(id: string): Promise<PromptLabSession> {
  const body = await request<{ session: PromptLabSession }>(
    `/evolution/prompt-lab/sessions/${encodeURIComponent(id)}`,
    { method: "GET" },
  );
  return body.session;
}

export async function startPromptLabSession(
  input: PromptLabSessionInput,
): Promise<PromptLabSessionResult> {
  return request<PromptLabSessionResult>("/evolution/prompt-lab/sessions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function stagePromptLabSession(
  id: string,
  input: {
    baseSnapshot?: Record<string, unknown>;
    taskIds?: string[];
    split?: string;
    scope?: string;
    agent?: string;
  } = {},
): Promise<{ success: boolean; staged: Record<string, unknown> }> {
  return request<{ success: boolean; staged: Record<string, unknown> }>(
    `/evolution/prompt-lab/sessions/${encodeURIComponent(id)}/stage`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function listPromptLabBindings(
  targetId?: string,
): Promise<PromptLabBinding[]> {
  const query = targetId ? `?targetId=${encodeURIComponent(targetId)}` : "";
  const body = await request<{ bindings: PromptLabBinding[] }>(
    `/evolution/prompt-lab/bindings${query}`,
    { method: "GET" },
  );
  return body.bindings ?? [];
}

export async function savePromptLabBinding(
  input: PromptLabBinding,
): Promise<PromptLabBinding> {
  const body = await request<{ binding: PromptLabBinding }>(
    "/evolution/prompt-lab/bindings",
    { method: "POST", body: JSON.stringify(input) },
  );
  return body.binding;
}
