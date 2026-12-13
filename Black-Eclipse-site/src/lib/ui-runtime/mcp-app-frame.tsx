'use client';

/**
 * Double-Sandboxed MCP Apps Iframe Component (`McpAppFrame`).
 *
 * Hosts external MCP server UI HTML inside an opaque-origin double-sandboxed
 * iframe (`allow-scripts allow-forms`, no `allow-same-origin`) and relays
 * JSON-RPC messages (`ui/message`, `ui/open-link`, `ui/notifications/size-changed`).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MCP_SANDBOX_FLAGS,
  buildMcpSandboxHTML,
  denyDangerousSchemes,
} from './mcp-sandbox';
import { cn } from '@/lib/utils';

export interface McpAppFrameProps {
  html: string;
  extraCspDomains?: string[];
  initialHeight?: number;
  onMessage?: (text: string) => void;
  className?: string;
}

export function McpAppFrame({
  html,
  extraCspDomains,
  initialHeight = 320,
  onMessage,
  className,
}: McpAppFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(initialHeight);
  const proxyHtml = useMemo(
    () => buildMcpSandboxHTML(extraCspDomains),
    [extraCspDomains],
  );

  useEffect(() => {
    const onWindowMessage = (ev: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || ev.source !== win) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.method === 'ui/notifications/sandbox-proxy-ready') {
        win.postMessage(
          {
            jsonrpc: '2.0',
            method: 'ui/notifications/sandbox-resource-ready',
            params: { html, sandbox: MCP_SANDBOX_FLAGS },
          },
          '*',
        );
        return;
      }

      if (msg.method === 'ui/notifications/size-changed' && typeof msg.params?.height === 'number') {
        setHeight(Math.max(120, Math.min(900, msg.params.height)));
        return;
      }

      if (msg.method === 'ui/open-link' && typeof msg.params?.url === 'string') {
        const safe = denyDangerousSchemes(msg.params.url);
        if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
        return;
      }

      if (msg.method === 'ui/message' && typeof msg.params?.text === 'string' && onMessage) {
        onMessage(msg.params.text);
      }
    };

    window.addEventListener('message', onWindowMessage);
    return () => window.removeEventListener('message', onWindowMessage);
  }, [html, onMessage]);

  return (
    <div className={cn('glass-card-subtle w-full overflow-hidden rounded-xl', className)}>
      <iframe
        ref={iframeRef}
        title="MCP App Widget"
        srcDoc={proxyHtml}
        sandbox={MCP_SANDBOX_FLAGS}
        className="w-full border-0 bg-transparent"
        style={{ height }}
      />
    </div>
  );
}
