'use client';

/**
 * Synchronized Interactive Stage (Split-Pane Workspace).
 *
 * Hosts expanded charts, wide tables, or multi-widget activity surfaces beside
 * the chat transcript, and publishes its active item into `useEclipseContext`
 * so the Python agent always knows what the user is inspecting.
 */

import React from 'react';
import { X } from '@/lib/icons';
import {
  ActivitySurfaceRenderer,
  ToolCallRenderer,
  useEclipseContext,
  type StreamedToolCall,
} from '@/lib/ui-runtime';
import type { TurnActivity } from './assistant-turn-view';
import { cn } from '@/lib/utils';

export interface StageItem {
  title: string;
  toolCall?: StreamedToolCall;
  activity?: TurnActivity;
}

export function InteractiveStage({
  item,
  onClose,
  onFollowup,
  className,
}: {
  item: StageItem | null;
  onClose: () => void;
  onFollowup?: (prompt: string) => void;
  className?: string;
}) {
  useEclipseContext(
    'Active Interactive Stage',
    item
      ? {
          title: item.title,
          tool: item.toolCall?.name ?? null,
          activityType: item.activity?.activityType ?? null,
        }
      : { open: false },
  );

  if (!item) return null;

  return (
    <aside
      className={cn(
        'glass-card flex h-full w-full flex-col overflow-hidden rounded-2xl border border-white/10',
        className,
      )}
    >
      <header className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
        <span className="truncate text-xs font-semibold uppercase tracking-wider text-foreground/80">
          {item.title}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
          aria-label="Close Interactive Stage"
        >
          <X size={14} />
        </button>
      </header>

      <div className="flex-1 overflow-auto p-4">
        {item.toolCall && (
          <ToolCallRenderer toolCall={item.toolCall} onFollowup={onFollowup} />
        )}
        {item.activity && (
          <ActivitySurfaceRenderer
            activityId={item.activity.activityId}
            activityType={item.activity.activityType}
            content={item.activity.content}
          />
        )}
      </div>
    </aside>
  );
}
