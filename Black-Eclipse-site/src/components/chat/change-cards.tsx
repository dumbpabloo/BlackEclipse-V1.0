'use client';

// ── ChangeCards — the files an assistant turn changed ───────────────────────
// A compact summary ("3 files changed · +12 −4"). The per-file diff now lives
// inside the tool row that made it (Hermes-style), so this card does NOT repeat
// every diff by default. Opening it reveals the runtime's bounded previews for
// changes with no matching tool row — e.g. a turn persisted before change
// correlation existed, or a background/checkpoint change.
//
// The text is bounded and secret-scrubbed by the runtime; when it was capped
// the card says so instead of pretending it has the whole change. `DiffLines`
// is the shared body — the same colored rendering the Agent Workspace's Changes
// panel uses.

import { useState } from 'react';
import { ChevronRight, FileCode2 } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { TurnChange } from '@/lib/agent/response-model';

const MARK: Record<TurnChange['change'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
};

const MARK_TONE: Record<TurnChange['change'], string> = {
  added: 'text-emerald-400',
  modified: 'text-amber-400',
  deleted: 'text-rose-400',
  renamed: 'text-sky-400',
};

/**
 * The colored body of a unified diff — the ONE renderer shared by the chat
 * cards and the workspace Changes panel. Renders the runtime's text verbatim:
 * only diff-significant prefixes are styled, everything else passes through.
 */
export function DiffLines({ text, className }: { text: string; className?: string }) {
  return (
    <pre className={cn('overflow-x-auto whitespace-pre font-mono text-[11px] leading-[1.55]', className)}>
      {text.split('\n').map((line, i) => (
        <span
          key={i}
          className={cn(
            'block px-2',
            line.startsWith('+') && !line.startsWith('+++') && 'bg-emerald-500/10 text-emerald-300',
            line.startsWith('-') && !line.startsWith('---') && 'bg-rose-500/10 text-rose-300',
            line.startsWith('@@') && 'text-sky-300/80',
            (line.startsWith('+++') || line.startsWith('---')) && 'text-muted-foreground/50',
          )}
        >
          {line || ' '}
        </span>
      ))}
    </pre>
  );
}

function ChangeRow({ change }: { change: TurnChange }) {
  const label = change.path.split(/[\\/]/).pop() ?? change.path;
  return (
    <div className="rounded-lg border border-white/10 dark:border-white/5">
      <div className="flex items-center gap-2 px-2 py-1.5" title={change.path}>
        <span className={cn('w-3 shrink-0 font-mono text-[11px] font-medium', MARK_TONE[change.change])}>
          {MARK[change.change]}
        </span>
        <FileCode2 size={12} className="shrink-0 text-muted-foreground/50" />
        <span className="min-w-0 truncate font-mono text-[11.5px] text-foreground/85">{label}</span>
        {change.edits != null && change.edits > 1 && (
          <span className="text-[10.5px] text-muted-foreground/50">{change.edits}×</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-[10px] tabular-nums">
          {change.additions != null && <span className="text-emerald-400/80">+{change.additions}</span>}
          {change.deletions != null && <span className="text-rose-400/80">−{change.deletions}</span>}
        </span>
      </div>
      {change.diff && (
        <div className="max-h-80 overflow-auto border-t border-white/10 dark:border-white/5">
          <DiffLines text={change.diff} />
        </div>
      )}
      {change.truncated && (
        <p className="border-t border-white/10 px-2.5 py-1 text-[10.5px] text-amber-300/80 dark:border-white/5">
          The runtime capped this preview; the change itself is complete.
        </p>
      )}
    </div>
  );
}

/** All of a turn's changes: a compact summary, expandable to the previews. */
export function ChangeCards({ changes, compact = false }: { changes: TurnChange[]; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  if (changes.length === 0) return null;
  const additions = changes.reduce((sum, change) => sum + (change.additions ?? 0), 0);
  const deletions = changes.reduce((sum, change) => sum + (change.deletions ?? 0), 0);
  const files = `${changes.length} file${changes.length === 1 ? '' : 's'} changed`;

  return (
    <div
      className={cn(
        'glass-card-subtle mb-2 w-full overflow-hidden rounded-xl border border-white/10 dark:border-white/5',
        compact ? 'text-[11px]' : 'text-[12px]',
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-white/[0.04]"
      >
        <FileCode2 size={12} className="shrink-0 text-muted-foreground/60" />
        <span className="min-w-0 flex-1 truncate text-foreground/85">{files}</span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums">
          {additions > 0 && <span className="text-emerald-400/80">+{additions}</span>}
          {additions > 0 && deletions > 0 && ' '}
          {deletions > 0 && <span className="text-rose-400/80">−{deletions}</span>}
        </span>
        <ChevronRight
          size={11}
          className={cn('shrink-0 text-muted-foreground/40 transition-transform', open && 'rotate-90')}
        />
      </button>
      {open && (
        <div className="space-y-1 border-t border-white/10 p-1.5 dark:border-white/5">
          {changes.map((change) => (
            <ChangeRow key={change.path} change={change} />
          ))}
        </div>
      )}
    </div>
  );
}
