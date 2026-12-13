/**
 * Frontend Tool Execution Loop (CopilotKit `RunHandler.processAgentResult` pattern).
 *
 * Executes matching local tools from `eclipseFrontendTools` with `AbortSignal`
 * support, yields a macrotask (`setTimeout(0)`) so React 18 commits state
 * updates and flushes `useEclipseContext` before the next LLM follow-up turn,
 * and caps recursive follow-ups at `MAX_FOLLOW_UP_DEPTH`.
 */

import { eclipseFrontendTools } from './registry';

export const MAX_FOLLOW_UP_DEPTH = 10;

export interface PendingFrontendToolCall {
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ExecutedFrontendToolResult {
  toolCallId: string;
  name: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  followUp: boolean;
}

export function waitForPendingFrameworkUpdates(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function executeFrontendTools(
  calls: readonly PendingFrontendToolCall[],
  signal?: AbortSignal,
): Promise<{
  results: ExecutedFrontendToolResult[];
  needsFollowUp: boolean;
}> {
  const results: ExecutedFrontendToolResult[] = [];
  let needsFollowUp = false;

  for (const call of calls) {
    if (signal?.aborted) {
      results.push({
        toolCallId: call.toolCallId,
        name: call.name,
        ok: false,
        error: 'Aborted',
        followUp: false,
      });
      continue;
    }

    const tool = eclipseFrontendTools.getTool(call.name);
    if (!tool || !tool.handler) {
      results.push({
        toolCallId: call.toolCallId,
        name: call.name,
        ok: false,
        error: `Frontend tool "${call.name}" is not registered.`,
        followUp: false,
      });
      continue;
    }

    try {
      const value = await tool.handler(call.args, signal);
      const followUp = tool.followUp !== false;
      if (followUp) needsFollowUp = true;
      results.push({
        toolCallId: call.toolCallId,
        name: call.name,
        ok: true,
        result: value,
        followUp,
      });
    } catch (err) {
      results.push({
        toolCallId: call.toolCallId,
        name: call.name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        followUp: false,
      });
    }
  }

  if (needsFollowUp) {
    await waitForPendingFrameworkUpdates();
  }

  return { results, needsFollowUp };
}

/**
 * Programmatic 0-LLM-turn tool execution (CopilotKit `CopilotKitCore.runTool`).
 * Executes a registered frontend tool immediately and returns a synthetic
 * tool-call + result pair so the action can be recorded in thread history.
 */
export async function runTool<TArgs extends Record<string, unknown> = Record<string, unknown>>(
  name: string,
  args: TArgs,
  signal?: AbortSignal,
): Promise<{
  toolCallId: string;
  outcome: ExecutedFrontendToolResult;
}> {
  const toolCallId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const { results } = await executeFrontendTools([{ toolCallId, name, args }], signal);
  return { toolCallId, outcome: results[0] };
}
