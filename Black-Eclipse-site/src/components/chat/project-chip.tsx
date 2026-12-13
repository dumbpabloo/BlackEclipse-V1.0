'use client';

// ── ProjectChip — this conversation's project folder ─────────────────────────
// The opencode-style "which folder am I working in" control, scoped to ONE chat.
// The shared `useWorkspaceProjects` hook owns the server-side binding
// (`/api/chat/session/project`) and the pre-chat pending choice; the shared
// `ProjectSwitcher` renders the list, naming and rename/remove actions. The
// client only ever sends an approved root ID — the runtime resolves it, so the
// browser cannot point a run at an arbitrary directory.

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Folder, FolderOpen } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { FolderPicker } from '@/components/workspace/folder-picker';
import { ProjectSwitcher } from '@/components/workspace/project-switcher';
import { useWorkspaceProjects } from '@/lib/projects/use-workspace-projects';
import { projectDisplayName, shortenPath } from '@/lib/projects/display';

export function ProjectChip({ chatId, compact = false }: { chatId?: string; compact?: boolean }) {
  const projects = useWorkspaceProjects({ chatId, mode: 'chat' });
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const {
    roots, defaultRoot, currentRootId, currentPath, currentRoot, pending,
    runtime, loading, busy, error, select, rename, remove,
  } = projects;

  // A real binding whose root was revoked is surfaced honestly. A pending choice
  // is not "missing" just because the folder list has not arrived yet.
  const missing = Boolean(currentRootId && !currentRoot && !pending && !loading && runtime === 'ready');
  const effectivePath = missing ? null : currentPath ?? currentRoot?.path ?? defaultRoot;
  const label = missing
    ? 'Folder missing'
    : projectDisplayName({ label: currentRoot?.label ?? null, path: effectivePath });

  return (
    <div className="relative min-w-0" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={missing ? 'This chat’s folder is gone — choose another.' : effectivePath ?? 'Choose a project folder'}
        className={cn(
          'inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border/40 bg-card/40 transition-colors hover:bg-accent hover:text-foreground',
          compact ? 'max-w-[260px] px-2 py-0.5 text-[10px]' : 'max-w-[380px] px-2.5 py-1 text-[11px]',
          missing ? 'text-amber-300' : 'text-muted-foreground',
        )}
      >
        {currentRootId ? <FolderOpen size={12} className="shrink-0" /> : <Folder size={12} className="shrink-0" />}
        <span className="min-w-0 shrink-0 font-medium">{label}</span>
        {effectivePath ? (
          <span className="min-w-0 truncate font-mono text-[10px] text-muted-foreground/60">
            {shortenPath(effectivePath, compact ? 28 : 44)}
          </span>
        ) : null}
        <ChevronDown size={11} className={cn('shrink-0 transition-transform', open && 'rotate-180')} />
      </button>

      {open ? (
        <ProjectSwitcher
          roots={roots}
          currentRootId={currentRootId}
          defaultRoot={defaultRoot}
          runtime={runtime}
          busy={busy}
          error={error}
          pendingNote={!chatId && pending ? 'Chosen for your next chat — it binds when the conversation starts.' : null}
          onSelect={(rootId) => { void select(rootId); setOpen(false); }}
          onRename={(rootId, next) => { void rename(rootId, next); }}
          onRemove={(rootId) => { void remove(rootId); }}
          onOpenFolder={() => { setOpen(false); setPicking(true); }}
          onClose={() => setOpen(false)}
        />
      ) : null}

      {picking ? (
        <FolderPicker
          onClose={() => setPicking(false)}
          onApproved={(root) => {
            setPicking(false);
            void select(root.id);
          }}
          approveLabel="Use this folder"
        />
      ) : null}
    </div>
  );
}

export default ProjectChip;
