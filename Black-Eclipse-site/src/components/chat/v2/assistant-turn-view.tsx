'use client';

/**
 * Unified 4-Zone Assistant Turn View (Intelligent Chat UI v2).
 *
 * Replaces the 15+ stacked ad-hoc panels with four calm, predictable zones:
 *   1. Live Execution Pill (`ExecutionDrawer`, collapsed once done)
 *   2. Direct Answer Prose (streamed Markdown, answer-first)
 *   3. Interactive Visual Stage (progressive tool-call & activity widgets)
 *   4. Footer Rail (sources, follow-up chips, expand-to-stage)
 */

import React, { memo, useEffect } from 'react';
import { Markdown } from '../markdown';
import { ExecutionDrawer, type ExecutionStep } from './execution-drawer';
import { EvidenceFooterRail, type EvidenceTab } from './evidence-footer-rail';
import { registerNativeUiToolRenderers } from './native-tool-renderers';
import { EclipseVisualFrame } from '@/components/visuals';
import type { VisualRenderRef } from '@/types/chat';
import {
  ActivitySurfaceRenderer,
  ToolCallRenderer,
  type StreamedToolCall,
} from '@/lib/ui-runtime';
import { Maximize2 } from '@/lib/icons';
import { cn } from '@/lib/utils';

export interface TurnActivity {
  activityId: string;
  activityType: string;
  content: Record<string, unknown>;
}

export interface AssistantTurnViewProps {
  content: string;
  streaming?: boolean;
  compact?: boolean;
  steps?: ExecutionStep[];
  visuals?: VisualRenderRef[];
  highlightedVisualId?: string | null;
  toolCalls?: StreamedToolCall[];
  activities?: TurnActivity[];
  evidenceTabs?: EvidenceTab[];
  followups?: string[];
  onFollowup?: (prompt: string) => void;
  onQuoteVisual?: (text: string, sourceTitle: string) => void;
  onExpandToStage?: (item: { title: string; toolCall?: StreamedToolCall; activity?: TurnActivity }) => void;
  className?: string;
}

export const AssistantTurnView = memo(function AssistantTurnView({
  content,
  streaming = false,
  compact = false,
  steps = [],
  visuals = [],
  highlightedVisualId = null,
  toolCalls = [],
  activities = [],
  evidenceTabs = [],
  followups = [],
  onFollowup,
  onQuoteVisual,
  onExpandToStage,
  className,
}: AssistantTurnViewProps) {
  useEffect(() => {
    registerNativeUiToolRenderers();
  }, []);

  return (
    <div className={cn('flex w-full flex-col gap-3', className)}>
      {/* Zone 1: Live Execution Pill */}
      {steps.length > 0 && <ExecutionDrawer steps={steps} streaming={streaming} />}

      {/* Zone 2: Verdict-First Prose */}
      {content.trim().length > 0 && (
        <Markdown
          content={content}
          compact={compact}
          streaming={streaming}
          onFollowup={onFollowup}
          className="w-full"
        />
      )}

      {/* Zone 3: Primary Visual Stage (published visuals, out-of-band tool calls & activities) */}
      {(visuals.length > 0 || toolCalls.length > 0 || activities.length > 0) && (
        <div className="flex w-full flex-col gap-3">
          {visuals.map((vis) =>
            vis.url ? (
              <EclipseVisualFrame
                key={vis.attachmentId}
                id={vis.attachmentId}
                title={vis.title}
                url={vis.url}
                initialHeight={vis.height}
                heights={vis.heights}
                provenance={vis.provenance}
                dataSources={vis.dataSources}
                highlighted={highlightedVisualId === vis.attachmentId}
                onQuote={onQuoteVisual}
              />
            ) : null,
          )}
          {toolCalls.map((tc) => (
            <div key={tc.toolCallId} className="group relative w-full">
              {onExpandToStage && tc.status === 'complete' && (
                <button
                  type="button"
                  onClick={() =>
                    onExpandToStage({ title: tc.name.replace(/^show_/, ''), toolCall: tc })
                  }
                  className="absolute right-2.5 top-2.5 z-10 inline-flex items-center gap-1 rounded-lg border border-white/10 bg-black/50 px-2 py-1 text-[10px] font-medium text-muted-foreground opacity-0 backdrop-blur-md transition-opacity hover:text-foreground group-hover:opacity-100 cursor-pointer"
                  title="Expand in Interactive Stage"
                >
                  <Maximize2 size={11} />
                  <span>Stage</span>
                </button>
              )}
              <ToolCallRenderer
                toolCall={tc}
                compact={compact}
                onFollowup={onFollowup}
              />
            </div>
          ))}

          {activities.map((act) => (
            <div key={act.activityId} className="group relative w-full">
              {onExpandToStage && (
                <button
                  type="button"
                  onClick={() =>
                    onExpandToStage({ title: act.activityType, activity: act })
                  }
                  className="absolute right-2.5 top-2.5 z-10 inline-flex items-center gap-1 rounded-lg border border-white/10 bg-black/50 px-2 py-1 text-[10px] font-medium text-muted-foreground opacity-0 backdrop-blur-md transition-opacity hover:text-foreground group-hover:opacity-100 cursor-pointer"
                  title="Expand in Interactive Stage"
                >
                  <Maximize2 size={11} />
                  <span>Stage</span>
                </button>
              )}
              <ActivitySurfaceRenderer
                activityId={act.activityId}
                activityType={act.activityType}
                content={act.content}
                compact={compact}
              />
            </div>
          ))}
        </div>
      )}

      {/* Zone 4: Consolidated Evidence Rail & Follow-up Chips */}
      {!streaming && evidenceTabs.length > 0 && <EvidenceFooterRail tabs={evidenceTabs} />}
      {!streaming && followups.length > 0 && onFollowup && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {followups.map((prompt) => (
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
