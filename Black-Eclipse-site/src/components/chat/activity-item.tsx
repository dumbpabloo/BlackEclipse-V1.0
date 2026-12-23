'use client';

// ── ActivityItemRow — one tool/retrieval operation the agent performed ──────
// Compact by default: an icon, a human label, a status, an optional duration,
// and an optional result summary. Expandable only when there is something safe
// and useful to show (a failure code, a source name, the raw operation, or the
// bounded Python source that ran). The code lives INSIDE this disclosure — it
// is never a second, always-visible panel.
//
// It never shows raw JSON, credentials, or chain-of-thought. The "technical"
// details it can reveal are the operation name and a failure code — the things
// a developer-facing view is allowed to show.

import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Brain, Check, ChevronRight, Globe, Loader2, Scissors, Search, Sigma, ShieldAlert, SquareCode, Wrench } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n/use-t';
import type { ActivityItem, TurnChange } from '@/lib/agent/response-model';
import { ActivityDiff, ChangeDiagnosticsList } from './activity-diff';

export interface ActivityItemRowProps {
  item: ActivityItem;
  /**
   * The change this step made, when the runtime reported one. The row owns its
   * diff (Hermes-style) instead of the turn showing a second copy below.
   */
  change?: TurnChange;
  /** Global preference: keep the row and its counts, but not the code. */
  showDiffs?: boolean;
  /** Tighter type/spacing for the floating dock. */
  compact?: boolean;
  /** The step the agent is on right now — gently foregrounded while it runs. */
  latest?: boolean;
}

/** A conservative duration format — only shown when the runtime reported one. */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** Pick a category icon from the operation kind/name (display only). */
function CategoryIcon({ item, className }: { item: ActivityItem; className?: string }) {
  if (item.kind === 'recall') return <Brain size={12} className={className} />;
  if (item.kind === 'bounded') return <Scissors size={12} className={className} />;
  if (item.kind === 'retrieval') return <Globe size={12} className={className} />;
  if (/search|research/.test(item.name)) return <Search size={12} className={className} />;
  if (/^analysis_|^execute_(python|code|javascript|typescript)|^execute_code|^scaffold_kit|^tool_code$/.test(item.name)) {
    return <SquareCode size={12} className={className} />;
  }
  if (/calc|rsi|sma|indicator|technical/.test(item.name)) return <Sigma size={12} className={className} />;
  return <Wrench size={12} className={className} />;
}

