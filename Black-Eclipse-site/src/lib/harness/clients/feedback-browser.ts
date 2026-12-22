// Explicit message feedback — browser client for the /api/evolution/feedback
// proxy (Python FeedbackStore on agent-memory.db). This is the ONE bridge the
// chat surfaces use, so transcript and backend always send the same shape.

export type MessageFeedbackRating = 'up' | 'down';

export interface MessageFeedbackInput {
  messageId: string;
  /** null clears an earlier rating for this message. */
  rating: MessageFeedbackRating | null;
  chatId?: string;
  runId?: string;
  agentId?: string;
  reason?: string;
  comment?: string;
  prompt?: string;
  response?: string;
}

export interface MessageFeedbackRecord {
  messageId: string;
  chatId: string | null;
  runId: string | null;
  agentId: string | null;
  rating: MessageFeedbackRating;
  reason: string | null;
  comment: string | null;
  promptExcerpt: string | null;
  responseExcerpt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageFeedbackSummary {
  total: number;
  up: number;
  down: number;
  negativeRate: number | null;
  byReason: Record<string, number>;
  recentDown: Array<{
    messageId: string;
    chatId: string | null;
    runId: string | null;
    agentId: string | null;
    reason: string | null;
    comment: string | null;
    updatedAt: string;
  }>;
  generatedAt: string;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    cache: 'no-store',
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new Error(body.error || `feedback request failed (${res.status})`);
  return body;
}

/** Record, update, or clear (rating: null) one assistant-turn rating. */
export async function sendMessageFeedback(
  input: MessageFeedbackInput,
): Promise<{ feedback: MessageFeedbackRecord | null }> {
  return request('/api/evolution/feedback', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function getMessageFeedbackSummary(): Promise<MessageFeedbackSummary> {
  const body = await request<{ summary: MessageFeedbackSummary }>('/api/evolution/feedback/summary');
  return body.summary;
}
