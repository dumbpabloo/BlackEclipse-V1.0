// Host-action messages from a sandboxed interactive widget.
//
// The widget is untrusted: the host never executes what it sends. This module
// parses the narrow, allowlisted action vocabulary (currently only "ask") from
// the widget's postMessage payload and bounds the prompt before the host turns
// it into a follow-up chat turn.

export const INTERACTIVE_ASK_MAX_CHARS = 4_000;

export interface InteractiveAskAction {
  action: 'ask';
  prompt: string;
}

export interface InteractiveActionMessage {
  type: 'eclipse:action';
  action?: unknown;
  prompt?: unknown;
}

/**
 * Parse one postMessage payload into an allowlisted action, or null. The nonce
 * and source-window checks stay in `InteractiveFrame` — this only validates the
 * action body.
 */
export function parseInteractiveAction(message: unknown): InteractiveAskAction | null {
  if (!message || typeof message !== 'object') return null;
  const raw = message as InteractiveActionMessage;
  if (raw.type !== 'eclipse:action' || raw.action !== 'ask') return null;
  if (typeof raw.prompt !== 'string') return null;
  const prompt = raw.prompt.trim().slice(0, INTERACTIVE_ASK_MAX_CHARS);
  return prompt ? { action: 'ask', prompt } : null;
}
