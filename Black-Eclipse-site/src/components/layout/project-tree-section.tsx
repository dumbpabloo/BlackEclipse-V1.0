"use client";

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  SquarePen,
  Trash2,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import { ProjectAvatar } from '@/components/projects/project-mark';
import { projectDisplayName } from '@/lib/projects/display';
import { DEFAULT_PROJECT_ID } from '@/lib/projects/switcher';
import {
  projectSubtreeIds,
  UNASSIGNED_PROJECT_ID,
  type ChatGroupMode,
  type ChatProjectGroupInfo,
  type ChatSortMode,
} from '@/lib/chat/chat-organization';

export interface ProjectDisplayMenuProps {
  groupBy: ChatGroupMode;
  onChangeGroupBy: (mode: ChatGroupMode) => void;
  sort: ChatSortMode;
  onChangeSort: (sort: ChatSortMode) => void;
  pinnedOnly: boolean;
  onTogglePinnedOnly: () => void;
  showEmptyProjects: boolean;
  onToggleShowEmptyProjects: () => void;
  tags: string[];
  tagFilter: string;
  onChangeTagFilter: (tag: string) => void;
  canSelect: boolean;
  onStartSelect: () => void;
  onOpenSearch?: () => void;
  onAddProject: () => void;
  onCreateFolder: () => void;
}

