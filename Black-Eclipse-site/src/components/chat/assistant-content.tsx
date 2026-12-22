'use client';

// The structured-response rendering path, split out of `chat-history.tsx` so the
// response engine (Zod contract, block registry, planners, Mermaid/model3d
// blocks) is downloaded only when the first assistant turn actually renders —
// not on the chat shell's first paint.

import { memo, useEffect, useMemo } from 'react';
import { Markdown } from './markdown';
import { PROSE_MEASURE, STRUCTURED_MEASURE } from './chat-layout';
import { ResponseView } from '@/components/response/response-view';
import { registerEclipseToolRenderers } from '@/components/response/tool-renderers';
import { registerNativeUiToolRenderers } from '@/components/chat/v2/native-tool-renderers';
import { hasResponseFence } from '@/lib/response/fence-check';
import { planMarkdown, plannerUpgraded } from '@/lib/response/planner';
import {
  ActivitySurfaceRenderer,
  ToolCallRenderer,
  type StreamedToolCall,
} from '@/lib/ui-runtime';

/** A model-authored app fence — Markdown must own it so it renders live. */
const APP_FENCE = /(^|\n)\s*```(?:html|htm|xhtml|svg|eclipse-app)\b/i;

/**
 * Assistant prose is the expensive part to render (full Markdown parse). It only
 * changes when its text does, so memoizing it stops a streaming turn from
 * re-parsing every *other* turn in the transcript.
 *
 * When a settled answer contains a structured response fence, `Markdown` renders
 * it inline. When it does not, the deterministic planner re-presents plain
 * Markdown (tables → interactive tables, source lists → citations) without
 * changing the words. While streaming, it falls back to raw Markdown so a
 * half-written block never flickers into a structured render.
 */
export interface StreamedActivity {
  activityId: string;
  activityType: string;
  content: Record<string, unknown>;
}

export const AssistantContent = memo(function AssistantContent({
  content,
  compact,
  streaming,
  onFollowup,
  uiToolCalls,
  uiActivities,
  uiSuggestions,
  muted = false,
}: {
  content: string;
  compact: boolean;
  streaming: boolean;
  onFollowup?: (prompt: string) => void;
  uiToolCalls?: StreamedToolCall[];
  uiActivities?: StreamedActivity[];
  uiSuggestions?: string[];
  /** Interim narration is progress, not the answer — render it secondary. */
  muted?: boolean;
}) {
  useEffect(() => {
    registerEclipseToolRenderers();
    registerNativeUiToolRenderers();
  }, []);

  const planned = useMemo(() => {
    if (streaming || hasResponseFence(content) || APP_FENCE.test(content)) return null;
    const response = planMarkdown(content);
    return plannerUpgraded(response) ? response : null;
  }, [content, streaming]);

  const body = planned ? (
    // Structured answers (charts, tables, diagrams) fill the transcript column
    // — no measure cap; see `chat-layout.ts`.
    <div className={STRUCTURED_MEASURE}>
      <ResponseView response={planned} compact={compact} onFollowup={onFollowup} />
    </div>
  ) : (
    // Prose fills the column too. A capped "reading measure" stranded the
    // answer in a narrow strip of a wide pane.
    <Markdown
      content={content}
      compact={compact}
      streaming={streaming}
      onFollowup={onFollowup}
      className={PROSE_MEASURE}
      muted={muted}
    />
  );

  const hasOutOfBandUi =
    (uiToolCalls && uiToolCalls.length > 0) ||
    (uiActivities && uiActivities.length > 0) ||
    (uiSuggestions && uiSuggestions.length > 0 && !streaming);
  if (!hasOutOfBandUi) return body;

  return (
    <div className="flex w-full flex-col gap-2.5">
      {body}
      {uiToolCalls?.map((tc) => (
        <ToolCallRenderer
          key={tc.toolCallId}
          toolCall={tc}
          compact={compact}
          onFollowup={onFollowup}
        />
      ))}
      {uiActivities?.map((act) => (
        <ActivitySurfaceRenderer
          key={act.activityId}
          activityId={act.activityId}
          activityType={act.activityType}
          content={act.content}
          compact={compact}
        />
      ))}
      {uiSuggestions && uiSuggestions.length > 0 && !streaming && onFollowup && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {uiSuggestions.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onFollowup(prompt)}
              className="glass-card-subtle rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
