// ── Server conversations client ──────────────────────────────────────────────
// The group-room UI reads/writes the Python conversation service through the
// /api/conversations proxy. No room/message transport lives here.

'use client';

export type ConversationPolicy =
  | 'broadcast'
  | 'routed'
  | 'round_robin'
  | 'roundtable'
  | 'debate'
  | 'pitch_room';

export interface ConversationBotRef {
  id: string;
  name: string;
  description?: string;
  joinedAt?: string | null;
}

export interface ServerConversation {
  id: string;
  name: string;
  owner: string;
  projectId?: string | null;
  turnPolicy: ConversationPolicy;
  rrCursor?: number;
  image?: string | null;
  createdAt: string;
  updatedAt?: string;
  memberIds: string[];
  members?: ConversationBotRef[];
  pendingBots?: ConversationBotRef[];
  messageCount?: number;
}

export interface ServerConversationMessage {
  id: string;
  seq: number;
  role: string;
  botId?: string | null;
  authorId?: string | null;
  authorName?: string | null;
  content: string;
  createdAt: string;
  at?: string;
  status?: 'pending' | 'running' | 'done' | 'failed' | string;
  error?: string | null;
  taskId?: string | null;
  runId?: string | null;
  teamRunId?: string | null;
  metadata?: Record<string, unknown>;
}

const TIMEOUT_MS = 15_000;

async function request<T>(url: string, init?: RequestInit, timeout = TIMEOUT_MS): Promise<T> {
  if (typeof window === 'undefined') throw new Error('offline');
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(timeout),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string; detail?: unknown };
  if (!res.ok) {
    const detail = body?.detail;
    const message = typeof detail === 'object' && detail && 'message' in detail
      ? String((detail as { message?: unknown }).message)
      : body?.error || `request failed (${res.status})`;
    const error = new Error(message) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return body;
}

export async function listConversations(): Promise<ServerConversation[]> {
  const body = await request<{ conversations?: ServerConversation[] }>('/api/conversations');
  return Array.isArray(body.conversations) ? body.conversations : [];
}

export async function fetchConversation(id: string): Promise<{
  conversation: ServerConversation;
  messages: ServerConversationMessage[];
}> {
  const body = await request<{
    conversation: ServerConversation;
    messages?: ServerConversationMessage[];
  }>(`/api/conversations/${encodeURIComponent(id)}?limit=2000`);
  return { conversation: body.conversation, messages: body.messages ?? [] };
}

export async function createConversation(input: {
  id?: string;
  name: string;
  memberIds?: string[];
  members?: 'all' | string[];
  allBots?: boolean;
  turnPolicy?: ConversationPolicy;
  image?: string | null;
}): Promise<ServerConversation> {
  const body = await request<{ conversation: ServerConversation }>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return body.conversation;
}

export async function updateConversation(
  id: string,
  patch: {
    name?: string;
    turnPolicy?: ConversationPolicy;
    image?: string | null;
    addMemberIds?: string[];
    removeMemberIds?: string[];
    memberIds?: string[];
    allBots?: boolean;
  },
): Promise<ServerConversation> {
  const body = await request<{ conversation: ServerConversation }>(
    `/api/conversations/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(patch) },
  );
  return body.conversation;
}

export async function setConversationMembers(
  id: string,
  input: { add?: string[]; remove?: string[]; allBots?: boolean },
): Promise<ServerConversation> {
  const body = await request<{ conversation: ServerConversation }>(
    `/api/conversations/${encodeURIComponent(id)}/members`,
    { method: 'PUT', body: JSON.stringify(input) },
  );
  return body.conversation;
}

export async function deleteConversation(id: string): Promise<void> {
  await request(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function clearConversationMessages(id: string): Promise<void> {
  await request(`/api/conversations/${encodeURIComponent(id)}/messages`, { method: 'DELETE' });
}

export async function postConversationMessage(
  id: string,
  content: string,
  input?: { policy?: ConversationPolicy; targetBotId?: string | null },
): Promise<{
  conversation: ServerConversation;
  messages: ServerConversationMessage[];
  operatorMessage?: ServerConversationMessage;
  targets?: string[];
  policy?: string;
  turnRoot?: string;
}> {
  const body = await request<{
    conversation: ServerConversation;
    messages?: ServerConversationMessage[];
    operatorMessage?: ServerConversationMessage;
    targets?: string[];
    policy?: string;
    turnRoot?: string;
  }>(`/api/conversations/${encodeURIComponent(id)}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      content,
      policy: input?.policy,
      targetBotId: input?.targetBotId ?? undefined,
    }),
  });
  return {
    conversation: body.conversation,
    messages: body.messages ?? [],
    operatorMessage: body.operatorMessage,
    targets: body.targets,
    policy: body.policy,
    turnRoot: body.turnRoot,
  };
}
