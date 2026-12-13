/**
 * Pure, immutable reducer for out-of-band Intelligent UI events on an
 * `AssistantTurn`.
 *
 * Handles:
 *  - `ui_tool_call_start` / `ui_tool_call_args` / `ui_tool_call_end` / `ui_tool_call_result`
 *  - `ui_activity_snapshot` / `ui_activity_delta` (RFC 6902 JSON Patch)
 *  - `ui_state_snapshot` / `ui_state_delta` (RFC 6902 JSON Patch)
 *  - `ui_suggestions`
 *
 * Also exposes `getExecutingToolCallIds()` so provider/run-manager level
 * tracking preserves pending HITL states across tab switches and reconnects.
 */

import type { HarnessUiEvent } from '@/lib/agent/events';
import { applyJsonPatch } from './json-patch';
import type { StreamedToolCall } from './tool-call-renderer';

export interface UiTurnActivity {
  activityId: string;
  activityType: string;
  content: Record<string, unknown>;
}

export interface UiTurnSlice {
  uiToolCalls?: StreamedToolCall[];
  uiActivities?: UiTurnActivity[];
  uiSharedState?: Record<string, unknown>;
  uiSuggestions?: string[];
}

export function getExecutingToolCallIds(slice: UiTurnSlice): string[] {
  return (slice.uiToolCalls ?? [])
    .filter((tc) => tc.status === 'executing')
    .map((tc) => tc.toolCallId);
}

export function reduceUiTurnEvent<T extends UiTurnSlice>(turn: T, event: HarnessUiEvent): T {
  switch (event.kind) {
    case 'ui_tool_call_start': {
      const existing = turn.uiToolCalls ?? [];
      if (existing.some((tc) => tc.toolCallId === event.toolCallId)) return turn;
      return {
        ...turn,
        uiToolCalls: [
          ...existing,
          {
            toolCallId: event.toolCallId,
            name: event.name,
            rawArgs: '',
            status: 'inProgress',
          },
        ],
      };
    }

    case 'ui_tool_call_args': {
      const existing = turn.uiToolCalls ?? [];
      const idx = existing.findIndex((tc) => tc.toolCallId === event.toolCallId);
      if (idx === -1) return turn;
      const next = [...existing];
      next[idx] = { ...next[idx], rawArgs: next[idx].rawArgs + event.delta };
      return { ...turn, uiToolCalls: next };
    }

    case 'ui_tool_call_end': {
      const existing = turn.uiToolCalls ?? [];
      const idx = existing.findIndex((tc) => tc.toolCallId === event.toolCallId);
      if (idx === -1) return turn;
      const next = [...existing];
      if (next[idx].status === 'inProgress') {
        next[idx] = { ...next[idx], status: 'executing' };
      }
      return { ...turn, uiToolCalls: next };
    }

    case 'ui_tool_call_result': {
      const existing = turn.uiToolCalls ?? [];
      const idx = existing.findIndex((tc) => tc.toolCallId === event.toolCallId);
      if (idx === -1) return turn;
      const next = [...existing];
      next[idx] = { ...next[idx], status: 'complete', result: event.result };
      return { ...turn, uiToolCalls: next };
    }

    case 'ui_activity_snapshot': {
      const existing = turn.uiActivities ?? [];
      const idx = existing.findIndex((a) => a.activityId === event.activityId);
      const item: UiTurnActivity = {
        activityId: event.activityId,
        activityType: event.activityType,
        content: event.content,
      };
      const next =
        idx === -1
          ? [...existing, item]
          : existing.map((a, i) => (i === idx ? item : a));
      return { ...turn, uiActivities: next };
    }

    case 'ui_activity_delta': {
      const existing = turn.uiActivities ?? [];
      const idx = existing.findIndex((a) => a.activityId === event.activityId);
      if (idx === -1) return turn;
      const next = [...existing];
      next[idx] = {
        ...next[idx],
        content: applyJsonPatch(next[idx].content, event.patch),
      };
      return { ...turn, uiActivities: next };
    }

    case 'ui_state_snapshot':
      return { ...turn, uiSharedState: { ...event.snapshot } };

    case 'ui_state_delta':
      return {
        ...turn,
        uiSharedState: applyJsonPatch(turn.uiSharedState ?? {}, event.patch),
      };

    case 'ui_suggestions':
      return { ...turn, uiSuggestions: [...event.suggestions] };

    default:
      return turn;
  }
}
