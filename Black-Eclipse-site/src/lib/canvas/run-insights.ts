// ─── Run insights from the event transcript (W24) ───────────────────────────
// The runtime writes a `codeMode` record on each `tool.completed` for a
// `tool_code` call. This module turns that into one honest badge; it never
// infers "code mode" from step counts or timings.

export interface RunEventLike {
  type: string;
  data?: Record<string, unknown>;
}

export interface CodeModeBadge {
  programs: number;
  bridgedToolCalls: number;
  durationMs: number;
  label: string;
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
}

export function codeModeBadge(events: readonly RunEventLike[]): CodeModeBadge | null {
  let programs = 0;
  let bridgedToolCalls = 0;
  let durationMs = 0;
  for (const event of events) {
    if (event.type !== 'tool.completed') continue;
    const record = event.data?.codeMode;
    if (!record || typeof record !== 'object') continue;
    const value = record as Record<string, unknown>;
    programs += asNumber(value.codeCalls);
    bridgedToolCalls += asNumber(value.bridgedToolCalls);
    durationMs += asNumber(value.durationMs);
  }
  if (programs === 0) return null;
  const calls = bridgedToolCalls ? ` · ${bridgedToolCalls} tool calls` : '';
  return {
    programs,
    bridgedToolCalls,
    durationMs,
    label: programs === 1 ? `code${calls}` : `code ×${programs}${calls}`,
  };
}
