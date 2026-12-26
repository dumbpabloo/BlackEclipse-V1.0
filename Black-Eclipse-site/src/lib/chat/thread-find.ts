/**
 * Pure Find-in-Thread search index covering message prose and optional
 * `.html.txt` sidecars from published inline visuals.
 */

export interface ThreadSearchableMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  visuals?: Array<{
    attachmentId: string;
    title: string;
    hasTextSidecar?: boolean;
  }>;
}

export interface ThreadFindMatch {
  messageId: string;
  source: 'prose' | 'visual';
  visualId?: string;
  label?: string;
  snippet: string;
}

function makeSnippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 36);
  const end = Math.min(text.length, index + length + 48);
  const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${raw}${end < text.length ? '…' : ''}`;
}

export function findInThread(
  messages: readonly ThreadSearchableMessage[],
  query: string,
  sidecarTexts: Readonly<Record<string, string>> = {},
): ThreadFindMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const needle = trimmed.toLowerCase();
  const matches: ThreadFindMatch[] = [];

  for (const msg of messages) {
    const body = msg.content || '';
    const idx = body.toLowerCase().indexOf(needle);
    if (idx !== -1) {
      matches.push({
        messageId: msg.id,
        source: 'prose',
        snippet: makeSnippet(body, idx, needle.length),
      });
    }

    for (const vis of msg.visuals ?? []) {
      const sidecar = sidecarTexts[vis.attachmentId] ?? '';
      if (!sidecar) continue;
      const vIdx = sidecar.toLowerCase().indexOf(needle);
      if (vIdx !== -1) {
        matches.push({
          messageId: msg.id,
          source: 'visual',
          visualId: vis.attachmentId,
          label: vis.title,
          snippet: makeSnippet(sidecar, vIdx, needle.length),
        });
      }
    }
  }
  return matches;
}

/**
 * Fetch the text sidecar for a visual. Uses the signed URL already on the
 * message when present, otherwise asks `/refresh` (operator-gated through the
 * desktop front door) for a fresh signature. Returns null on failure so callers
 * can retry instead of caching an empty string.
 */
export async function fetchVisualSidecarText(
  attachmentId: string,
  signedUrl?: string,
): Promise<string | null> {
  if (typeof fetch !== 'function' || !attachmentId) return null;
  try {
    let url =
      typeof signedUrl === 'string' && /[?&]sig=/.test(signedUrl) && /[?&]exp=/.test(signedUrl)
        ? signedUrl.split('#')[0]
        : '';
    if (!url) {
      const refreshed = await fetch(`/api/visuals/${encodeURIComponent(attachmentId)}/refresh`);
      if (!refreshed.ok) return null;
      const data = await refreshed.json();
      const next = data?.visualRender?.url;
      if (typeof next !== 'string' || !next) return null;
      url = next.split('#')[0];
    }
    const parsed = new URL(url, 'http://localhost');
    const sig = parsed.searchParams.get('sig') || '';
    const exp = parsed.searchParams.get('exp') || '';
    if (!sig || !exp) return null;
    const res = await fetch(
      `/api/visuals/${encodeURIComponent(attachmentId)}/text?${new URLSearchParams({ sig, exp })}`,
    );
    if (!res.ok) return null;
    return (await res.text()).slice(0, 65_536);
  } catch {
    return null;
  }
}
