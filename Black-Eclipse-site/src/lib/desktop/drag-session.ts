// ── Shared drag session (tabs + sidebar chats/projects) ──────────────────────
// One external store owns the item being dragged, the pointer position and the
// pane drop target under it. Tab-strip drags and sidebar history/project drags
// publish into the same session, so one preview overlay and one drop resolver
// handle every source. The React shell registers the drop handler.

'use client';

import { useSyncExternalStore } from 'react';
import { dropZoneFor, type RectLike } from './split-drop';
import type { SplitSide } from './split-layout';

export type DragPayload =
  | { kind: 'tab'; tabId: string; label?: string }
  | { kind: 'chat'; conversationId: string; label?: string }
  | { kind: 'project'; projectId: string | null; label?: string };

export interface PaneDropTarget {
  kind: 'pane';
  /** The tab id of the pane under the pointer (`data-pane-tab`). */
  tabId: string;
  zone: SplitSide;
  rect: RectLike;
}

export interface DragState {
  payload: DragPayload | null;
  x: number;
  y: number;
  target: PaneDropTarget | null;
}

const IDLE: DragState = { payload: null, x: 0, y: 0, target: null };

let state: DragState = IDLE;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function commit(next: DragState): void {
  state = next;
  emit();
}

export type DropHandler = (payload: DragPayload, target: PaneDropTarget) => void;
let dropHandler: DropHandler | null = null;

/** Register the single shell-level drop resolver. Returns an unsubscribe. */
export function setDropHandler(handler: DropHandler | null): () => void {
  dropHandler = handler;
  return () => {
    if (dropHandler === handler) dropHandler = null;
  };
}

/** Find the pane element under the pointer and compute its drop zone. */
function hitTestPane(x: number, y: number): PaneDropTarget | null {
  if (typeof document === 'undefined') return null;
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const pane = el?.closest<HTMLElement>('[data-pane-tab]');
  if (!pane) return null;
  const tabId = pane.dataset.paneTab;
  if (!tabId) return null;
  const box = pane.getBoundingClientRect();
  const rect: RectLike = { left: box.left, top: box.top, width: box.width, height: box.height };
  return { kind: 'pane', tabId, zone: dropZoneFor(rect, x, y), rect };
}

export const dragSession = {
  getSnapshot(): DragState {
    return state;
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  start(payload: DragPayload, x: number, y: number): void {
    commit({ payload, x, y, target: hitTestPane(x, y) });
  },

  move(x: number, y: number): void {
    if (!state.payload) return;
    commit({ ...state, x, y, target: hitTestPane(x, y) });
  },

  /** Clear the session, returning the committed pane drop (if any). */
  finish(): { payload: DragPayload; target: PaneDropTarget } | null {
    const { payload, target } = state;
    if (state !== IDLE) commit(IDLE);
    if (!payload || !target) return null;
    dropHandler?.(payload, target);
    return { payload, target };
  },

  cancel(): void {
    if (state !== IDLE) commit(IDLE);
  },
};

export function useDragSession(): DragState {
  return useSyncExternalStore(
    dragSession.subscribe,
    dragSession.getSnapshot,
    dragSession.getSnapshot,
  );
}

/** Test hook: reset the module singleton (never called by app code). */
export function resetDragSessionForTests(): void {
  state = IDLE;
  dropHandler = null;
  emit();
}
