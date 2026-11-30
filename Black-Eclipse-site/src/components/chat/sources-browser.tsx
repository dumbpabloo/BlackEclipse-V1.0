"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, FileText, Loader2, ShieldQuestion } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  listSourceRecords,
  type SourceRecord,
  type SourceRecordPage,
} from "@/lib/harness/clients/provenance-client";

const PAGE_SIZE = 25;

type Scope = "thread" | "turn";

interface SourcesBrowserProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runId?: string;
  threadId?: string;
}

function shortSha(value: string): string {
  return value ? value.slice(0, 12) : "—";
}

function when(value: string): string {
  try {
    return new Date(value).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return value;
  }
}

function paramsPreview(record: SourceRecord): string {
  const entries = Object.entries(record.params ?? {});
  if (entries.length === 0) return "no arguments";
  return entries
    .slice(0, 5)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" · ");
}

export function SourcesBrowser({ open, onOpenChange, runId, threadId }: SourcesBrowserProps) {
  const canTurn = Boolean(runId);
  const canThread = Boolean(threadId);
  const [scope, setScope] = useState<Scope>(canThread ? "thread" : "turn");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<SourceRecordPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setScope(canThread ? "thread" : "turn");
    setOffset(0);
  }, [open, canThread]);

  useEffect(() => {
    if (!open) return;
    if (scope === "thread" && !threadId) return;
    if (scope === "turn" && !runId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    listSourceRecords({
      threadId: scope === "thread" ? threadId : undefined,
      runId: scope === "turn" ? runId : undefined,
      limit: PAGE_SIZE,
      offset,
    })
      .then((result) => {
        if (!cancelled) setPage(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, scope, threadId, runId, offset]);

  const rows = page?.records ?? [];
  const total = page?.total ?? 0;
  const pageNumber = Math.floor(offset / PAGE_SIZE) + 1;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const title = useMemo(
    () => (scope === "thread" ? "Sources in this thread" : "Sources in this turn"),
    [scope],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass-card-strong max-h-[78vh] w-[min(760px,94vw)] overflow-hidden p-0">
        <DialogHeader className="border-b border-border/30 p-4">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <FileText size={15} className="text-muted-foreground" />
            Sources
          </DialogTitle>
          <DialogDescription className="text-[11px] text-muted-foreground">
            Every executed tool call, with redacted arguments and a result fingerprint.
            Cross-check the answer against what was actually read.
          </DialogDescription>
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              disabled={!canTurn}
              onClick={() => {
                setScope("turn");
                setOffset(0);
              }}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                scope === "turn"
                  ? "border-border/60 bg-accent text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
                !canTurn && "cursor-not-allowed opacity-40",
              )}
            >
              This turn
            </button>
            <button
              type="button"
              disabled={!canThread}
              onClick={() => {
                setScope("thread");
                setOffset(0);
              }}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                scope === "thread"
                  ? "border-border/60 bg-accent text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
                !canThread && "cursor-not-allowed opacity-40",
              )}
            >
              Whole thread
            </button>
            <span className="ml-auto text-[10px] text-muted-foreground">
              {total} record{total === 1 ? "" : "s"}
            </span>
          </div>
        </DialogHeader>

        <div className="max-h-[54vh] overflow-y-auto px-4 py-2">
          {loading && (
            <div className="flex items-center gap-2 py-8 text-[11px] text-muted-foreground">
              <Loader2 size={13} className="animate-spin" /> Reading source records…
            </div>
          )}
          {!loading && error && (
            <div className="flex items-start gap-2 py-8 text-[11px] text-amber-500">
              <ShieldQuestion size={14} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {!loading && !error && rows.length === 0 && (
            <div className="py-10 text-center text-[11px] text-muted-foreground">
              No tool executions recorded for this {scope === "thread" ? "thread" : "turn"} yet.
            </div>
          )}
          {!loading && !error && rows.length > 0 && (
            <ul className="divide-y divide-border/20">
              {rows.map((record) => (
                <li key={record.id} className="py-2.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="rounded border border-border/40 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
                      {record.sourceType}
                    </span>
                    <span className="font-mono text-[11px] text-foreground">{record.tool}</span>
                    {record.identifier && (
                      <span className="truncate text-[11px] text-foreground/90">
                        {record.identifier}
                      </span>
                    )}
                    <span
                      className={cn(
                        "ml-auto font-mono text-[9px] uppercase",
                        record.status === "ok" ? "text-emerald-500" : "text-rose-500",
                      )}
                    >
                      {record.status}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                    {paramsPreview(record)}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[9px] text-muted-foreground">
                    <span>{record.provider || "provider unknown"}</span>
                    <span>sha {shortSha(record.resultSha256)}</span>
                    <span>{record.bytes.toLocaleString()} bytes</span>
                    <span>{when(record.createdAt)}</span>
                    {record.errorCode && <span className="text-rose-500">{record.errorCode}</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border/30 px-4 py-2 text-[10px] text-muted-foreground">
          <span>{title}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              className="rounded p-1 transition-colors hover:text-foreground disabled:opacity-30"
              aria-label="Previous page"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="tabular-nums">
              {pageNumber} / {pageCount}
            </span>
            <button
              type="button"
              disabled={!page?.hasMore || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              className="rounded p-1 transition-colors hover:text-foreground disabled:opacity-30"
              aria-label="Next page"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
