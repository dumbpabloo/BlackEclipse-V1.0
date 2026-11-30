'use client';

// ── ActivityDiff — the change an edit tool made, inline under its row ────────
// The runtime already produced a bounded, redacted unified diff; this renders
// it verbatim (never re-derived) with the shared parser and the dependency-free
// tokenizer the Code screen uses. Add/remove lines get a tint and a 2px gutter,
// so the before/after reads by color, not by inspecting `+`/`-` markers.

import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { parseDiffLines, type DiffLine } from '@/lib/code/diff-sections';
import { languageFor, tokenizeLine, type Token } from '@/lib/code/highlight';
import type { ChangeDiagnostic, ChangeDiagnostics, TurnChange } from '@/lib/agent/response-model';

const TOKEN_CLASS: Record<Token['kind'], string> = {
  plain: '',
  keyword: 'text-sky-300',
  string: 'text-amber-200',
  number: 'text-violet-300',
  comment: 'text-muted-foreground/55 italic',
  literal: 'text-emerald-300',
};

const SEVERITY_TONE: Record<ChangeDiagnostic['severity'], string> = {
  error: 'text-rose-300',
  warning: 'text-amber-300',
  information: 'text-sky-300',
  hint: 'text-muted-foreground/60',
};

const MAX_LINES = 240;

function Highlighted({ text, language }: { text: string; language: ReturnType<typeof languageFor> }) {
  return (
    <>
      {tokenizeLine(text, language).map((token, index) => (
        <span key={index} className={TOKEN_CLASS[token.kind]}>{token.text}</span>
      ))}
    </>
  );
}

export function ActivityDiff({
  change,
  compact = false,
}: {
  change: TurnChange;
  compact?: boolean;
}) {
  const lines = useMemo(() => {
    const parsed = parseDiffLines(change.diff ?? '');
    const out: DiffLine[] = [];
    for (const line of parsed) {
      if (line.kind === 'hunk') {
        // Keep hunks readable: a blank separator between distant regions, no
        // `@@` noise in the compact card.
        if (out.length > 0) out.push({ kind: 'context' as const, text: '' });
        continue;
      }
      if (line.kind === 'meta') continue;
      out.push(line);
    }
    return out;
  }, [change.diff]);
  const language = useMemo(() => languageFor(change.path), [change.path]);
  const visible = lines.slice(0, compact ? 120 : MAX_LINES);
  const hidden = lines.length - visible.length;

  if (!change.diff || lines.length === 0) return null;

  return (
    <div className="min-w-0">
      <div
        className={cn(
          'max-h-72 overflow-auto rounded-md border border-border/30 bg-black/15 font-mono leading-[1.55] text-[10.5px]',
          'overscroll-y-auto overscroll-x-contain',
        )}
        data-slot="activity-diff"
      >
        {visible.map((line, index) => (
          <div
            key={`${index}:${line.newLine ?? line.oldLine ?? 0}`}
            className={cn(
              'flex min-w-max border-l-2',
              line.kind === 'add' && 'border-emerald-500/50 bg-emerald-500/10',
              line.kind === 'del' && 'border-rose-500/50 bg-rose-500/10',
              line.kind === 'context' && 'border-transparent',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'w-4 shrink-0 select-none text-center',
                line.kind === 'add' && 'text-emerald-400/80',
                line.kind === 'del' && 'text-rose-400/80',
                line.kind === 'context' && 'text-muted-foreground/30',
              )}
            >
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
            </span>
            <span className="whitespace-pre px-1.5 text-foreground/85">
              {line.text ? <Highlighted language={language} text={line.text} /> : ' '}
            </span>
          </div>
        ))}
      </div>
      {hidden > 0 && (
        <p className="mt-1 text-[10px] text-muted-foreground/55">
          {hidden.toLocaleString()} more line{hidden === 1 ? '' : 's'} — open Builds for the full change.
        </p>
      )}
      {change.truncated && (
        <p className="mt-1 text-[10px] text-amber-300/80">
          The runtime capped this preview; the change itself is complete.
        </p>
      )}
    </div>
  );
}

/** The diagnostics an edit introduced, bounded and already redacted by the runtime. */
export function ChangeDiagnosticsList({ diagnostics }: { diagnostics: ChangeDiagnostics }) {
  const shown = diagnostics.items.filter(
    (item) => item.severity === 'error' || item.severity === 'warning',
  );
  if (shown.length === 0) return null;
  return (
    <ul className="m-0 grid list-none gap-1 rounded-md border border-amber-500/20 bg-amber-500/[0.04] p-1.5 pl-2 text-[10.5px]">
      {shown.slice(0, 5).map((item, index) => (
        <li key={`${item.line ?? 0}:${item.column ?? 0}:${index}`} className="flex min-w-0 gap-1.5">
          <span className={cn('shrink-0 font-mono uppercase', SEVERITY_TONE[item.severity])}>
            {item.severity}
          </span>
          {item.line != null && (
            <span className="shrink-0 font-mono text-muted-foreground/55 tabular-nums">
              {item.line}
              {item.column != null ? `:${item.column}` : ''}
            </span>
          )}
          <span className="min-w-0 break-words text-foreground/75">{item.message}</span>
        </li>
      ))}
      {diagnostics.truncated != null && diagnostics.truncated > 0 && (
        <li className="pl-1 text-muted-foreground/55">
          …and {diagnostics.truncated} more
        </li>
      )}
    </ul>
  );
}
