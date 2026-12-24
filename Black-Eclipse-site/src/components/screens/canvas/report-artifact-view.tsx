'use client';

// Right-side report viewer — loads ONE Artifact Center artifact and renders its
// bounded preview through the shared ArtifactPreviewBody. The open request is a
// report artifact id chosen by the report watcher (or the user); nothing here
// synthesizes content or pretends an unsupported format can be previewed.

import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2 } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { downloadFromUrlInShell } from '@/lib/desktop/download';
import {
  downloadUrl,
  getArtifact,
  getPreview,
  type Artifact,
  type ArtifactPreview,
} from '@/lib/harness/clients/artifacts-browser';
import { ArtifactPreviewBody } from '@/components/artifacts/artifact-preview';
import type { MessageQuote } from '@/types/chat';

function humanSize(bytes: number | null): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[index]}`;
}

export function ReportArtifactView({
  artifactId,
  fallbackName,
  className,
}: {
  artifactId: string;
  fallbackName?: string;
  className?: string;
}) {
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [preview, setPreview] = useState<ArtifactPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setArtifact(null);
    setPreview(null);
    setLoading(true);
    setError(null);
    void getArtifact(artifactId)
      .then((detail) => {
        if (cancelled) return undefined;
        setArtifact(detail);
        return getPreview(artifactId)
          .catch(() => ({
            kind: 'unsupported',
            status: 'FAILED' as const,
            mimeType: detail.mimeType,
            name: detail.name,
            sizeBytes: detail.sizeBytes,
            thumbnailKey: null,
            text: null,
            hasDownload: true,
          }))
          .then((result) => {
            if (!cancelled) setPreview(result);
          });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load this report.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId]);

  // A selected passage from the PDF preview becomes a normal chat quote.
  const onQuote = useCallback((quote: MessageQuote) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('be:chat-quote', { detail: quote }));
    }
  }, []);

  if (loading) {
    return (
      <div className={cn('flex h-full min-h-40 items-center justify-center gap-2 text-[12px] text-muted-foreground/60', className)}>
        <Loader2 size={14} className="animate-spin" /> Loading report…
      </div>
    );
  }
  if (error || !artifact) {
    return (
      <div className={cn('flex h-full min-h-40 flex-col items-center justify-center gap-1 px-4 text-center', className)}>
        <p className="text-[13px] font-medium text-foreground">{fallbackName || 'Report'}</p>
        <p className="text-[11px] text-rose-300/90" role="alert">{error || 'This report is no longer available.'}</p>
      </div>
    );
  }

  const href = downloadUrl(artifact.id);
  return (
    <div className={cn('flex h-full min-h-0 flex-col gap-2', className)}>
      <div className="min-h-0 flex-1 overflow-auto">
        <ArtifactPreviewBody
          artifact={artifact}
          preview={preview}
          onQuote={onQuote}
          fill
          className="h-full"
        />
      </div>
      <footer className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-border/30 px-3 py-2 text-[11px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate font-medium text-foreground/90" title={artifact.name}>
          {artifact.name}
        </span>
        <span>{artifact.category}</span>
        {artifact.sizeBytes != null ? <span>{humanSize(artifact.sizeBytes)}</span> : null}
        <a
          href={href}
          onClick={(event) => downloadFromUrlInShell(event, href, artifact.name)}
          className="inline-flex items-center gap-1 rounded-full border border-border/50 px-2.5 py-0.5 text-foreground hover:bg-white/[0.06]"
        >
          <Download size={11} /> Download
        </a>
      </footer>
    </div>
  );
}
