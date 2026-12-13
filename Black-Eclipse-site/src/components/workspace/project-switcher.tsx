'use client';

// ── ProjectSwitcher — the one opencode-style project menu ─────────────────────
// Presentational on purpose: the chat pill and the Builds bar each supply their
// own binding (per-chat vs global) through `useWorkspaceProjects`, and this
// component decides only how projects are listed, searched, renamed and removed.
// Naming always comes from `lib/projects/display`, so every surface agrees.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Folder, FolderOpen, Pencil, Search, Trash2 } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { TrustedRoot } from '@/lib/harness/clients/code-client';
import type { ProjectRuntime } from '@/lib/projects/use-workspace-projects';
import { projectDisplayName, shortenPath } from '@/lib/projects/display';

export interface ProjectSwitcherProps {
  roots: TrustedRoot[];
  currentRootId: string | null;
  defaultRoot: string | null;
  runtime: ProjectRuntime;
  busy?: boolean;
  error?: string | null;
  /** Chat mode explains that a pre-chat choice binds when it starts. */
  pendingNote?: string | null;
  placement?: 'above' | 'below';
  onSelect: (rootId: string | null) => void;
  onRename: (rootId: string, label: string) => void;
  onRemove: (rootId: string) => void;
  onOpenFolder: () => void;
  onClose: () => void;
}

export function ProjectSwitcher({
  roots,
  currentRootId,
  defaultRoot,
  runtime,
  busy = false,
  error,
  pendingNote,
  placement = 'above',
  onSelect,
  onRename,
  onRemove,
  onOpenFolder,
  onClose,
}: ProjectSwitcherProps) {
  const [query, setQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const ordered = [...roots].sort((a, b) => {
      const aUsed = a.lastUsedAt ?? a.createdAt;
      const bUsed = b.lastUsedAt ?? b.createdAt;
      return bUsed.localeCompare(aUsed);
    });
    if (!needle) return ordered;
    return ordered.filter((root) => {
      const name = projectDisplayName(root).toLowerCase();
      return name.includes(needle) || root.path.toLowerCase().includes(needle);
    });
  }, [query, roots]);

  const startRename = (root: TrustedRoot) => {
    setRenamingId(root.id);
    setDraft(projectDisplayName(root));
    setConfirmRemoveId(null);
  };

  const commitRename = () => {
    if (!renamingId || !draft.trim()) {
      setRenamingId(null);
      return;
    }
    onRename(renamingId, draft.trim());
    setRenamingId(null);
  };

  return (
    <div
      role="menu"
      aria-label="Projects"
      className={cn(
        'glass-card-strong absolute z-[150] w-[360px] overflow-hidden rounded-xl border border-border/40 p-1.5 text-[12px] shadow-xl',
        placement === 'above' ? 'bottom-full left-0 mb-2' : 'right-0 top-full mt-1.5',
      )}
    >
      <div className="relative px-0.5 pb-1.5 pt-0.5">
        <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              if (query) setQuery('');
              else onClose();
            }
          }}
          placeholder="Search projects…"
          aria-label="Search projects"
          spellCheck={false}
          className="h-8 w-full rounded-lg border border-border/40 bg-black/20 pl-7 pr-2 text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground/50 focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/30"
        />
      </div>

      {runtime !== 'ready' ? (
        <p className="mx-1 my-1 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2 py-1 text-[10.5px] text-amber-300/90">
          {runtime === 'unavailable'
            ? 'The Eclipse runtime is not running, so projects cannot be listed.'
            : 'Could not read the approved projects just now.'}
        </p>
      ) : null}

      <div className="max-h-[260px] overflow-y-auto py-0.5">
        {filtered.length === 0 ? (
          <p className="px-2 py-2 text-[11px] text-muted-foreground/70">
            {roots.length === 0 ? 'No folders approved yet.' : 'No project matches that search.'}
          </p>
        ) : null}

        {filtered.map((root) => {
          const name = projectDisplayName(root);
          const active = root.id === currentRootId;
          const renaming = renamingId === root.id;
          const confirming = confirmRemoveId === root.id;
          return (
            <div
              key={root.id}
              className={cn(
                'flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors',
                active && 'bg-white/[0.06]',
                !renaming && !confirming && 'hover:bg-white/5',
              )}
            >
              <Folder size={14} className="mt-0.5 shrink-0 text-muted-foreground/70" />
              <div className="min-w-0 flex-1">
                {renaming ? (
                  <input
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') { event.preventDefault(); commitRename(); }
                      if (event.key === 'Escape') { event.preventDefault(); setRenamingId(null); }
                    }}
                    onBlur={() => setRenamingId(null)}
                    aria-label={`Rename ${name}`}
                    autoFocus
                    maxLength={120}
                    className="h-7 w-full rounded-md border border-border/40 bg-black/25 px-1.5 text-[12px] text-foreground outline-none focus:border-primary"
                  />
                ) : confirming ? (
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 text-[11px] text-rose-300/90">Remove “{name}”?</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { onRemove(root.id); setConfirmRemoveId(null); }}
                      className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-rose-300 hover:bg-rose-500/10 disabled:opacity-50"
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveId(null)}
                      className="rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-white/5"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    disabled={busy}
                    onClick={() => onSelect(root.id)}
                    className="block w-full min-w-0 text-left disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-foreground">{name}</span>
                      {active ? <Check size={12} className="shrink-0 text-primary" /> : null}
                    </span>
                    <span
                      className="block truncate font-mono text-[10px] leading-snug text-muted-foreground/60"
                      title={root.path}
                    >
                      {shortenPath(root.path, 46)}
                    </span>
                  </button>
                )}
              </div>

              {!renaming && !confirming ? (
                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    aria-label={`Rename ${name}`}
                    title="Rename project"
                    disabled={busy}
                    onClick={() => startRename(root)}
                    className="rounded p-1 text-muted-foreground/60 transition-colors hover:bg-white/5 hover:text-foreground disabled:opacity-40"
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${name}`}
                    title="Remove from list"
                    disabled={busy}
                    onClick={() => setConfirmRemoveId(root.id)}
                    className="rounded p-1 text-muted-foreground/60 transition-colors hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-40"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {error ? <p className="px-2 py-1 text-[10.5px] text-rose-300/90">{error}</p> : null}
      {pendingNote ? <p className="px-2 py-1 text-[10px] text-primary/80">{pendingNote}</p> : null}

      <div className="mt-0.5 border-t border-border/30 pt-0.5">
        <button
          type="button"
          onClick={onOpenFolder}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-foreground/90 transition-colors hover:bg-white/5"
        >
          <FolderOpen size={14} className="shrink-0 text-primary" />
          Open folder…
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onSelect(null)}
          className={cn(
            'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/5 disabled:opacity-50',
            currentRootId ? 'text-muted-foreground hover:text-foreground' : 'bg-white/[0.06] text-foreground',
          )}
        >
          <Folder size={14} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              Use Eclipse repo (default)
              {!currentRootId ? <Check size={12} className="shrink-0 text-primary" /> : null}
            </span>
            {defaultRoot ? (
              <span
                className="block truncate font-mono text-[10px] leading-snug text-muted-foreground/60"
                title={defaultRoot}
              >
                {shortenPath(defaultRoot, 46)}
              </span>
            ) : null}
          </span>
        </button>
      </div>
    </div>
  );
}

export default ProjectSwitcher;
