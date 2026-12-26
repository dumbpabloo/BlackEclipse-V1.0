'use client';

// ── StreamingAppPreview — watch the app being written ───────────────────────
//
// While an ```html / ```svg / ```eclipse-app fence is still streaming, render a
// sandboxed preview of what has arrived so far. Updates are debounced (450 ms)
// so a token stream does not reload the iframe per token. The settled block
// replaces this preview when the fence closes.
//
// No dataset is requested here: the directive may still be half-written, and a
// live preview must never imply data it does not have.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { composeInteractiveDocument } from '@/lib/interactive/document';
import { readHostInteractiveContext } from '@/lib/interactive/host-context';
import { staticDatasetEnvelope } from '@/lib/interactive/dataset';
import { openExternal } from '@/lib/desktop/external';
import { InteractiveFrame } from '@/components/response/interactive-frame';
import { cn } from '@/lib/utils';

function makePreviewNonce(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().replace(/-/g, '');
  return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

export function StreamingAppPreview({
  source,
  language,
  compact,
}: {
  source: string;
  language: string;
  compact: boolean;
}) {
  const [nonce] = useState(makePreviewNonce);
  const [committed, setCommitted] = useState(source);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(340);

  useEffect(() => {
    const timer = setTimeout(() => {
      setCommitted(source);
    }, 450);
    return () => clearTimeout(timer);
  }, [source]);

  const html = useMemo(
    () =>
      language === 'svg'
        ? `<div style="display:flex;align-items:center;justify-content:center;min-height:100%">${committed}</div>`
        : committed,
    [committed, language],
  );

  const doc = useMemo(
    () => composeInteractiveDocument({ html, nonce, context: readHostInteractiveContext() }),
    [html, nonce],
  );
  const envelope = useMemo(() => staticDatasetEnvelope(), []);
  const context = useMemo(() => readHostInteractiveContext(), []);

  const openVisualLink = useCallback((url: string) => {
    if (openExternal(url)) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const onStopped = useCallback(() => setReady(false), []);

  return (
    <section className={cn('relative w-full', compact ? 'my-1' : 'my-2')}>
      <div className="relative w-full" style={{ height }}>
        <InteractiveFrame
          srcDoc={doc}
          title="Live app preview"
          height={height}
          nonce={nonce}
          envelope={envelope}
          context={context}
          onScreen
          visible={ready}
          onResize={(next) => setHeight(Math.max(240, Math.min(520, next)))}
          onReady={() => setReady(true)}
          onOpenLink={openVisualLink}
          onStopped={onStopped}
        />
        {!ready && (
          <div className="pointer-events-none absolute inset-0 animate-pulse bg-accent/10" />
        )}
      </div>
    </section>
  );
}
