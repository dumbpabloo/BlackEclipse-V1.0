'use client';

// --- Browser preview tab (coding-workspace breadth) -------------------------
// Shows a LOCAL app in a sandboxed frame: the runtime's code preview when one is
// running, or any loopback URL the operator types. Remote URLs are refused - this
// is a preview of this machine, not a general browser.

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, RefreshCw } from '@/lib/icons';
import { normalizePreviewUrl, previewLabel } from '@/lib/canvas/browser-preview';

export function BrowserPanelView({
  url,
  input,
  error,
  loading,
  frameKey,
  projectPreview,
  onInput,
  onOpen,
  onReload,
  onOpenExternal,
}: {
  url: string | null;
  input: string;
  error: string | null;
  loading: boolean;
  frameKey: number;
  projectPreview?: string | null;
  onInput: (value: string) => void;
  onOpen: () => void;
  onReload: () => void;
  onOpenExternal: () => void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-border/10 p-1.5">
        <input
          value={input}
          onChange={(event) => onInput(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') onOpen(); }}
          placeholder="http://127.0.0.1:3000"
          aria-label="Preview URL"
          className="min-w-0 flex-1 rounded-md border border-border/30 bg-transparent px-1.5 py-1 font-mono text-[10.5px]"
        />
        <button type="button" onClick={onOpen} disabled={loading}
          className="rounded-md bg-primary/15 px-2 py-1 text-[10px] text-foreground hover:bg-primary/25 disabled:opacity-40">
          {loading ? <Loader2 size={10} className="animate-spin" /> : 'Open'}
        </button>
        <button type="button" onClick={onReload} disabled={!url}
          aria-label="Reload preview"
          className="rounded-md p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-30">
          <RefreshCw size={11} />
        </button>
        <button type="button" onClick={onOpenExternal} disabled={!url}
          aria-label="Open preview in the system browser"
          className="rounded-md p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-30">
          <ExternalLink size={11} />
        </button>
      </div>
      {projectPreview && (
        <p className="border-b border-border/10 px-2 py-1 text-[10px] text-muted-foreground/60">
          Project preview: <span className="font-mono">{previewLabel(projectPreview)}</span>
        </p>
      )}
      {error && <p className="px-2 py-1 text-[10.5px] text-rose-300" role="alert">{error}</p>}
      <div className="min-h-0 flex-1 bg-black/30">
        {url ? (
          <iframe
            key={frameKey}
            src={url}
            title="Local app preview"
            sandbox="allow-scripts allow-forms allow-popups"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0 bg-white"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <ExternalLink size={20} className="text-muted-foreground/40" />
            <p className="text-[11px] text-muted-foreground/70">
              No preview is running. Start a code preview or enter a loopback URL above.
            </p>
            <p className="text-[9.5px] text-muted-foreground/40">Only 127.0.0.1 / localhost is allowed.</p>
          </div>
        )}
      </div>
    </div>
  );
}

export function BrowserPanel() {
  const [input, setInput] = useState('http://127.0.0.1:3000');
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [projectPreview, setProjectPreview] = useState<string | null>(null);

  // Reuse the runtime's code-preview seam when one is running.
  useEffect(() => {
    let alive = true;
    fetch('/api/code/preview', { cache: 'no-store' })
      .then((res) => res.json())
      .then((body: { preview?: { url?: string; running?: boolean; status?: string } }) => {
        if (!alive) return;
        const candidate = body?.preview;
        const target = candidate?.url;
        if (!target || typeof target !== 'string') return;
        const decision = normalizePreviewUrl(target);
        if (!decision.ok || !decision.url) return;
        setProjectPreview(decision.url);
        setInput(decision.url);
        if (candidate?.running !== false) setUrl(decision.url);
      })
      .catch(() => { /* no preview is a normal state */ });
    return () => { alive = false; };
  }, []);

  const open = useCallback(() => {
    const decision = normalizePreviewUrl(input);
    if (!decision.ok || !decision.url) {
      setError(decision.error ?? 'Invalid preview URL');
      return;
    }
    setError(null);
    setLoading(true);
    setUrl(decision.url);
    setFrameKey((key) => key + 1);
    window.setTimeout(() => setLoading(false), 250);
  }, [input]);

  const openExternal = useCallback(() => {
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [url]);

  return (
    <BrowserPanelView
      url={url}
      input={input}
      error={error}
      loading={loading}
      frameKey={frameKey}
      projectPreview={projectPreview}
      onInput={setInput}
      onOpen={open}
      onReload={() => setFrameKey((key) => key + 1)}
      onOpenExternal={openExternal}
    />
  );
}
