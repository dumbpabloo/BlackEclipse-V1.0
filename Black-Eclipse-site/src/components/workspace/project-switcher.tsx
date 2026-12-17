'use client';

// ── ProjectSwitcher — the one OpenCode-style project menu ────────────────────
// Portaled to <body> and positioned from the trigger that opened it, so it opens
// upward over the composer (or downward from a top bar) without being clipped by
// a chat pane. Lists recent-first projects, collapses the rest under "Other
// projects N", keeps search, rename and remove, and opens the Add-project picker.
// Naming always comes from `lib/projects/display`, so every surface agrees.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, List, MoreHorizontal, Pencil, Plus, Search, Trash2, X } from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { TrustedRoot } from '@/lib/harness/clients/code-client';
import type { ProjectRuntime } from '@/lib/projects/use-workspace-projects';
import { projectDisplayName } from '@/lib/projects/display';
import {
  DEFAULT_PROJECT_ID,
  buildProjectList,
  filterProjects,
  type SwitcherRoot,
} from '@/lib/projects/switcher';
import { ProjectAvatar } from '@/components/projects/project-mark';

export interface ProjectSwitcherProps {
  roots: TrustedRoot[];
  currentRootId: string | null;
  defaultRoot: string | null;
  runtime: ProjectRuntime;
  busy?: boolean;
  error?: string | null;
  /** Chat mode explains that a pre-chat choice binds when it starts. */
  pendingNote?: string | null;
  /** The trigger element; the popover opens above it (or below if no room). */
  anchor: HTMLElement | null;
  onSelect: (rootId: string | null) => void;
  onRename: (rootId: string, label: string) => void;
  onRemove: (rootId: string) => void;
  onOpenFolder: () => void;
  onClose: () => void;
}

interface Position {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
}

const POPOVER_WIDTH = 472;
const VIEWPORT_MARGIN = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Fixed placement anchored to the trigger; opens upward unless below is roomier. */
function placePopover(anchor: HTMLElement | null): Position {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(POPOVER_WIDTH, vw - VIEWPORT_MARGIN * 2);
  if (!anchor) {
    return { left: VIEWPORT_MARGIN, bottom: 16, width, maxHeight: Math.max(200, vh - 32) };
  }
  const rect = anchor.getBoundingClientRect();
  const left = clamp(rect.left, VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN);
  const gap = 10;
  const above = rect.top - gap - VIEWPORT_MARGIN;
  const below = vh - rect.bottom - gap - VIEWPORT_MARGIN;
  const openBelow = below > above && below >= 220;
  if (openBelow) {
    return {
      left,
      top: Math.round(rect.bottom + gap),
      width,
      maxHeight: Math.max(180, Math.floor(below)),
    };
  }
  return {
    left,
    bottom: Math.round(vh - rect.top + gap),
    width,
    maxHeight: Math.max(180, Math.floor(above)),
  };
}

