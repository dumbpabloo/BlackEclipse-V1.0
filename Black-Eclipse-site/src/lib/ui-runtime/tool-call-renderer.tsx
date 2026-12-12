'use client';

import React, { Component, memo, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { partialJSONParse } from './partial-json';
import { eclipseToolRenderers, type ToolCallStatus } from './registry';

export interface StreamedToolCall {
  toolCallId: string;
  name: string;
  rawArgs: string;
  status: ToolCallStatus;
  result?: unknown;
}

interface BoundaryState {
  hasError: boolean;
  lastKey: string;
}

class ToolRenderBoundary extends Component<
  { resetKey: string; name: string; children: ReactNode },
  BoundaryState
> {
  state: BoundaryState = { hasError: false, lastKey: '' };

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: BoundaryState,
  ): Partial<BoundaryState> | null {
    // Auto-reset when a newer streamed snapshot arrives (A2UI / CopilotKit pattern).
    if (state.hasError && props.resetKey !== state.lastKey) {
      return { hasError: false, lastKey: props.resetKey };
    }
    if (props.resetKey !== state.lastKey) {
      return { lastKey: props.resetKey };
    }
    return null;
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="glass-card-subtle rounded-xl px-3 py-2 text-xs text-muted-foreground">
          Unable to render <span className="font-mono">{this.props.name}</span>.
        </div>
      );
    }
    return this.props.children;
  }
}

export const ToolCallRenderer = memo(function ToolCallRenderer({
  toolCall,
  compact,
  onFollowup,
}: {
  toolCall: StreamedToolCall;
  compact?: boolean;
  onFollowup?: (prompt: string) => void;
}) {
  useSyncExternalStore(
    (cb) => eclipseToolRenderers.subscribe(cb),
    () => eclipseToolRenderers.getVersion(),
    () => eclipseToolRenderers.getVersion(),
  );

  const Renderer = eclipseToolRenderers.resolve(toolCall.name);
  const parsedArgs = useMemo(() => partialJSONParse(toolCall.rawArgs), [toolCall.rawArgs]);

  if (!Renderer) return null;

  return (
    <ToolRenderBoundary resetKey={`${toolCall.status}:${toolCall.rawArgs.length}`} name={toolCall.name}>
      <Renderer
        toolCallId={toolCall.toolCallId}
        name={toolCall.name}
        status={toolCall.status}
        args={parsedArgs}
        result={toolCall.result}
        compact={compact}
        onFollowup={onFollowup}
      />
    </ToolRenderBoundary>
  );
});
