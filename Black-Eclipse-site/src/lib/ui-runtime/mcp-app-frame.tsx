'use client';

/**
 * Double-Sandboxed MCP Apps Iframe Component (`McpAppFrame`).
 *
 * Hosts external MCP server UI HTML inside an opaque-origin double-sandboxed
 * iframe (`allow-scripts allow-forms`, no `allow-same-origin`) and relays
 * JSON-RPC messages (`ui/message`, `ui/open-link`, `ui/notifications/size-changed`).
 * Requests carrying an `id` always receive a JSON-RPC response; `ui/message` waits
 * for the reader's explicit confirmation before it reaches the thread.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MCP_SANDBOX_FLAGS,
  buildMcpSandboxHTML,
  denyDangerousSchemes,
  readMcpAppHeight,
  readMcpAppMessageText,
} from './mcp-sandbox';
import { createHeightFollower } from '@/lib/interactive/height';
import { openExternal } from '@/lib/desktop/external';
import { cn } from '@/lib/utils';

export interface McpAppFrameProps {
  html: string;
  extraCspDomains?: string[];
  initialHeight?: number;
  onMessage?: (text: string) => void;
  className?: string;
}

interface PendingMessage {
  readonly id?: string | number;
  readonly text: string;
}

type JsonRpcId = string | number;

const isRpcId = (value: unknown): value is JsonRpcId =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

export function McpAppFrame({
  html,
  extraCspDomains,
  initialHeight = 320,
  onMessage,
  className,
}: McpAppFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const followerRef = useRef<ReturnType<typeof createHeightFollower> | null>(null);
  if (followerRef.current === null) {
    followerRef.current = createHeightFollower({ min: 80, max: 2000 });
  }
  const proxyReadyRef = useRef(false);
  const htmlRef = useRef(html);
  htmlRef.current = html;
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const pendingRef = useRef<PendingMessage | null>(null);
  const [pending, setPending] = useState<PendingMessage | null>(null);
  const [stopped, setStopped] = useState(false);
  const [height, setHeight] = useState(() => readMcpAppHeight(initialHeight) ?? 320);
  const proxyHtml = useMemo(
    () => buildMcpSandboxHTML(extraCspDomains),
    [extraCspDomains],
  );

  const postToProxy = useCallback((message: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(message, '*');
  }, []);

  const respond = useCallback(
    (
      id: JsonRpcId | undefined,
      outcome: { readonly result?: unknown; readonly error?: { readonly code: number; readonly message: string } },
    ) => {
      if (id === undefined) return;
      postToProxy({ jsonrpc: '2.0', id, ...outcome });
    },
    [postToProxy],
  );

  const postResource = useCallback(() => {
    if (!proxyReadyRef.current) return;
    postToProxy({
      jsonrpc: '2.0',
      method: 'ui/notifications/sandbox-resource-ready',
      params: { html: htmlRef.current, sandbox: MCP_SANDBOX_FLAGS },
    });
  }, [postToProxy]);

  const rejectPending = useCallback(
    (message: string) => {
      const current = pendingRef.current;
      if (!current) return;
      pendingRef.current = null;
      setPending(null);
      respond(current.id, { error: { code: -32000, message } });
    },
    [respond],
  );

  // A new proxy document (CSP domains changed) must re-handshake before it can
  // receive resources; a replaced app cannot leave a pending message behind.
  useEffect(() => {
    proxyReadyRef.current = false;
    followerRef.current?.reset();
    setStopped(false);
    rejectPending('The app was replaced.');
  }, [proxyHtml, rejectPending]);

  // Sending a fresh `sandbox-resource-ready` swaps the inner app in place; the
  // outer proxy iframe never needs to reload and keeps its handshake.
  useEffect(() => {
    followerRef.current?.reset();
    setStopped(false);
    rejectPending('The app was replaced.');
    postResource();
  }, [html, postResource, rejectPending]);

  useEffect(() => {
    const onWindowMessage = (ev: MessageEvent) => {
      const frame = iframeRef.current;
      const win = frame?.contentWindow;
      if (!frame || !win || ev.source !== win) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      const id = isRpcId(msg.id) ? msg.id : undefined;

      if (msg.method === 'ui/notifications/sandbox-proxy-ready') {
        proxyReadyRef.current = true;
        setStopped(false);
        postResource();
        return;
      }

      if (msg.method === 'ui/notifications/sandbox-inner-stopped') {
        followerRef.current?.reset();
        setStopped(true);
        rejectPending('The app navigated away and was stopped.');
        return;
      }

      if (msg.method === 'ui/notifications/size-changed') {
        const next = readMcpAppHeight(msg.params?.height);
        if (next !== null) {
          const now = Number.isFinite(ev.timeStamp) ? ev.timeStamp : performance.now();
          setHeight(followerRef.current!.next(next, now));
        }
        return;
      }

      if (msg.method === 'ui/open-link') {
        const safe =
          typeof msg.params?.url === 'string' ? denyDangerousSchemes(msg.params.url) : null;
        if (!safe) {
          respond(id, {
            error: { code: -32602, message: 'Only http(s) links without credentials can be opened.' },
          });
          return;
        }
        // A page can post any message. Only honour a link while the frame holds
        // focus and the user's click is still active; open through the desktop
        // shell when present (window.open is a no-op in the Tauri WebView).
        const active = document.activeElement === frame;
        const activated =
          typeof navigator === 'undefined' || navigator.userActivation?.isActive !== false;
        if (!active || !activated) {
          respond(id, {
            error: { code: -32000, message: 'Links open only from a click in the app.' },
          });
          return;
        }
        if (!openExternal(safe)) window.open(safe, '_blank', 'noopener,noreferrer');
        respond(id, { result: {} });
        return;
      }

      if (msg.method === 'ui/message') {
        const text = readMcpAppMessageText(msg.params);
        if (!text) {
          respond(id, {
            error: { code: -32602, message: 'Only non-empty user text messages are supported.' },
          });
          return;
        }
        if (!onMessageRef.current) {
          respond(id, { error: { code: -32000, message: 'Messages are not available here.' } });
          return;
        }
        if (pendingRef.current) {
          respond(id, {
            error: { code: -32000, message: 'Confirm the previous message first.' },
          });
          return;
        }
        const entry: PendingMessage = id === undefined ? { text } : { id, text };
        pendingRef.current = entry;
        setPending(entry);
        return;
      }

      if (typeof msg.method === 'string' && id !== undefined) {
        respond(id, { error: { code: -32601, message: `Method not found: ${msg.method}` } });
      }
    };

    window.addEventListener('message', onWindowMessage);
    return () => window.removeEventListener('message', onWindowMessage);
  }, [postResource, rejectPending, respond]);

  const confirmPending = useCallback(() => {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = null;
    setPending(null);
    onMessageRef.current?.(current.text);
    respond(current.id, { result: {} });
  }, [respond]);

  const declinePending = useCallback(() => {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = null;
    setPending(null);
    respond(current.id, { error: { code: -32000, message: 'Declined by the user.' } });
  }, [respond]);

  const reloadInner = useCallback(() => {
    followerRef.current?.reset();
    setStopped(false);
    postResource();
  }, [postResource]);

  return (
    <div className={cn('glass-card-subtle w-full overflow-hidden rounded-xl', className)}>
      {stopped ? (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90"
        >
          <span className="min-w-0 flex-1">The MCP app navigated away and was stopped.</span>
          <button
            type="button"
            onClick={reloadInner}
            className="shrink-0 rounded-full border border-amber-300/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-100 transition-colors hover:bg-amber-400/20"
          >
            Reload
          </button>
        </div>
      ) : null}
      {pending ? (
        <div
          role="alertdialog"
          aria-label="Confirm MCP app message"
          className="flex flex-col gap-2 border-b border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90"
        >
          <p className="m-0 font-medium">Allow this MCP app to send a message to the thread?</p>
          <pre className="m-0 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/20 px-2 py-1 font-sans text-[11px] text-foreground/85">
            {pending.text}
          </pre>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={declinePending}
              className="rounded-full border border-border/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-accent/50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmPending}
              className="rounded-full border border-primary/40 bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary transition-colors hover:bg-primary/25"
            >
              Send
            </button>
          </div>
        </div>
      ) : null}
      <iframe
        ref={iframeRef}
        title="MCP App Widget"
        srcDoc={proxyHtml}
        sandbox={MCP_SANDBOX_FLAGS}
        referrerPolicy="no-referrer"
        hidden={stopped}
        className="block w-full border-0 bg-transparent"
        style={stopped ? undefined : { height }}
      />
    </div>
  );
}
