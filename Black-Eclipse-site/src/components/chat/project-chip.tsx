'use client';

// ── ProjectChip — the project footer strip under the composer ────────────────
// OpenCode-style: grey project name + chevron on the left, the real uncommitted
// change count when there is one (the current branch is in the tooltip, not a
// long string in the strip), and the folder path on the right. The shared
// `useWorkspaceProjects` hook owns the server-side
// binding (`/api/chat/session/project`); `ProjectSwitcher` renders the portaled
// project menu and `FolderPicker` (variant="project") adds existing/new folders.
// The client only ever sends an approved root ID — never a raw path.

import { useMemo, useRef, useState } from 'react';
import { ChevronDown } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { FolderPicker } from '@/components/workspace/folder-picker';
import { ProjectSwitcher } from '@/components/workspace/project-switcher';
import { ProjectFavicon } from '@/components/projects/project-mark';
import { useWorkspaceProjects } from '@/lib/projects/use-workspace-projects';
import { useProjectGit } from '@/lib/projects/use-project-git';
import { projectDisplayName } from '@/lib/projects/display';
import { buildProjectList, type SwitcherRoot } from '@/lib/projects/switcher';

export function ProjectChip({ chatId }: { chatId?: string }) {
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
  const git = useProjectGit(list.activeId);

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

  // The runtime's status probe is bounded at 1000 entries, so at the cap we say
  // "1000+" instead of presenting a capped count as exact. The footer shows the
  // real change count only when there are changes; the current branch stays
  // available in the tooltips (never as a long developer string in the strip).
  const changeCount = git.changes >= 1000 ? '1000+' : String(git.changes);
  const changeTitle = git.changes > 0
    ? `${changeCount} changed or untracked ${git.changes === 1 ? 'file' : 'files'}${git.branch ? ` on branch ${git.branch}` : ''}`
    : '';
  const triggerTitle = missing
    ? 'This chat’s project is gone — choose another.'
    : `${effectivePath ?? label}${git.branch ? ` · on branch ${git.branch}` : ''}`;

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (open) {
      setOpen(false);
      return;
    }
    setAnchor(event.currentTarget);
    setOpen(true);
    git.refresh();
  };

  return (
    <div className="mt-1.5 flex min-w-0 items-center gap-2.5 text-[12.5px]">
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={triggerTitle}
        className={cn(
          'group inline-flex h-8 min-w-0 max-w-[52%] shrink items-center gap-2 rounded-lg pl-0 pr-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
          missing ? 'text-amber-300' : 'text-muted-foreground',
        )}
      >
        <ProjectFavicon project={activeRow ?? currentRoot} />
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

      {git.changes > 0 ? (
        <span
          className="inline-flex min-w-0 shrink items-center gap-1.5 text-[11.5px] text-muted-foreground/70"
          title={changeTitle}
        >
          <span className="text-muted-foreground/40" aria-hidden="true">·</span>
          <span className="shrink-0 tabular-nums">
            {changeCount} {git.changes === 1 ? 'change' : 'changes'}
          </span>
        </span>
      ) : null}

      {effectivePath ? (
        <span
          className="ml-auto hidden min-w-0 flex-1 truncate text-right text-[11.5px] text-muted-foreground/40 min-[960px]:block"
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