/** Portaled display/filter popover anchored to the Projects header sliders button. */
export function ProjectDisplayButton(props: ProjectDisplayMenuProps) {
  const {
    groupBy,
    onChangeGroupBy,
    sort,
    onChangeSort,
    pinnedOnly,
    onTogglePinnedOnly,
    showEmptyProjects,
    onToggleShowEmptyProjects,
    tags,
    tagFilter,
    onChangeTagFilter,
    canSelect,
    onStartSelect,
    onOpenSearch,
    onAddProject,
    onCreateFolder,
  } = props;
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 8, top: 8 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const hasActiveFilter = pinnedOnly || Boolean(tagFilter) || groupBy !== 'projects' || sort !== 'recent';

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const width = 224;
      const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
      const top = Math.max(8, Math.min(r.bottom + 6, window.innerHeight - 320));
      setPos({ left, top });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const itemCls =
    'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px] text-muted-foreground hover:bg-accent/50 hover:text-foreground transition-colors cursor-pointer';

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Organize & filter sessions"
        aria-label="Organize & filter sessions"
        className={cn(
          'be-side-project-action relative',
          (open || hasActiveFilter) && 'text-foreground bg-white/[0.06]',
        )}
      >
        <SlidersHorizontal size={14} />
        {hasActiveFilter && (
          <span
            aria-hidden
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary"
          />
        )}
      </button>

      {open && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ left: pos.left, top: pos.top }}
            className="fixed z-[110] w-56 rounded-xl glass-card-strong border border-border/40 p-2 shadow-xl flex flex-col gap-2"
          >
            <div className="flex flex-col gap-0.5">
              <span className="px-2 pb-0.5 text-[10px] font-medium text-muted-foreground/80">
                {t('sidebar.groupBy')}
              </span>
              {(
                [
                  { id: 'projects', label: 'Projects' },
                  { id: 'date', label: t('sidebar.groupDate') },
                  { id: 'folders', label: t('sidebar.groupFolders') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeGroupBy(opt.id)}
                  className={cn(itemCls, groupBy === opt.id && 'text-foreground bg-white/[0.05]')}
                >
                  <span>{opt.label}</span>
                  {groupBy === opt.id && <Check size={12} className="text-primary shrink-0" />}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-0.5 border-t border-border/20 pt-1.5">
              <span className="px-2 pb-0.5 text-[10px] font-medium text-muted-foreground/80">
                {t('sidebar.sortBy')}
              </span>
              {(
                [
                  { id: 'recent', label: t('sidebar.sortRecent') },
                  { id: 'created', label: t('sidebar.sortCreated') },
                  { id: 'alpha', label: t('sidebar.sortAlpha') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeSort(opt.id)}
                  className={cn(itemCls, sort === opt.id && 'text-foreground bg-white/[0.05]')}
                >
                  <span>{opt.label}</span>
                  {sort === opt.id && <Check size={12} className="text-primary shrink-0" />}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-0.5 border-t border-border/20 pt-1.5">
              <button
                type="button"
                onClick={onTogglePinnedOnly}
                className={cn(itemCls, pinnedOnly && 'text-foreground bg-white/[0.05]')}
              >
                <span className="flex items-center gap-1.5">
                  <Pin size={11} />
                  {t('sidebar.pinned')}
                </span>
                {pinnedOnly && <Check size={12} className="text-primary shrink-0" />}
              </button>
              {groupBy === 'projects' && (
                <button
                  type="button"
                  onClick={onToggleShowEmptyProjects}
                  className={cn(itemCls, showEmptyProjects && 'text-foreground bg-white/[0.05]')}
                >
                  <span className="flex items-center gap-1.5">
                    <Folder size={11} />
                    Show empty projects
                  </span>
                  {showEmptyProjects && <Check size={12} className="text-primary shrink-0" />}
                </button>
              )}
              {tags.length > 0 && (
                <div className="px-2 pt-1 flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => onChangeTagFilter('')}
                    className={cn(
                      'rounded-md px-1.5 py-0.5 text-[10px] cursor-pointer transition-colors',
                      !tagFilter
                        ? 'bg-primary/20 text-foreground'
                        : 'bg-white/[0.04] text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {t('sidebar.allTags')}
                  </button>
                  {tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => onChangeTagFilter(tagFilter === tag ? '' : tag)}
                      className={cn(
                        'rounded-md px-1.5 py-0.5 text-[10px] cursor-pointer transition-colors',
                        tagFilter === tag
                          ? 'bg-primary/20 text-foreground'
                          : 'bg-white/[0.04] text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-0.5 border-t border-border/20 pt-1.5">
              {onOpenSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSearch();
                  }}
                  className={itemCls}
                >
                  <span className="flex items-center gap-1.5">
                    <Search size={12} />
                    Search sessions
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onAddProject();
                }}
                className={itemCls}
              >
                <span className="flex items-center gap-1.5">
                  <Plus size={12} />
                  Add project folder
                </span>
              </button>
              {groupBy === 'folders' && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onCreateFolder();
                  }}
                  className={itemCls}
                >
                  <span className="flex items-center gap-1.5">
                    <FolderPlus size={12} />
                    {t('sidebar.newFolder')}
                  </span>
                </button>
              )}
              {canSelect && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onStartSelect();
                  }}
                  className={itemCls}
                >
                  <span className="flex items-center gap-1.5">
                    <ListChecks size={12} />
                    {t('sidebar.select')}
                  </span>
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export interface ProjectGroupHeaderProps {
  project: ChatProjectGroupInfo;
  allProjects?: readonly ChatProjectGroupInfo[];
  count: number;
  collapsed: boolean;
  /** Whether there is anything beneath this row to expand/collapse. */
  hasChildren?: boolean;
  /** Highlight the currently active project without changing the tree. */
  selected?: boolean;
  onSelect?: () => void;
  /** Begin dragging this project row to another project (nest) or to top level. */
  onDragStart?: (e: React.PointerEvent) => void;
  dragging?: boolean;
  onToggleCollapse: () => void;
  onNewSessionInProject: () => void;
  onAddSubProject?: () => void;
  onMoveProjectToParent?: (parentId: string | null) => void;
  onRenameProject?: (nextLabel: string) => void;
  onRemoveProject?: () => void;
}

/** One project row in the Projects tree: square tinted badge + name + hover actions. */
export function ProjectGroupHeader({
  project,
  allProjects = [],
  count,
  collapsed,
  hasChildren = false,
  selected = false,
  onSelect,
  onDragStart,
  dragging = false,
  onToggleCollapse,
  onNewSessionInProject,
  onAddSubProject,
  onMoveProjectToParent,
  onRenameProject,
  onRemoveProject,
}: ProjectGroupHeaderProps) {
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 8, top: 8 });
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const isSynthetic =
    project.id === DEFAULT_PROJECT_ID ||
    project.id === UNASSIGNED_PROJECT_ID ||
    project.isDefault === true;

  const displayName =
    project.id === UNASSIGNED_PROJECT_ID
      ? project.label || 'General'
      : projectDisplayName(
          { label: project.label ?? null, path: project.path || null },
          'Default Project',
        );

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (moreRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const openMore = (e: React.MouseEvent) => {
    e.stopPropagation();
    const r = moreRef.current?.getBoundingClientRect();
    if (r) {
      setMenuPos({
        left: Math.max(8, Math.min(r.right - 188, window.innerWidth - 196)),
        top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 240)),
      });
    }
    setMenuOpen((prev) => !prev);
  };

  const bannedParentIds = new Set(projectSubtreeIds(allProjects, project.id));
  const moveTargets = !isSynthetic && onMoveProjectToParent
    ? allProjects.filter((p) => !bannedParentIds.has(p.id) && p.id !== UNASSIGNED_PROJECT_ID)
    : [];
  const hasMoreMenu = Boolean(onAddSubProject || (!isSynthetic && (onRenameProject || onRemoveProject || onMoveProjectToParent)));

  const commitRename = (value: string) => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== displayName && onRenameProject) {
      onRenameProject(trimmed);
    }
    setRenaming(false);
  };

  return (
    <div
      className="be-side-proj-head group"
      data-selected={selected ? 'true' : undefined}
      data-dragging={dragging ? 'true' : undefined}
      onPointerDown={onDragStart}
    >
      <button
        type="button"
        onClick={() => {
          if (onSelect) onSelect();
          else onToggleCollapse();
        }}
        aria-current={selected ? 'true' : undefined}
        title={project.path ? `${displayName} — ${project.path}` : displayName}
        className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
      >
        <ProjectAvatar
          project={{
            id: project.id,
            path: project.path,
            label: displayName,
            faviconUrl: project.faviconUrl,
          }}
          size="sm"
          tinted={!isSynthetic}
        />
        {renaming ? (
          <input
            autoFocus
            defaultValue={displayName}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onBlur={(e) => commitRename(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename((e.target as HTMLInputElement).value);
              if (e.key === 'Escape') setRenaming(false);
            }}
            className="w-full min-w-0 rounded-md border border-border/50 bg-background/60 px-1.5 py-0.5 text-[12px] text-foreground outline-none"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground/85 group-hover:text-foreground transition-colors">
            {displayName}
          </span>
        )}
        {collapsed && count > 0 && (
          <span className="be-side-gcount shrink-0">{count}</span>
        )}
      </button>

      {!renaming && (
        <div className="be-side-proj-actions" data-no-drag>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onNewSessionInProject();
            }}
            title={`New session in ${displayName}`}
            aria-label={`New session in ${displayName}`}
            className="be-side-proj-btn"
          >
            <SquarePen size={13} />
          </button>
          {hasMoreMenu && (
            <button
              ref={moreRef}
              type="button"
              onClick={openMore}
              title="Project options"
              aria-label="Project options"
              className={cn('be-side-proj-btn', menuOpen && 'opacity-100 text-foreground')}
            >
              <MoreHorizontal size={13} />
            </button>
          )}
        </div>
      )}

      {hasChildren && (
        <button
          type="button"
          data-no-drag
          onClick={(e) => {
            e.stopPropagation();
            onToggleCollapse();
          }}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${displayName}`}
          title={collapsed ? 'Expand' : 'Collapse'}
          className="be-side-proj-chevron"
        >
          <ChevronDown
            size={11}
            className={cn('transition-transform', collapsed && '-rotate-90')}
          />
        </button>
      )}

      {menuOpen && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ left: menuPos.left, top: menuPos.top }}
            className="fixed z-[110] w-48 rounded-xl glass-card-strong border border-border/40 p-1.5 shadow-xl flex flex-col gap-0.5"
          >
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onNewSessionInProject();
              }}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] text-foreground hover:bg-accent/40 cursor-pointer"
            >
              <SquarePen size={12} />
              New session
            </button>
            {onAddSubProject && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onAddSubProject();
                }}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] text-foreground hover:bg-accent/40 cursor-pointer"
              >
                <FolderPlus size={12} />
                Add sub-project
              </button>
            )}
            {!isSynthetic && onMoveProjectToParent && (project.parentId || moveTargets.length > 0) && (
              <div className="mt-1 flex flex-col gap-1 border-t border-border/20 pt-1.5 px-1.5 pb-1">
                <span className="text-[10px] font-medium text-muted-foreground">Nest under</span>
                <div className="flex flex-wrap gap-1">
                  {project.parentId && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onMoveProjectToParent(null);
                      }}
                      className="rounded-md bg-accent/40 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent cursor-pointer"
                    >
                      Top level
                    </button>
                  )}
                  {moveTargets.map((target) => {
                    const targetLabel = projectDisplayName(
                      { label: target.label ?? null, path: target.path || null },
                      'Default Project',
                    );
                    const isCurrent = (project.parentId ?? null) === target.id;
                    return (
                      <button
                        key={target.id}
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onMoveProjectToParent(target.id);
                        }}
                        className={cn(
                          'max-w-[110px] truncate rounded-md bg-accent/40 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent cursor-pointer',
                          isCurrent && 'ring-1 ring-primary/50',
                        )}
                      >
                        {targetLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {onRenameProject && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setRenaming(true);
                }}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] text-foreground hover:bg-accent/40 cursor-pointer"
              >
                <Pencil size={12} />
                Rename project
              </button>
            )}
            {onRemoveProject && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onRemoveProject();
                }}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] text-rose-400 hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 size={12} />
                Remove project
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
