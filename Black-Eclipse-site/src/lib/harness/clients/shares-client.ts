// ─── Share-link client (W14 UI) ──────────────────────────────────────────────
// Browser-safe calls over the runtime's `/shares` routes. The token is returned
// ONCE at creation; it is never listed again, so the dialog must show it then.

export interface ShareLinkView {
  id: string;
  artifactId: string;
  name: string;
  allowComments: boolean;
  expiresAt: string;
  createdAt?: string;
  revokedAt?: string | null;
  lastAccessAt?: string | null;
  accessCount?: number;
}

export interface ShareCommentView {
  id: string;
  shareId: string;
  artifactId: string;
  anchorKind: 'pdf_page' | 'chart_point' | 'html_element' | string;
  anchor: Record<string, unknown>;
  body: string;
  status: 'open' | 'queued' | string;
  runId?: string | null;
  createdAt: string;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { cache: 'no-store', ...init });
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    detail?: { message?: string; code?: string } | string;
  };
  if (!res.ok) {
    const message =
      typeof body.detail === 'object' && body.detail && 'message' in body.detail
        ? String(body.detail.message)
        : typeof body.detail === 'string'
          ? body.detail
          : body.error ?? `request failed (${res.status})`;
    throw new Error(message);
  }
  return body;
}

export async function createShare(
  artifactId: string,
  options: { ttlSeconds?: number; allowComments?: boolean } = {},
): Promise<{ share: ShareLinkView; token: string }> {
  return request<{ share: ShareLinkView; token: string }>('/api/harness/shares', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      artifactId,
      ttlSeconds: options.ttlSeconds ?? 7 * 24 * 3600,
      allowComments: Boolean(options.allowComments),
    }),
  });
}

export async function listShares(): Promise<ShareLinkView[]> {
  const body = await request<{ shares: ShareLinkView[] }>('/api/harness/shares');
  return body.shares ?? [];
}

export async function revokeShare(id: string): Promise<ShareLinkView> {
  const body = await request<{ share: ShareLinkView }>(
    `/api/harness/shares/${encodeURIComponent(id)}/revoke`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
  );
  return body.share;
}

export async function listShareComments(shareId: string): Promise<ShareCommentView[]> {
  const body = await request<{ comments: ShareCommentView[] }>(
    `/api/harness/shares/${encodeURIComponent(shareId)}/comments`,
  );
  return body.comments ?? [];
}

export async function addShareComment(
  shareId: string,
  body: string,
  anchor: Record<string, unknown>,
): Promise<ShareCommentView> {
  const result = await request<{ comment: ShareCommentView }>(
    `/api/harness/shares/${encodeURIComponent(shareId)}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, anchor }),
    },
  );
  return result.comment;
}

export async function queueShareComment(
  shareId: string,
  commentId: string,
): Promise<{ comment: ShareCommentView; prompt: string }> {
  return request<{ comment: ShareCommentView; prompt: string }>(
    `/api/harness/shares/${encodeURIComponent(shareId)}/comments/${encodeURIComponent(commentId)}/queue`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
  );
}


/** Send a FRESH share link for this artifact to a configured channel. */
export async function deliverShare(
  shareId: string,
  kind: string,
  externalChat: string,
): Promise<{ success: boolean; url: string; delivery: Record<string, unknown>; share: ShareLinkView }> {
  return request(`/api/harness/shares/${encodeURIComponent(shareId)}/deliver`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, externalChat }),
  });
}