export function ProjectSwitcher({
  roots,
  currentRootId,
  defaultRoot,
  runtime,
  busy = false,
  error,
  pendingNote,
  anchor,
  onSelect,
  onRename,
  onRemove,
  onOpenFolder,
  onClose,
}: ProjectSwitcherProps) {
  const [query, setQuery] = useState('');
  const [othersOpen, setOthersOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ root: TrustedRoot; left: number; top: number } | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [position, setPosition] = useState<Position>(() => placePopover(anchor));
  const searchRef = useRef<HTMLInputElement>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const list = useMemo(
    () => buildProjectList(roots as SwitcherRoot[], defaultRoot, currentRootId),
    [roots, defaultRoot, currentRootId],
  );
  const searching = query.trim().length > 0;
  const filtered = useMemo(() => filterProjects(list.projects, query), [list.projects, query]);
  const visible = searching ? filtered : othersOpen ? [...list.top, ...list.others] : list.top;

  // Re-place on open, and follow resizes or scrolls while open.
  useLayoutEffect(() => {
    const update = () => setPosition(placePopover(anchor));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [anchor]);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!renamingId) return;
    renameRef.current?.focus();
    renameRef.current?.select();
  }, [renamingId]);

  // Reset the keyboard cursor whenever the visible set changes.
  useEffect(() => {
    setHighlight(0);
  }, [query, othersOpen]);

  const select = useCallback((root: TrustedRoot) => {
    if (busy) return;
    onSelect(root.id === DEFAULT_PROJECT_ID ? null : root.id);
  }, [busy, onSelect]);

  const closeMenu = useCallback(() => setMenu(null), []);

  // Dismissal: outside mousedown + Escape + Ctrl/Cmd+O. Owned here so a portaled
  // row menu counts as "inside" and survives its own click.
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      if (anchor?.contains(target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        onOpenFolder();
        return;
      }
      if (event.key !== 'Escape') return;
      if (menu) {
        event.preventDefault();
        setMenu(null);
      } else if (renamingId) {
        event.preventDefault();
        setRenamingId(null);
      } else if (confirmRemoveId) {
        event.preventDefault();
        setConfirmRemoveId(null);
      } else if (query) {
        event.preventDefault();
        setQuery('');
      } else {
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, confirmRemoveId, menu, onClose, onOpenFolder, query, renamingId]);

  const startRename = (root: TrustedRoot) => {
    setMenu(null);
    setConfirmRemoveId(null);
    setDraft(projectDisplayName(root));
    setRenamingId(root.id);
  };

  const commitRename = () => {
    const next = draft.trim();
    if (!renamingId || !next) {
      setRenamingId(null);
      return;
    }
    onRename(renamingId, next);
    setRenamingId(null);
  };

  const openMenu = (event: React.MouseEvent<HTMLButtonElement>, root: TrustedRoot) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const menuWidth = 154;
    setMenu({
      root,
      left: clamp(rect.right - menuWidth, VIEWPORT_MARGIN, window.innerWidth - menuWidth - VIEWPORT_MARGIN),
      top: clamp(rect.bottom + 4, VIEWPORT_MARGIN, window.innerHeight - 92),
    });
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlight((i) => Math.min(visible.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      const target = visible[highlight] ?? visible[0];
      if (target) {
        event.preventDefault();
        select(target);
      }
    }
  };

  const renderRow = (root: TrustedRoot, index: number) => {
    const active = root.id === list.activeId;
    const synthetic = root.id === DEFAULT_PROJECT_ID;
    const name = projectDisplayName(root);

    if (renamingId === root.id) {
      return (
        <div key={root.id} className="mx-1.5 flex min-h-[42px] items-center gap-2 rounded-[10px] bg-accent/60 px-2.5 py-1.5">
          <ProjectAvatar project={root} />
          <input
            ref={renameRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitRename();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setRenamingId(null);
              }
            }}
            aria-label={`Rename ${name}`}
            maxLength={120}
            spellCheck={false}
            className="h-7 min-w-0 flex-1 rounded-md border border-primary/50 bg-black/25 px-2 text-[12.5px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          />
          <button type="button" onClick={commitRename} className="rounded-md bg-white/[0.07] px-2 py-1 text-[11px] text-foreground hover:bg-white/10">
            Save
          </button>
          <button type="button" onClick={() => setRenamingId(null)} aria-label="Cancel rename" className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-white/10 hover:text-foreground">
            <X size={12} />
          </button>
        </div>
      );
    }

    if (confirmRemoveId === root.id) {
      return (
        <div key={root.id} className="mx-1.5 flex min-h-[42px] items-center gap-2 rounded-[10px] bg-accent/60 px-2.5 py-1.5">
          <ProjectAvatar project={root} />
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-rose-300/90">Remove “{name}” from the list?</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onRemove(root.id);
              setConfirmRemoveId(null);
            }}
            className="rounded-md bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
          >
            Remove
          </button>
          <button type="button" onClick={() => setConfirmRemoveId(null)} className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-white/10 hover:text-foreground">
            Cancel
          </button>
        </div>
      );
    }

    return (
      <div
        key={root.id}
        className={cn(
          'group mx-1.5 flex min-h-[42px] items-center gap-2.5 rounded-[10px] py-1 pl-2.5 pr-1.5 transition-colors',
          active && 'bg-accent/60',
          highlight === index && visible[highlight]?.id === root.id && !active && 'bg-accent/40',
          !busy && 'hover:bg-accent/50',
        )}
      >
        <ProjectAvatar project={root} />
        <button
          type="button"
          role="menuitemradio"
          aria-checked={active}
          disabled={busy}
          onClick={() => select(root)}
          className="flex h-8 min-w-0 flex-1 items-center gap-2.5 text-left disabled:opacity-50"
        >
          <span className="max-w-[46%] shrink-0 truncate text-[13px] font-medium text-foreground">{name}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground/60" title={root.path}>
            {root.path}
          </span>
        </button>
        {!synthetic && !busy ? (
          <button
            type="button"
            aria-label={`Actions for ${name}`}
            title="Project actions"
            aria-haspopup="menu"
            aria-expanded={menu?.root.id === root.id}
            onClick={(event) => openMenu(event, root)}
            className={cn(
              'grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted-foreground/70 transition-opacity hover:bg-white/10 hover:text-foreground focus-visible:opacity-100',
              menu?.root.id === root.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
            )}
          >
            <MoreHorizontal size={14} />
          </button>
        ) : null}
        {active ? (
          <span className="grid w-4 shrink-0 place-items-center text-muted-foreground/40">
            <ChevronRight size={13} />
          </span>
        ) : null}
      </div>
    );
  };

  const menuLayer = menu ? createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Actions for ${projectDisplayName(menu.root)}`}
      className="glass-tooltip fixed z-[175] w-[154px] p-1 text-[12px] shadow-2xl"
      style={{ left: menu.left, top: menu.top }}
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => startRename(menu.root)}
        className="flex h-[30px] w-full items-center gap-2 rounded-lg px-2 text-left text-muted-foreground transition-colors hover:bg-white/[0.07] hover:text-foreground"
      >
        <Pencil size={12} /> Rename…
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          setConfirmRemoveId(menu.root.id);
          closeMenu();
        }}
        className="flex h-[30px] w-full items-center gap-2 rounded-lg px-2 text-left text-rose-300/90 transition-colors hover:bg-rose-500/10"
      >
        <Trash2 size={12} /> Remove from list
      </button>
    </div>,
    document.body,
  ) : null;

  const popover = (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Projects"
      className="glass-card fixed z-[160] flex flex-col overflow-hidden rounded-2xl border border-border/40 p-1.5 text-[12.5px] shadow-2xl"
      style={{ left: position.left, top: position.top, bottom: position.bottom, width: position.width, maxHeight: position.maxHeight }}
    >
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-border/30 px-3">
        <Search size={14} className="shrink-0 text-muted-foreground/60" />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search projects"
          aria-label="Search projects"
          spellCheck={false}
          autoComplete="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/50"
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              searchRef.current?.focus();
            }}
            aria-label="Clear search"
            className="grid h-5 w-5 shrink-0 place-items-center rounded text-muted-foreground/60 hover:bg-white/10 hover:text-foreground"
          >
            <X size={11} />
          </button>
        ) : null}
      </div>

      {runtime !== 'ready' ? (
        <p className="mx-1 mt-1.5 shrink-0 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2 py-1 text-[10.5px] text-amber-300/90">
          {runtime === 'unavailable'
            ? 'The Eclipse runtime is not running, so projects cannot be listed.'
            : 'Could not read the approved projects just now.'}
        </p>
      ) : null}

      <div className="min-h-0 overflow-y-auto py-1.5">
        {visible.length === 0 ? (
          <p className="px-3 py-5 text-center text-[11.5px] leading-relaxed text-muted-foreground/70">
            {searching
              ? <>No project matches “{query.trim()}”.<br />Try a folder name or path, or add a new project below.</>
              : <>No projects yet.<br />Add a folder to get started.</>}
          </p>
        ) : (
          visible.map((root, index) => renderRow(root, index))
        )}
        {!searching && list.others.length > 0 ? (
          <button
            type="button"
            aria-expanded={othersOpen}
            onClick={() => setOthersOpen((value) => !value)}
            className="mt-0.5 flex h-9 w-[calc(100%-12px)] items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[12.5px] text-foreground/70 transition-colors hover:bg-accent/40 hover:text-foreground"
          >
            <List size={14} className="shrink-0 text-muted-foreground/60" />
            <span>Other projects</span>
            <span className="text-muted-foreground/50 tabular-nums">{list.others.length}</span>
            <ChevronRight size={13} className={cn('ml-auto shrink-0 text-muted-foreground/40 transition-transform', othersOpen && 'rotate-90')} />
          </button>
        ) : null}
      </div>

      {error ? <p className="shrink-0 px-2.5 py-1 text-[10.5px] text-rose-300/90">{error}</p> : null}
      {pendingNote ? <p className="shrink-0 px-2.5 py-1 text-[10.5px] text-primary/80">{pendingNote}</p> : null}

      <div className="shrink-0 border-t border-border/30 px-0.5 pb-0.5 pt-1.5">
        <button
          type="button"
          onClick={onOpenFolder}
          className="flex h-[37px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[13px] text-foreground/90 transition-colors hover:bg-accent/50"
        >
          <span className="grid h-[19px] w-[19px] shrink-0 place-items-center text-muted-foreground/70">
            <Plus size={15} />
          </span>
          <span>Add project</span>
          <kbd className="ml-auto rounded-[5px] border border-border/40 bg-white/[0.035] px-1.5 py-0.5 font-mono text-[10px] tracking-[0.04em] text-muted-foreground/60">
            Ctrl O
          </kbd>
        </button>
      </div>
    </div>
  );

  return createPortal(
    <>
      {popover}
      {menuLayer}
    </>,
    document.body,
  );
}

export default ProjectSwitcher;
