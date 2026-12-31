'use client';

// Universal file viewer: renders text/code, CSV/TSV tables, Excel/Parquet
// spreadsheets, Word/PowerPoint docs, images, PDF, audio and video inline, and
// offers an honest open/download fallback for opaque binaries.

import { useEffect, useMemo, useState } from 'react';
import { Download, FileText, Loader2 } from '@/lib/icons';
import { fileExtension, fileMime, filePreviewKind, readTextPrefix } from '@/lib/files/preview';
import {
  fetchStructuredPreview,
  parseDelimitedTable,
  type StructuredPreview,
} from '@/lib/files/tabular';
import {
  OfficeDocViewer,
  OfficeSlidesViewer,
  SpreadsheetViewer,
} from '@/components/files/spreadsheet-viewer';

const TEXT_PREVIEW_BYTES = 512 * 1024;
const SHEET_PAGE_SIZE = 200;

export interface FileViewerProps {
  name: string;
  url: string;
  /** Optional artifact ID when previewing an Artifact Center item. */
  artifactId?: string;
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

function DownloadFallback({
  name,
  url,
  bytes,
  reason,
  className,
}: {
  name: string;
  url: string;
  bytes?: number | null;
  reason?: string;
  className?: string;
}) {
  return (
    <div className={`flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center ${className ?? ''}`}>
      <FileText size={28} className="text-muted-foreground/60" />
      <p className="max-w-full break-all text-xs font-medium text-foreground">{name}</p>
      <p className="max-w-md text-[11px] text-muted-foreground">
        {reason || `This file type cannot be previewed inline${formatBytes(bytes) ? ` (${formatBytes(bytes)})` : ''}.`}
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

export function FileViewer({
  name,
  url,
  artifactId,
  mime,
  text,
  truncated: knownTruncated,
  bytes,
  className,
}: FileViewerProps) {
  const kind = filePreviewKind(name, mime ?? fileMime(name));
  const isTextLike = kind === 'text' || kind === 'table';
  const isStructured = kind === 'spreadsheet' || kind === 'office';

  const [loadedText, setLoadedText] = useState<{ text: string; truncated: boolean } | null>(
    text !== undefined ? { text, truncated: Boolean(knownTruncated) } : null,
  );
  const [structured, setStructured] = useState<StructuredPreview | null>(null);
  const [sheet, setSheet] = useState<string | undefined>(undefined);
  const [offset, setOffset] = useState(0);
  const [showingRaw, setShowingRaw] = useState(false);
  const [loading, setLoading] = useState(
    (isTextLike && text === undefined) || isStructured,
  );
  const [error, setError] = useState<string | null>(null);

  // Reset pagination/sheet when switching files.
  useEffect(() => {
    setSheet(undefined);
    setOffset(0);
    setShowingRaw(false);
  }, [name, url, artifactId]);

  useEffect(() => {
    setError(null);
    if (!isTextLike) return;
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
        if (!cancelled) setLoadedText(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not open that file');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isTextLike, text, knownTruncated, url]);

  useEffect(() => {
    if (!isStructured) {
      setStructured(null);
      if (!isTextLike) setLoading(false);
      return;
    }
    const controller = new AbortController();
    setError(null);
    setLoading(true);
    fetchStructuredPreview({
      name,
      url,
      artifactId,
      sheet,
      offset,
      limit: SHEET_PAGE_SIZE,
      signal: controller.signal,
    })
      .then((preview) => {
        if (!controller.signal.aborted) setStructured(preview);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Could not open that file');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [isStructured, isTextLike, name, url, artifactId, sheet, offset]);

  const parsedTable = useMemo(() => {
    if (kind !== 'table' || !loadedText) return null;
    const ext = fileExtension(name);
    return parseDelimitedTable(loadedText.text, {
      format: ext === 'tsv' ? 'tsv' : 'csv',
      sourceTruncated: loadedText.truncated,
    });
  }, [kind, loadedText, name]);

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

  if (isStructured) {
    if (loading && !structured) {
      return (
        <div className="flex flex-1 items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
          <Loader2 size={14} className="animate-spin" /> Opening {name}…
        </div>
      );
    }
    if (error) {
      return <DownloadFallback name={name} url={url} bytes={bytes} reason={error} className={className} />;
    }
    if (!structured || structured.kind === 'unsupported' || structured.kind === 'error') {
      return (
        <DownloadFallback
          name={name}
          url={url}
          bytes={bytes}
          reason={structured && 'reason' in structured ? structured.reason : undefined}
          className={className}
        />
      );
    }
    if (structured.kind === 'spreadsheet') {
      return (
        <SpreadsheetViewer
          data={structured}
          onSheetChange={(nextSheet) => {
            setSheet(nextSheet);
            setOffset(0);
          }}
          onPageChange={(nextOffset) => setOffset(nextOffset)}
          className={className}
        />
      );
    }
    if (structured.kind === 'office_doc') {
      return <OfficeDocViewer data={structured} className={className} />;
    }
    if (structured.kind === 'office_slides') {
      return <OfficeSlidesViewer data={structured} className={className} />;
    }
  }

  if (isTextLike) {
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
    if (kind === 'table' && parsedTable && !showingRaw) {
      return (
        <SpreadsheetViewer
          data={parsedTable}
          rawToggle={{ showingRaw, onToggle: () => setShowingRaw(true) }}
          className={className}
        />
      );
    }
    return (
      <div className={`flex min-h-0 flex-1 flex-col ${className ?? ''}`}>
        {kind === 'table' && (
          <div className="flex items-center justify-end border-b border-border/15 px-3 py-1">
            <button
              type="button"
              onClick={() => setShowingRaw(false)}
              className="rounded-md border border-border/25 px-2 py-0.5 text-[10.5px] text-muted-foreground hover:bg-white/5 hover:text-foreground"
            >
              Table view
            </button>
          </div>
        )}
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

  return <DownloadFallback name={name} url={url} bytes={bytes} className={className} />;
}
