'use client';

/**
 * Declarative Activity Surface Renderer (A2UI-inspired).
 *
 * Supports `ui.activity.snapshot` + `ui.activity.delta` surfaces with:
 *  - Per-activity-type registry (`eclipseActivityRenderers`, wildcard `"*"` fallback)
 *  - `DeferredChild` shimmer placeholder for components not yet streamed
 *  - Auto-resetting `ActivityErrorBoundary` that recovers when a corrected
 *    delta arrives.
 */

import React, { Component, memo, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { WILDCARD_TOOL_NAME } from './registry';

export interface ActivityRenderProps<TContent = Record<string, unknown>> {
  activityId: string;
  activityType: string;
  content: TContent;
  compact?: boolean;
  onAction?: (action: { name: string; context?: Record<string, unknown> }) => void;
}

export type ActivityRendererComponent<TContent = Record<string, unknown>> = ComponentType<
  ActivityRenderProps<TContent>
>;

type StoredActivityRenderer = ActivityRendererComponent<Record<string, unknown>>;

type Listener = () => void;

export class ActivityRendererRegistry {
  private readonly renderers = new Map<string, StoredActivityRenderer>();
  private readonly listeners = new Set<Listener>();
  private version = 0;

  register<TContent = Record<string, unknown>>(
    activityType: string,
    component: ActivityRendererComponent<TContent>,
  ): () => void {
    this.renderers.set(activityType, component as unknown as StoredActivityRenderer);
    this.notify();
    return () => {};
  }

  resolve(activityType: string): StoredActivityRenderer | undefined {
    return this.renderers.get(activityType) ?? this.renderers.get(WILDCARD_TOOL_NAME);
  }

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}

export const eclipseActivityRenderers = new ActivityRendererRegistry();

/** Shimmer placeholder for a child node that has not streamed in yet. */
export function DeferredChild({
  ready,
  height = 72,
  children,
}: {
  ready: boolean;
  height?: number;
  children: ReactNode;
}) {
  if (!ready) {
    return (
      <div
        className="glass-card-subtle animate-pulse rounded-xl"
        style={{ height }}
        aria-busy="true"
      />
    );
  }
  return <>{children}</>;
}

interface BoundaryState {
  hasError: boolean;
  lastKey: string;
}

class ActivityErrorBoundary extends Component<
  { resetKey: string; activityType: string; children: ReactNode },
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
          Activity surface <span className="font-mono">{this.props.activityType}</span> failed to render.
        </div>
      );
    }
    return this.props.children;
  }
}

export const ActivitySurfaceRenderer = memo(function ActivitySurfaceRenderer({
  activityId,
  activityType,
  content,
  compact,
  onAction,
}: ActivityRenderProps) {
  useSyncExternalStore(
    (cb) => eclipseActivityRenderers.subscribe(cb),
    () => eclipseActivityRenderers.getVersion(),
    () => eclipseActivityRenderers.getVersion(),
  );

  const Renderer = eclipseActivityRenderers.resolve(activityType);
  if (!Renderer) return null;

  const resetKey = JSON.stringify(content);
  return (
    <ActivityErrorBoundary resetKey={resetKey} activityType={activityType}>
      <Renderer
        activityId={activityId}
        activityType={activityType}
        content={content}
        compact={compact}
        onAction={onAction}
      />
    </ActivityErrorBoundary>
  );
});
