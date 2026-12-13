/**
 * Outbound Tool-Call Pair Repair (CopilotKit `ɵrepairToolCallPairs` pattern).
 *
 * Ensures every assistant `toolCalls` entry has a matching `role: "tool"`
 * message (synthesizing a cancelled/aborted placeholder if missing) and strips
 * orphaned `role: "tool"` messages whose `toolCallId` has no preceding call —
 * preventing provider 400 errors after a user hits Stop mid-tool-call.
 */

export interface WireToolCall {
  id: string;
  name: string;
  args?: unknown;
}

export interface WireMessage {
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  toolCallId?: string;
  toolCalls?: WireToolCall[];
}

export function repairToolCallPairs(messages: readonly WireMessage[]): WireMessage[] {
  const knownCallIds = new Set<string>();
  const answeredCallIds = new Set<string>();

  for (const msg of messages) {
    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.id) knownCallIds.add(tc.id);
      }
    }
    if (msg.role === 'tool' && msg.toolCallId) {
      answeredCallIds.add(msg.toolCallId);
    }
  }

  const out: WireMessage[] = [];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      if (!msg.toolCallId || !knownCallIds.has(msg.toolCallId)) {
        continue; // Drop orphaned tool result
      }
      out.push(msg);
      continue;
    }

    out.push(msg);
    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.id && !answeredCallIds.has(tc.id)) {
          out.push({
            role: 'tool',
            toolCallId: tc.id,
            content: JSON.stringify({ status: 'interrupted', reason: 'Tool call ended without a result.' }),
          });
          answeredCallIds.add(tc.id);
        }
      }
    }
  }

  return out;
}
