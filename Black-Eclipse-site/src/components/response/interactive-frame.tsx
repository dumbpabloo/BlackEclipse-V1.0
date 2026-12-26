'use client';

// ── InteractiveFrame — the sandbox host ──────────────────────────────────────
//
// Mounts the composed document in an iframe with `sandbox="allow-scripts"` and
// NO `allow-same-origin`: the frame runs in an opaque origin, so it cannot read
// this page's DOM, cookies or storage, and its CSP blocks all network access.
//
// The only channel is postMessage. Every message is checked against the frame's
// contentWindow and the per-render nonce. The host pushes the dataset snapshot
// and the host context (theme/locale/motion); the frame may only ask for a
// resize, report an error, ask a follow-up, or request an external http(s) link.
//
// A load event after the handshake means the frame navigated (or reloaded) away
// from the composed document; the host immediately stops sharing state with it
// and waits for a fresh `eclipse:ready` carrying the nonce. A navigated page
// cannot produce that nonce, so it never receives dataset/context again.

import { useCallback, useEffect, useRef } from 'react';
import type { InteractiveContext } from '@/lib/interactive/document';
import type { InteractiveDatasetEnvelope } from '@/lib/interactive/dataset';
import { parseInteractiveAction } from '@/lib/interactive/actions';
import { createHeightFollower } from '@/lib/interactive/height';

export interface InteractiveFrameProps {
  srcDoc: string;
  title: string;
  /** A pixel height inline, or `100%` when the host fills the viewport. */
  height: number | string;
  nonce: string;
  envelope: InteractiveDatasetEnvelope;
  context: InteractiveContext;
  /** False when the card is scrolled out of view or the tab is hidden. */
  onScreen: boolean;
  /** Fade the frame in once the app has signalled ready. */
  visible?: boolean;
  onResize: (height: number) => void;
  onReady?: () => void;
  onError?: (message: string) => void;
  /** Called for an allowlisted widget action (`Eclipse.ask` / `Eclipse.openLink`). */
  onAsk?: (prompt: string) => void;
  /** Open a user-clicked http(s) link in the real browser. */
  onOpenLink?: (url: string) => void;
  /** The widget forwarded Escape after its own listeners did not consume it. */
  onEscape?: () => void;
  /** The frame navigated/reloaded away after the handshake and was stopped. */
  onStopped?: (reason: 'navigated') => void;
}

interface FrameMessage {
  type?: unknown;
  nonce?: unknown;
  height?: unknown;
  message?: unknown;
  action?: unknown;
  prompt?: unknown;
  url?: unknown;
}

export function InteractiveFrame({
  srcDoc,
  title,
  height,
  nonce,
  envelope,
  context,
  onScreen,
  visible = true,
  onResize,
  onReady,
  onError,
  onAsk,
  onOpenLink,
  onEscape,
  onStopped,
}: InteractiveFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const loadedRef = useRef(false);
  const followerRef = useRef<ReturnType<typeof createHeightFollower> | null>(null);
  if (followerRef.current === null) followerRef.current = createHeightFollower();
  const docIdentityRef = useRef<{ srcDoc: string; nonce: string } | null>(null);
  // A new composed document must re-handshake and restart height fitting. Do
  // this during render so it lands before the iframe's first load event.
  if (
    docIdentityRef.current === null ||
    docIdentityRef.current.srcDoc !== srcDoc ||
    docIdentityRef.current.nonce !== nonce
  ) {
    docIdentityRef.current = { srcDoc, nonce };
    readyRef.current = false;
    loadedRef.current = false;
    followerRef.current.reset();
  }
  const envelopeRef = useRef(envelope);
  const contextRef = useRef(context);
  const onScreenRef = useRef(onScreen);
  envelopeRef.current = envelope;
  contextRef.current = context;
  onScreenRef.current = onScreen;

  const post = useCallback((message: Record<string, unknown>) => {
    const frame = frameRef.current;
    if (!frame?.contentWindow || !readyRef.current) return;
    frame.contentWindow.postMessage(message, '*');
  }, []);

  // Send each slice on its own so scrolling the card past the viewport edge
  // only toggles visibility and never re-broadcasts the market dataset/context.
  const sendData = useCallback(() => {
    post({ type: 'eclipse:data', nonce, envelope: envelopeRef.current });
  }, [nonce, post]);

  const sendContext = useCallback(() => {
    post({ type: 'eclipse:context', nonce, context: contextRef.current });
  }, [nonce, post]);

  const sendVisibility = useCallback(() => {
    post({ type: 'eclipse:visibility', nonce, visible: onScreenRef.current });
  }, [nonce, post]);

  useEffect(() => {
    sendData();
  }, [envelope, sendData]);

  useEffect(() => {
    sendContext();
  }, [context, sendContext]);

  useEffect(() => {
    sendVisibility();
  }, [onScreen, sendVisibility]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const message = event.data as FrameMessage | null;
      if (!message || message.nonce !== nonce) return;

      if (message.type === 'eclipse:ready') {
        readyRef.current = true;
        sendData();
        sendContext();
        sendVisibility();
        onReady?.();
        return;
      }
      // After a stop (navigation / pagehide) the frame is no longer the
      // composed document; ignore late or forged messages from it.
      if (!readyRef.current) return;

      if (message.type === 'eclipse:closed') {
        readyRef.current = false;
        onStopped?.('navigated');
        return;
      }
      if (message.type === 'eclipse:escape') {
        onEscape?.();
        return;
      }
      if (
        message.type === 'eclipse:resize' &&
        typeof message.height === 'number' &&
        Number.isFinite(message.height)
      ) {
        const now = Number.isFinite(event.timeStamp) ? event.timeStamp : performance.now();
        onResize(followerRef.current!.next(message.height, now));
        return;
      }
      if (message.type === 'eclipse:error' && typeof message.message === 'string') {
        onError?.(message.message.slice(0, 400));
        return;
      }
      if (message.type === 'eclipse:action') {
        const action = parseInteractiveAction(message);
        if (action === null) return;
        // A page can post any message. User-initiated actions require the frame
        // to hold focus and the click's transient activation; ask/send prompts
        // therefore cannot fire on load or from a timer.
        const active = frame.ownerDocument.activeElement === frame;
        const activated = navigator.userActivation?.isActive !== false;
        if (!active || !activated) return;
        if (action.action === 'ask') onAsk?.(action.prompt);
        else if (action.action === 'open-link') onOpenLink?.(action.url);
      }
    }

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    nonce,
    onResize,
    onReady,
    onError,
    onAsk,
    onOpenLink,
    onEscape,
    onStopped,
    sendData,
    sendContext,
    sendVisibility,
  ]);

  return (
    <iframe
      ref={frameRef}
      title={title}
      srcDoc={srcDoc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      loading="lazy"
      className="block w-full border-0 bg-transparent"
      onLoad={() => {
        // The first load is the composed document. A later load means it
        // navigated/reloaded after the handshake; stop sharing state until it
        // re-handshakes with the nonce (a navigated page cannot).
        if (loadedRef.current) {
          if (readyRef.current) {
            readyRef.current = false;
            onStopped?.('navigated');
          }
        }
        loadedRef.current = true;
      }}
      style={{
        height,
        opacity: visible ? 1 : 0,
        transition: 'opacity 180ms ease',
      }}
    />
  );
}
