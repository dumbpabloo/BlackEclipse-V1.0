'use client';

import { isSetupOverlayOpen, subscribeSetupOverlay } from '@/lib/setup/overlay';

type Listener = () => void;

const listeners = new Set<Listener>();
const errorListeners = new Set<Listener>();
let source: EventSource | null = null;
let unsubscribeOverlay: (() => void) | null = null;

function openSource() {
  if (source || listeners.size === 0 || isSetupOverlayOpen()) return;
  try {
    source = new EventSource('/api/ui/stream');
    source.addEventListener('changed', () => {
      for (const listener of listeners) listener();
    });
    source.addEventListener('error', () => {
      for (const listener of errorListeners) listener();
    });
  } catch {
    source = null;
    for (const listener of errorListeners) listener();
  }
}

function closeSource() {
  source?.close();
  source = null;
}

/**
 * Subscribe to the single shared `/api/ui/stream` SSE connection.
 *
 * HTTP/1.1 limits WebView2 to 6 sockets per origin; sharing one EventSource
 * across sidebar nav, Dashboard, and Pages prevents duplicate streams from
 * starving data fetches.
 */
export function subscribeUiStream(
  onChanged: Listener,
  onError?: Listener,
): () => void {
  listeners.add(onChanged);
  if (onError) errorListeners.add(onError);
  if (!unsubscribeOverlay) {
    unsubscribeOverlay = subscribeSetupOverlay((open) => {
      if (open) closeSource();
      else openSource();
    });
  }
  openSource();

  return () => {
    listeners.delete(onChanged);
    if (onError) errorListeners.delete(onError);
    if (listeners.size === 0) {
      closeSource();
      unsubscribeOverlay?.();
      unsubscribeOverlay = null;
    }
  };
}
