'use client';

// ── ProjectBar — which project Builds works in ───────────────────────────────
// The Builds surface used to inherit "whatever folder is selected" invisibly.
// This makes the target explicit and reuses the SAME project list, switcher,
// naming and rename/remove actions as the chat pill, through
// `useWorkspaceProjects` (mode 'global': the one selected root new builds use).

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Folder, FolderOpen } from '@/lib/icons';
import { useT } from '@/lib/i18n/use-t';
import { FolderPicker } from '@/components/workspace/folder-picker';
import { ProjectSwitcher } from '@/components/workspace/project-switcher';
import { useWorkspaceProjects } from '@/lib/projects/use-workspace-projects';
import { projectDisplayName } from '@/lib/projects/display';

/** The short name of a project folder (or the neutral default). */
export function folderLabel(path: string | null | undefined, label: string | null | undefined, fallback: string): string {
  return projectDisplayName({ path, label }, fallback);
}

export interface ProjectBarProps {
  /** The approved root new builds will use; null means the built-in default. */
  onChange?: (rootId: string | null) => void;
}

export function ProjectBar({ onChange }: ProjectBarProps) {
  const t = useT();
  const projects = useWorkspaceProjects({ mode: 'global' });
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const {
    roots, defaultRoot, currentRootId, currentRoot, runtime, busy, error,
    select, rename, remove,
  } = projects;

  useEffect(() => { onChange?.(currentRootId); }, [currentRootId, onChange]);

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

  const label = folderLabel(currentRoot?.path, currentRoot?.label, t('code.project.defaultName'));

  return (
    <div className="glass-card-subtle relative flex items-center justify-between gap-2 rounded-xl border border-border/40 px-2.5 py-1.5" ref={wrapRef}>
      <div className="min-w-0">
        <p className="text-[10px] tracking-wide text-muted-foreground/60">{t('code.project.label')}</p>
        <p className="flex items-center gap-1.5 truncate text-[12px] text-foreground" title={currentRoot?.path ?? ''}>
          {currentRoot ? <FolderOpen size={12} className="shrink-0" /> : <Folder size={12} className="shrink-0" />}
          <span className="truncate">{label}</span>
        </p>
      </div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        className="glass-button inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] text-foreground disabled:opacity-50"
      >
        {t('code.project.switch')}
        <ChevronDown size={11} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
      </button>

      {open ? (
        <ProjectSwitcher
          roots={roots}
          currentRootId={currentRootId}
          defaultRoot={defaultRoot}
          runtime={runtime}
          busy={busy}
          error={error}
          placement="below"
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
          onApproved={(root) => { setPicking(false); void select(root.id); }}
          approveLabel={t('code.project.useFolder')}
        />
      ) : null}
    </div>
  );
}

export default ProjectBar;
