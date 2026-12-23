'use client';

// Universal file viewer: renders text/code, images, PDF, audio and video inline,
// and offers an honest open/download fallback for opaque binaries (office docs,
// archives, parquet, ...). Used by the workbench Open File panel and by chat
// attachment previews.

import { useEffect, useState } from 'react';
import { Download, FileText, Loader2 } from '@/lib/icons';
import { filePreviewKind, fileMime, readTextPrefix } from '@/lib/files/preview';

const TEXT_PREVIEW_BYTES = 512 * 1024;

export interface FileViewerProps {
  name: string;
  url: string;
  /** Known media type, when the caller already has it. */
  mime?: string | null;
  /** Pre-loaded text (session paste or redacted editor read). */
  text?: string;
  /** Whether pre-loaded/served text was truncated at the preview bound. */
  truncated?: boolean;
  /** Optional byte size for the metadata footer. */
  bytes?: number | null;
  className?: string;
}

function formatBytes(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n)) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function FileViewer({
  name,
  url,
  mime,
  text,
  truncated: knownTruncated,
  bytes,
  className,
}: FileViewerProps) {
  const kind = filePreviewKind(name, mime ?? fileMime(name));
  const [loadedText, setLoadedText] = useState<{ text: string; truncated: boolean } | null>(
    text !== undefined ? { text, truncated: Boolean(knownTruncated) } : null,
  );
  const [loading, setLoading] = useState(kind === 'text' && text === undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (kind !== 'text') {
      setLoading(false);
      return;
    }
    if (text !== undefined) {
      setLoadedText({ text, truncated: Boolean(knownTruncated) });
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoadedText(null);
    setLoading(true);
    readTextPrefix(TEXT_PREVIEW_BYTES, url)
      .then((result) => {
        if (cancelled) return;
        setLoadedText(result);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not open that file');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, text, knownTruncated, url]);

  if (kind === 'image') {
    return (
      <div className={`flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black/20 p-3 ${className ?? ''}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={name} className="max-h-full max-w-full rounded-lg object-contain" />
      </div>
    );
  }

  if (kind === 'pdf') {
    return (
      <iframe
        title={name}
        src={url}
        className={`min-h-0 flex-1 w-full border-0 bg-white ${className ?? ''}`}
      />
    );
  }

  if (kind === 'audio') {
    return (
      <div className={`flex flex-1 flex-col items-center justify-center gap-3 p-6 ${className ?? ''}`}>
        <FileText size={28} className="text-muted-foreground/60" />
        <p className="max-w-full truncate text-xs text-foreground/90">{name}</p>
        <audio controls src={url} className="w-full max-w-md" />
      </div>
    );
  }

  if (kind === 'video') {
    return (
      <div className={`flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black/20 p-2 ${className ?? ''}`}>
        <video controls src={url} className="max-h-full max-w-full rounded-lg" />
      </div>
    );
  }

  if (kind === 'text') {
    if (loading) {
      return (
        <div className="flex flex-1 items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
          <Loader2 size={14} className="animate-spin" /> Opening file…
        </div>
      );
    }
    if (error) {
      return (
        <div className="m-3 rounded-lg border border-rose-500/30 bg-rose-500/5 p-2.5 text-[11px] text-rose-300" role="alert">
          {error}
        </div>
      );
    }
    return (
      <div className={`flex min-h-0 flex-1 flex-col ${className ?? ''}`}>
        {loadedText?.truncated && (
          <p className="border-b border-border/10 px-3 py-1 text-[10px] text-amber-300/80">
            Showing the first {Math.round(TEXT_PREVIEW_BYTES / 1024)} KB — the full file is still attached/downloadable.
          </p>
        )}
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-relaxed text-foreground/85">
          {loadedText?.text ?? ''}
        </pre>
      </div>
    );
  }

  // Opaque binary (office docs, archives, parquet, ...): never pretend to render it.
  return (
    <div className={`flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center ${className ?? ''}`}>
      <FileText size={28} className="text-muted-foreground/60" />
      <p className="max-w-full break-all text-xs font-medium text-foreground">{name}</p>
      <p className="text-[11px] text-muted-foreground">
        This file type cannot be previewed inline{formatBytes(bytes) ? ` (${formatBytes(bytes)})` : ''}.
      </p>
      <a
        href={url}
        download={name}
        className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-3 py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:bg-primary/25"
      >
        <Download size={12} /> Open / download {name}
      </a>
    </div>
  );
}
