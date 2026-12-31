'use client';

// Shared artifact preview body — the ONE renderer for Artifact Center previews
// and the right-side report panel. Kinds come from the runtime preview API
// (never guessed client-side); HTML renders sandboxed and Office docs fall back
// to the honest "no preview, download still works" state.

import { useMemo } from 'react';
import { AlertTriangle } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { downloadFromUrlInShell } from '@/lib/desktop/download';
import { VideoPlayer } from '@/components/media/video-player';
import { PdfViewer } from '@/components/artifacts/pdf-viewer';
import { FileViewer } from '@/components/files/file-viewer';
import { SpreadsheetViewer } from '@/components/files/spreadsheet-viewer';
import { fileExtension } from '@/lib/files/preview';
import { parseDelimitedTable } from '@/lib/files/tabular';
import {
  downloadUrl,
  inlineUrl,
  thumbnailUrl,
  type Artifact,
  type ArtifactPreview,
} from '@/lib/harness/clients/artifacts-browser';
import type { MessageQuote } from '@/types/chat';

function CsvPreview({ name, text, fill }: { name: string; text: string; fill?: boolean }) {
  const parsed = useMemo(() => {
    const ext = fileExtension(name);
    return parseDelimitedTable(text, { format: ext === 'tsv' ? 'tsv' : 'csv' });
  }, [name, text]);
  if (parsed.columns.length === 0) return null;
  return (
    <div className={cn('flex flex-col overflow-hidden rounded-lg glass-card-subtle', fill ? 'h-full' : 'max-h-80')}>
      <SpreadsheetViewer data={parsed} />
    </div>
  );
}

export function ArtifactPreviewBody({
  artifact,
  preview,
  onQuote,
  onPageChange,
  fill = false,
  className,
}: {
  artifact: Artifact;
  preview: ArtifactPreview | null;
  onQuote?: (quote: MessageQuote) => void;
  onPageChange?: (page: number) => void;
  /** Fill the parent height (right dock) instead of using a bounded preview box. */
  fill?: boolean;
  className?: string;
}) {
  if (!preview) {
    return <div className={cn('text-sm text-muted-foreground/60', className)}>Loading…</div>;
  }
  if (artifact.status === 'MISSING' || !preview.hasDownload) {
    return <PreviewUnavailable className={className} />;
  }
  switch (preview.kind) {
    case 'image':
      return (
        <img
          src={downloadUrl(artifact.id)}
          alt={artifact.name}
          className={cn('rounded-lg', fill ? 'max-h-full max-w-full object-contain' : 'max-h-80', className)}
        />
      );
    case 'video':
      // One shared player (custom controls, poster, honest error + retry). The
      // download route serves `inline=1` and honors byte ranges, so seeking
      // works; if the codec cannot play here the player says so and offers the
      // file instead of a dead black box.
      return (
        <div className={className}>
          <VideoPlayer
            src={inlineUrl(artifact.id)}
            poster={artifact.thumbnailKey ? thumbnailUrl(artifact.id) : undefined}
            downloadHref={downloadUrl(artifact.id)}
            fileName={artifact.name}
            onDownload={(event) =>
              downloadFromUrlInShell(event, downloadUrl(artifact.id), artifact.name)
            }
            label={`Video: ${artifact.name}`}
          />
        </div>
      );
    case 'pdf':
      // The real viewer: one page at a time (raster + text layer), page rail,
      // zoom, selection, and a quote that carries the page number.
      return (
        <PdfViewer
          artifactId={artifact.id}
          name={artifact.name}
          onQuote={onQuote}
          onPageChange={onPageChange}
          className={cn(fill ? 'h-full min-h-[24rem]' : 'h-[26rem]', className)}
        />
      );
    case 'html':
      // A self-contained report: rendered in an isolated context. `sandbox=""`
      // grants no scripts and an opaque origin, and the download route also sends
      // a `sandbox` CSP header for the inline response.
      return (
        <iframe
          src={inlineUrl(artifact.id)}
          title={artifact.name}
          sandbox=""
          className={cn('w-full rounded-lg glass-card-subtle', fill ? 'h-full min-h-[24rem]' : 'h-80', className)}
        />
      );
    case 'table':
      return preview.text
        ? <CsvPreview name={artifact.name} text={preview.text} fill={fill} />
        : <PreviewUnavailable className={className} />;
    case 'spreadsheet':
    case 'office_doc':
    case 'office_slides':
      return (
        <div className={cn('flex flex-col overflow-hidden rounded-lg glass-card-subtle', fill ? 'h-full min-h-[24rem]' : 'h-[26rem]', className)}>
          <FileViewer
            artifactId={artifact.id}
            name={artifact.name}
            url={downloadUrl(artifact.id)}
            mime={artifact.mimeType}
            bytes={artifact.sizeBytes}
          />
        </div>
      );
    case 'json':
    case 'code':
    case 'text':
    case 'markdown':
      return (
        <pre
          className={cn(
            'overflow-auto whitespace-pre-wrap break-words rounded-lg glass-card-subtle p-3 text-[11px] leading-relaxed text-foreground/85',
            fill ? 'h-full' : 'max-h-72',
            className,
          )}
        >
          {preview.text ?? ''}
        </pre>
      );
    default:
      return <PreviewUnavailable className={className} />;
  }
}

export function PreviewUnavailable({ className }: { className?: string }) {
  return (
    <div className={cn('glass-card-subtle rounded-lg p-4 text-sm text-muted-foreground/70 flex items-center gap-2', className)}>
      <AlertTriangle className="h-4 w-4 shrink-0" />
      No preview is available — you can still download the file.
    </div>
  );
}
