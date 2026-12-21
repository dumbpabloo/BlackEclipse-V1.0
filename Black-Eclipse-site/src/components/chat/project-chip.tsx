'use client';

// ── ProjectChip — the project footer strip under the composer ────────────────
// Folder-icon pill + name + chevron on the left, matching SessionBar's muted
// chrome, and one truncated project path on the right. The shared
// `useWorkspaceProjects` hook owns the server-side
// binding (`/api/chat/session/project`); `ProjectSwitcher` renders the portaled
// project menu and `FolderPicker` (variant="project") adds existing/new folders.
// The client only ever sends an approved root ID — never a raw path.

import { useMemo, useRef, useState } from 'react';
import { ChevronDown, Folder } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { FolderPicker } from '@/components/workspace/folder-picker';
import { ProjectSwitcher } from '@/components/workspace/project-switcher';
import { useWorkspaceProjects } from '@/lib/projects/use-workspace-projects';
import { projectDisplayName } from '@/lib/projects/display';
import { buildProjectList, type SwitcherRoot } from '@/lib/projects/switcher';

export function ProjectChip({ chatId, className }: { chatId?: string; className?: string }) {
  const projects = useWorkspaceProjects({ chatId, mode: 'chat' });
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const {
    roots, defaultRoot, currentRootId, currentPath, currentRoot, pending,
    runtime, loading, busy, error, select, rename, remove,
  } = projects;

  const list = useMemo(
    () => buildProjectList(roots as SwitcherRoot[], defaultRoot, currentRootId),
    [roots, defaultRoot, currentRootId],
  );
  const activeRow = list.projects.find((root) => root.id === list.activeId) ?? null;
  // Selecting the implicit default row (id __default__) clears the binding; any
  // approved root (including one that happens to equal defaultRoot) sends its id.
  // A real binding whose root was revoked is surfaced honestly. A pending choice
  // is not "missing" just because the folder list has not arrived yet.
  const missing = Boolean(currentRootId && !activeRow && !pending && !loading && runtime === 'ready');
  const effectivePath = missing ? null : currentPath ?? activeRow?.path ?? currentRoot?.path ?? defaultRoot;
  const label = missing
    ? 'Project missing'
    : projectDisplayName(
        { label: activeRow?.label ?? currentRoot?.label ?? null, path: effectivePath },
        'No project',
      );

  const triggerTitle = missing
    ? 'This chat’s project is gone — choose another.'
    : `${effectivePath ?? label}`;

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (open) {
      setOpen(false);
      return;
    }
    setAnchor(event.currentTarget);
    setOpen(true);
  };

  return (
    <div className={cn('flex min-w-0 flex-1 items-center gap-2.5 text-xs', className)}>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={triggerTitle}
        className={cn(
          'group flex min-w-0 max-w-[60%] shrink items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-left text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
          missing && 'text-amber-300',
        )}
      >
        <Folder size={13} className="shrink-0" />
        <span className="min-w-0 truncate font-medium text-muted-foreground transition-colors group-hover:text-foreground">
          {label}
        </span>
        <ChevronDown
          size={12}
          className={cn(
            'shrink-0 text-muted-foreground/60 transition-transform group-hover:text-muted-foreground',
            open && 'rotate-180',
          )}
        />
      </button>

      {effectivePath ? (
        <span
          className="ml-auto hidden min-w-0 flex-1 truncate text-right font-mono text-[10px] text-muted-foreground/30 min-[900px]:block"
          title={effectivePath}
        >
          {effectivePath}
        </span>
      ) : null}

      {open ? (
        <ProjectSwitcher
          roots={roots}
          currentRootId={currentRootId}
          defaultRoot={defaultRoot}
          runtime={runtime}
          busy={busy}
          error={error}
          pendingNote={!chatId && pending ? 'Chosen for your next chat — it binds when the conversation starts.' : null}
          anchor={anchor}
          onSelect={(rootId) => {
            void select(rootId);
            setOpen(false);
          }}
          onRename={(rootId, next) => { void rename(rootId, next); }}
          onRemove={(rootId) => { void remove(rootId); }}
          onOpenFolder={() => { setOpen(false); setPicking(true); }}
          onClose={() => setOpen(false)}
        />
      ) : null}

      {picking ? (
        <FolderPicker
          variant="project"
          onClose={() => setPicking(false)}
          onApproved={(root) => {
            setPicking(false);
            void select(root.id);
          }}
          approveLabel="Add project"
        />
      ) : null}
    </div>
  );
}

export default ProjectChip;
