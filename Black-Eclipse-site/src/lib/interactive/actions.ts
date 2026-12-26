// Host-action messages from a sandboxed interactive widget.
//
// The widget is untrusted: the host never executes what it sends. This module
// parses the narrow, allowlisted action vocabulary ("ask" and "open-link") from
// the widget's postMessage payload and bounds both before the host acts on them.

export const INTERACTIVE_ASK_MAX_CHARS = 4_000;
export const INTERACTIVE_URL_MAX_CHARS = 2_048;

export interface InteractiveAskAction {
  action: 'ask';
  prompt: string;
}

export interface InteractiveOpenLinkAction {
  action: 'open-link';
  url: string;
}

export type InteractiveAction = InteractiveAskAction | InteractiveOpenLinkAction;

export interface InteractiveActionMessage {
  type: 'eclipse:action';
  action?: unknown;
  prompt?: unknown;
  url?: unknown;
}

/** Accept only http(s) URLs with no embedded credentials, bounded in length. */
export function parseInteractiveUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > INTERACTIVE_URL_MAX_CHARS) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const href = parsed.toString();
  return href.length <= INTERACTIVE_URL_MAX_CHARS ? href : null;
}

/**
 * Parse one postMessage payload into an allowlisted action, or null. The nonce
 * and source-window checks stay in `InteractiveFrame` — this only validates the
 * action body.
 */
export function parseInteractiveAction(message: unknown): InteractiveAction | null {
  if (!message || typeof message !== 'object') return null;
  const raw = message as InteractiveActionMessage;
  if (raw.type !== 'eclipse:action') return null;

  if (raw.action === 'ask') {
    if (typeof raw.prompt !== 'string') return null;
    const prompt = raw.prompt.trim().slice(0, INTERACTIVE_ASK_MAX_CHARS);
    return prompt ? { action: 'ask', prompt } : null;
  }

  if (raw.action === 'open-link') {
    const url = parseInteractiveUrl(raw.url);
    return url ? { action: 'open-link', url } : null;
  }

  return null;
}