export function ActivityItemRow({ item, change, showDiffs = true, compact = false, latest = false }: ActivityItemRowProps) {
  const t = useT();
  const [open, setOpen] = useState(() => Boolean(change?.diff) && showDiffs);
  const userToggled = useRef(false);
  const failed = item.status === 'failed';
  const running = item.status === 'running';
  const preview = item.codePreview;
  const previewLines = preview ? preview.text.split('\n').length : 0;
  // A refused code step shows its ONE plain sentence instead of the operation
  // label; the raw code stays behind "details".
  const refused = Boolean(item.reasonKey);
  const hasDiff = Boolean(change?.diff) && showDiffs;
  const errorCount = change?.diagnostics?.errors ?? 0;
  const warningCount = change?.diagnostics?.warnings ?? 0;

  // A file edit opens by default (the change is the point) unless the operator
  // turned code diffs off. A diff that arrives after mount — the change event
  // lands just before tool.completed — opens once, unless the user has already
  // chosen otherwise for this row.
  useEffect(() => {
    if (!hasDiff || userToggled.current) return;
    setOpen(true);
  }, [hasDiff]);

  // A coding-harness row: when the runtime supplied a `detail` (the command, the
  // file path, the changed paths), the label becomes the quiet prefix and the
  // detail is the primary line — the way a real harness shows what it is doing.
  const hasDetail = Boolean(item.detail);

  // Reveal the operation name + failure code only when they exist. A plain
  // successful tool with no extras stays a single line.
  const hasDetails =
    Boolean(item.code) ||
    item.kind === 'retrieval' ||
    Boolean(item.name) ||
    hasDiff ||
    errorCount + warningCount > 0;

  const toggle = () => {
    if (!hasDetails) return;
    userToggled.current = true;
    setOpen((value) => !value);
  };

  return (
    <div className={cn('group/act transition-opacity', latest && 'bg-primary/[0.05]', !latest && !running && 'opacity-85 hover:opacity-100', compact ? 'text-[11px]' : 'text-[12px]')}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={hasDetails ? open : undefined}
        disabled={!hasDetails}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors',
          hasDetails && 'cursor-pointer hover:bg-accent/50',
        )}
      >
        <span className={cn('grid w-4 shrink-0 place-items-center', failed ? 'text-rose-400' : refused ? 'text-amber-500' : running ? 'text-primary' : 'text-muted-foreground/50')}>
          {running ? <Loader2 size={12} className="animate-spin" />
            : failed ? <AlertCircle size={12} />
            : refused ? <ShieldAlert size={12} />
            : <CategoryIcon item={item} />}
        </span>
        <span className={cn('min-w-0 flex-1 truncate', failed ? 'text-rose-300' : refused ? 'text-amber-300/90' : running ? 'text-foreground/85' : 'text-muted-foreground/80')}>
          {refused && item.reasonKey ? t(item.reasonKey) : (
            hasDetail ? (
              <>
                <span className="text-muted-foreground/60">{item.label} </span>
                <span className="font-mono text-foreground/80">{item.detail}</span>
              </>
            ) : item.label
          )}
        </span>
        {change && ((change.additions ?? 0) > 0 || (change.deletions ?? 0) > 0) && (
          <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
            {(change.additions ?? 0) > 0 && <span className="text-emerald-400/85">+{change.additions}</span>}
            {(change.deletions ?? 0) > 0 && <span className="text-rose-400/85">−{change.deletions}</span>}
          </span>
        )}
        {errorCount > 0 ? (
          <span className="shrink-0 text-[10px] text-amber-300/90" title={`${errorCount} error${errorCount === 1 ? '' : 's'} from this edit`}>
            {errorCount} error{errorCount === 1 ? '' : 's'}
          </span>
        ) : warningCount > 0 ? (
          <span className="shrink-0 text-[10px] text-amber-300/70">
            {warningCount} warning{warningCount === 1 ? '' : 's'}
          </span>
        ) : null}
        {item.summary && !running && !failed && (
          <span className="shrink-0 text-muted-foreground/60">{item.summary}</span>
        )}
        {item.durationMs != null && !running && (
          <span className="w-14 shrink-0 text-right font-mono text-[10px] text-muted-foreground/45 tabular-nums">
            {formatDuration(item.durationMs)}
          </span>
        )}
        {!running && !failed && <Check size={11} className="shrink-0 text-primary/50" />}
        {hasDetails && (
          <ChevronRight
            size={11}
            className={cn(
              'shrink-0 text-muted-foreground/40 transition-transform',
              open && 'rotate-90',
            )}
          />
        )}
      </button>

      {open && (
        <div className="ml-6 mt-0.5 space-y-1.5 border-l border-border/30 pb-1 pl-3">
          {hasDiff && change && <ActivityDiff change={change} compact={compact} />}
          {change?.diagnostics && (errorCount > 0 || warningCount > 0) && (
            <ChangeDiagnosticsList diagnostics={change.diagnostics} />
          )}
          <dl className="space-y-0.5 font-mono text-[10.5px] text-muted-foreground/70">
            <div className="flex gap-2">
              <dt className="text-muted-foreground/50">operation</dt>
              <dd className="break-all">{item.name}</dd>
            </div>
            {item.kind === 'retrieval' && item.source && (
              <div className="flex gap-2">
                <dt className="text-muted-foreground/50">source</dt>
                <dd>{item.source}</dd>
              </div>
            )}
            {item.code && (
              <div className="flex gap-2">
                <dt className="text-muted-foreground/50">error</dt>
                <dd className="text-rose-300/90">{item.code}</dd>
              </div>
            )}
            {preview && (
              <div className="mt-1">
                <div className="flex gap-2">
                  <dt className="shrink-0 text-muted-foreground/50">code</dt>
                  <dd className="text-muted-foreground/50">
                    {preview.language} · {previewLines} line{previewLines === 1 ? '' : 's'}
                    {preview.truncated && (
                      <span className="text-amber-300/70">
                        {' '}· showing {preview.text.length.toLocaleString()} of{' '}
                        {preview.totalChars.toLocaleString()} chars
                      </span>
                    )}
                  </dd>
                </div>
                <pre className="mt-1 max-h-64 overflow-auto border border-border/20 bg-black/15 p-2 text-[10.5px] leading-relaxed text-foreground/80">
                  <code>{preview.text}</code>
                </pre>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}
