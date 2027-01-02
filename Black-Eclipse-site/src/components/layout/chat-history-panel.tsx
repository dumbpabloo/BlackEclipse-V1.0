"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog } from '@/lib/ui/confirm-dialog';
import { isRowDragMove, rowDragOutcome } from '@/lib/ui/row-drag';
import { dragSession } from '@/lib/desktop/drag-session';
import {
  Check,
  ChevronDown,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2,
  X,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n';
import {
  buildChatHistoryView,
  collectTags,
  groupConversationsByDate,
  scoreConversation,
  UNASSIGNED_PROJECT_ID,
  type ChatDateBucket,
  type ChatFolder,
  type ChatGroupMode,
  type ChatHistoryGroup,
  type ChatOrganizationApi,
  type ChatProjectGroupInfo,
  type ChatSortMode,
  type Conversation,
} from '@/lib/chat/chat-organization';
import { ChatHistoryMenu, type MenuAnchor } from '@/components/layout/chat-history-menu';
import { ProjectDisplayButton, ProjectGroupHeader } from '@/components/layout/project-tree-section';
import { FolderPicker } from '@/components/workspace/folder-picker';
import { useWorkspaceProjectsStore } from '@/lib/projects/store';
import { buildProjectList, DEFAULT_PROJECT_ID, type SwitcherRoot } from '@/lib/projects/switcher';
import { projectDisplayName } from '@/lib/projects/display';

export interface ChatHistoryPanelProps {
  conversations: Conversation[];
  organization: ChatOrganizationApi;
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  /** Start a new session pre-bound to a specific workspace project (null = Default Project). */
  onNewChatInProject?: (rootId: string | null) => void;
  /** Re-bind an existing conversation to a workspace project (null = Default Project). */
  onAssignConversationProject?: (chatId: string, rootId: string | null) => void;
  /** Copy a chat into a new conversation (its own transcript + session). */
  onForkConversation: (id: string) => void;
  /** Legacy permanent delete (also fixes the active selection in the shell). */
  onDeleteConversation: (id: string) => void;
  /** Conversations with a live run (parallel sessions show a spinner). */
  runningConversationIds?: string[];
  /** Waiting prompt count per conversation. */
  queuedCounts?: Record<string, number>;
  /** Controlled inline search bar visibility (toggled from the top "Search sessions" action). */
  searchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
}

type RenameTarget = { kind: 'chat' | 'folder'; id: string } | null;

/** Persisted grouping preference (Projects / Date / Folders). */
const GROUP_MODE_STORAGE_KEY = 'chat_group_by_v2';
/** Persisted preference for showing projects with zero sessions. */
const SHOW_EMPTY_PROJECTS_KEY = 'chat_show_empty_projects_v1';
/** Long history sections collapse to this many rows until expanded. */
const GROUP_PAGE_SIZE = 8;

function formatRowTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function ChatHistoryPanel({
  conversations,
  organization,
  activeConversationId,
  onSelectConversation,
  onNewChat,
  onNewChatInProject,
  onAssignConversationProject,
  onForkConversation,
  onDeleteConversation,
  runningConversationIds = [],
  queuedCounts = {},
  searchOpen = false,
  onSearchOpenChange,
}: ChatHistoryPanelProps) {
  const t = useT();
  const {
    folders, createFolder: onCreateFolder, renameFolder: onRenameFolder, deleteFolder: onDeleteFolder,
    toggleFolder: onToggleFolder, setFolderColor: onSetFolderColor, moveFolder: onMoveFolder,
    moveConversation: onMoveConversation, setConversationColor: onSetConversationColor, togglePin: onTogglePin,
    renameConversation: onRenameConversation, addTag: onAddTag, removeTag: onRemoveTag, bulkPin,
  } = organization;

  const projectRoots = useWorkspaceProjectsStore((s) => s.roots);
  const defaultRoot = useWorkspaceProjectsStore((s) => s.defaultRoot);
  const fallbackRoot = useWorkspaceProjectsStore((s) => s.fallbackRoot);
  const selectedRootId = useWorkspaceProjectsStore((s) => s.selectedRootId);
  const selectProject = useWorkspaceProjectsStore((s) => s.selectGlobalProject);
  const projectsLoaded = useWorkspaceProjectsStore((s) => s.loaded);
  const collapsedProjectIds = useWorkspaceProjectsStore((s) => s.collapsedIds);
  const projectParentById = useWorkspaceProjectsStore((s) => s.parentById);
  const toggleProjectCollapsed = useWorkspaceProjectsStore((s) => s.toggleCollapsed);
  const setProjectCollapsed = useWorkspaceProjectsStore((s) => s.setCollapsed);
  const setProjectParent = useWorkspaceProjectsStore((s) => s.setProjectParent);
  const refreshProjects = useWorkspaceProjectsStore((s) => s.refresh);
  const hydrateCollapsedProjects = useWorkspaceProjectsStore((s) => s.hydrateCollapsed);
  const renameProject = useWorkspaceProjectsStore((s) => s.renameProject);
  const removeProject = useWorkspaceProjectsStore((s) => s.removeProject);

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ChatSortMode>('recent');
  const [groupBy, setGroupBy] = useState<ChatGroupMode>('projects');
  const [showEmptyProjects, setShowEmptyProjects] = useState(true);
  const [tagFilter, setTagFilter] = useState<string>('');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [pickingProject, setPickingProject] = useState(false);
  const [pickingParentId, setPickingParentId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const [renaming, setRenaming] = useState<RenameTarget>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  // Multi-select: when on, clicking rows toggles them instead of opening them.
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number; label: string } | null>(null);
  const dragRef = useRef<{ id: string; kind: 'chat' | 'folder' | 'project'; startX: number; startY: number; active: boolean; label: string; paneStarted?: boolean } | null>(null);
  const didDragRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Hydrate workspace projects & collapsed states once mounted.
  useEffect(() => {
    hydrateCollapsedProjects();
    if (!projectsLoaded) void refreshProjects();
  }, [hydrateCollapsedProjects, projectsLoaded, refreshProjects]);

  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [searchOpen]);

  // Restore persisted grouping preferences once mounted (SSR-safe).
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(GROUP_MODE_STORAGE_KEY);
      if (stored === 'projects' || stored === 'date' || stored === 'folders') setGroupBy(stored);
      const emptyPref = window.localStorage.getItem(SHOW_EMPTY_PROJECTS_KEY);
      if (emptyPref === '0') setShowEmptyProjects(false);
    } catch {
      /* private mode: keep the default */
    }
  }, []);

  const changeGroupBy = useCallback((next: ChatGroupMode) => {
    setGroupBy(next);
    try { window.localStorage.setItem(GROUP_MODE_STORAGE_KEY, next); } catch { /* ignore */ }
  }, []);

  const toggleShowEmptyProjects = useCallback(() => {
    setShowEmptyProjects((prev) => {
      const next = !prev;
      try { window.localStorage.setItem(SHOW_EMPTY_PROJECTS_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const projectList = useMemo(
    () =>
      buildProjectList(
        projectRoots as SwitcherRoot[],
        fallbackRoot ?? defaultRoot,
        selectedRootId,
      ),
    [projectRoots, fallbackRoot, defaultRoot, selectedRootId],
  );
  const projectGroupInfos = useMemo<ChatProjectGroupInfo[]>(
    () =>
      projectList.projects.map((p) => ({
        id: p.id,
        path: p.path,
        label: p.id === DEFAULT_PROJECT_ID ? 'Default Project' : p.label,
        faviconUrl: p.faviconUrl ?? null,
        createdAt: p.createdAt,
        lastUsedAt: p.lastUsedAt,
        parentId: p.id === DEFAULT_PROJECT_ID ? null : (projectParentById[p.id] ?? null),
        isDefault: p.id === DEFAULT_PROJECT_ID,
      })),
    [projectList.projects, projectParentById],
  );

  const view = useMemo(
    () =>
      buildChatHistoryView(conversations, folders, {
        query,
        sort,
        scope: 'active',
        tag: tagFilter || null,
        groupBy,
        projects: projectGroupInfos,
        defaultProjectId: projectList.defaultId,
        includeEmptyProjects: showEmptyProjects,
      }),
    [conversations, folders, query, sort, tagFilter, groupBy, projectGroupInfos, projectList.defaultId, showEmptyProjects],
  );
  const bucketLabel = useMemo(
    (): Record<ChatDateBucket, string> => ({
      today: t('sidebar.dateToday'),
      yesterday: t('sidebar.dateYesterday'),
      week: t('sidebar.dateWeek'),
      month: t('sidebar.dateMonth'),
      older: t('sidebar.dateOlder'),
    }),
    [t],
  );
  const tags = useMemo(() => collectTags(conversations), [conversations]);
  const snippets = useMemo(() => {
    if (!query.trim()) return null;
    const map = new Map<string, string | null>();
    for (const c of conversations) map.set(c.id, scoreConversation(c, query)?.snippet ?? null);
    return map;
  }, [conversations, query]);

  // Every row currently on screen, in render order — the selection surface.
  const visibleIds = useMemo(() => {
    const collect = (groups: ChatHistoryGroup[]): string[] => {
      const out: string[] = [];
      for (const g of groups) {
        if (g.children?.length) out.push(...collect(g.children));
        for (const c of g.conversations) out.push(c.id);
      }
      return out;
    };
    return [...view.pinned.map((c) => c.id), ...collect(view.groups)];
  }, [view]);

  const exitSelection = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
    setAnchorId(null);
  }, []);

  // Drop ids that were deleted elsewhere so the count never lies.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(conversations.map((c) => c.id));
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [conversations]);

  // Escape leaves selection mode (without touching any chat).
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exitSelection();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, exitSelection]);

  const toggleSelect = (id: string, e: React.MouseEvent) => {
    if (e.shiftKey && anchorId && anchorId !== id) {
      const from = visibleIds.indexOf(anchorId);
      const to = visibleIds.indexOf(id);
      if (from !== -1 && to !== -1) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) next.add(visibleIds[i]);
          return next;
        });
        return;
      }
    }
    setAnchorId(id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    setSelectedIds(new Set(visibleIds));
    setAnchorId(visibleIds[visibleIds.length - 1] ?? null);
  };

  const selectNone = () => {
    setSelectedIds(new Set());
    setAnchorId(null);
  };

  const pinSelected = () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const allPinned = ids.every((id) => conversations.find((c) => c.id === id)?.pinned);
    bulkPin(ids, !allPinned);
  };

  const deleteSelected = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const confirmed = await confirmDialog({
      title: ids.length === 1
        ? t('sidebar.confirmDeleteForever')
        : t('sidebar.confirmDeleteMany', { count: ids.length }),
      tone: 'danger',
    });
    if (!confirmed) return;
    for (const id of ids) onDeleteConversation(id);
    exitSelection();
  };

  // ── Drag & drop (pointer-based, so it works with mouse and touch) ───────────
  const performDrop = (kind: 'chat' | 'folder' | 'project', id: string, key: string) => {
    if (kind === 'project') {
      if (key === 'project-root') {
        setProjectParent(id, null);
        return;
      }
      if (key.startsWith('project:')) {
        const targetId = key.slice(8);
        if (targetId === UNASSIGNED_PROJECT_ID || targetId === id) return;
        setProjectParent(id, targetId);
        // Expand the new parent chain so the moved folder stays visible.
        let parent: string | null = targetId;
        const seen = new Set<string>();
        while (parent && parent !== DEFAULT_PROJECT_ID && !seen.has(parent)) {
          seen.add(parent);
          setProjectCollapsed(parent, false);
          parent = projectParentById[parent] ?? null;
        }
      }
      return;
    }
    if (kind === 'chat') {
      if (key === 'pinned') bulkPin([id], true);
      else if (key === 'unfiled') onMoveConversation(id, null);
      else if (key.startsWith('folder:')) onMoveConversation(id, key.slice(7));
      else if (key.startsWith('project:') && onAssignConversationProject) {
        const pid = key.slice(8);
        const target = pid === DEFAULT_PROJECT_ID || pid === UNASSIGNED_PROJECT_ID ? null : pid;
        onAssignConversationProject(id, target);
      }
    } else {
      if (key === 'root') onMoveFolder(id, null, null);
      else if (key.startsWith('folder:')) onMoveFolder(id, key.slice(7), null);
    }
  };

  const toggleGroupExpanded = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const beginDrag = (e: React.PointerEvent, id: string, kind: 'chat' | 'folder' | 'project', label: string) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
    dragRef.current = { id, kind, startX: e.clientX, startY: e.clientY, active: false, label };
    const onMove = (ev: PointerEvent) => {
      const st = dragRef.current;
      if (!st) return;
      if (!st.active) {
        if (!isRowDragMove(st.startX, st.startY, ev.clientX, ev.clientY)) return;
        st.active = true;
        document.body.style.userSelect = 'none';
      }
      if (st.kind === 'chat' || st.kind === 'project') {
        if (!st.paneStarted) {
          st.paneStarted = true;
          dragSession.start(
            st.kind === 'chat'
              ? { kind: 'chat', conversationId: st.id, label: st.label }
              : { kind: 'project', projectId: st.id === DEFAULT_PROJECT_ID ? null : st.id, label: st.label },
            ev.clientX,
            ev.clientY,
          );
        } else {
          dragSession.move(ev.clientX, ev.clientY);
        }
      }
      setGhost({ x: ev.clientX, y: ev.clientY, label: st.label });
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      // A chat pane owns the drop while hovered; sidebar project rows don't fight it.
      setDropKey(dragSession.getSnapshot().target
        ? null
        : el?.closest('[data-droppable]')?.getAttribute('data-drop-key') ?? null);
    };
    const finish = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.userSelect = '';
      const st = dragRef.current;
      dragRef.current = null;
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const key = el?.closest('[data-droppable]')?.getAttribute('data-drop-key') ?? null;
      setGhost(null);
      setDropKey(null);
      let paneDrop = false;
      if (st?.paneStarted) {
        if (ev.type === 'pointercancel') dragSession.cancel();
        else paneDrop = Boolean(dragSession.finish());
      }
      // A committed pane drop already ran through the shared handler; suppress
      // the follow-up row click. Otherwise fall back to the sidebar project drop.
      const outcome = paneDrop
        ? { drop: false, suppressClick: true }
        : rowDragOutcome(Boolean(st?.active), key);
      if (outcome.drop && st) performDrop(st.kind, st.id, key as string);
      // Suppress the follow-up click ONLY after a real drop; a pointer move that
      // released over nothing must not swallow the row click (QA O3).
      if (outcome.suppressClick) {
        didDragRef.current = true;
        setTimeout(() => { didDragRef.current = false; }, 0);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  // ── Actions ────────────────────────────────────────────────────────────────
  const openMenu = (e: React.MouseEvent, kind: 'chat' | 'folder', id: string) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind, id, x: r.right, y: r.bottom, up: r.bottom > window.innerHeight - 320 });
    setRenaming(null);
  };

  const commitRename = (target: RenameTarget, value: string) => {
    const trimmed = value.trim();
    if (target && trimmed) {
      if (target.kind === 'chat') onRenameConversation(target.id, trimmed);
      else onRenameFolder(target.id, trimmed);
    }
    setRenaming(null);
  };

  const renameInput = (target: RenameTarget, initial: string) => (
    <input
      autoFocus
      defaultValue={initial}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={(e) => commitRename(target, e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commitRename(target, (e.target as HTMLInputElement).value);
        if (e.key === 'Escape') setRenaming(null);
      }}
      className="w-full min-w-0 rounded-md border border-border/50 bg-background/60 px-1.5 py-0.5 text-[12px] text-foreground outline-none focus:border-border"
    />
  );

  // ── Rows ───────────────────────────────────────────────────────────────────
  const running = new Set(runningConversationIds);
  const renderRow = (c: Conversation, depth = 0) => {
    const isActive = activeConversationId === c.id;
    const isRunning = running.has(c.id);
    const queuedCount = queuedCounts[c.id] ?? 0;
    const isRenaming = renaming?.kind === 'chat' && renaming.id === c.id;
    const snippet = snippets?.get(c.id) ?? null;
    const isSelected = selectedIds.has(c.id);
    return (
      <div key={c.id} style={{ paddingLeft: depth * 12 }}>
        <div
          onClick={(e) => {
            if (didDragRef.current) return;
            if (selecting) {
              if (!isRenaming) toggleSelect(c.id, e);
              return;
            }
            if (!isRenaming) onSelectConversation(c.id);
          }}
          onPointerDown={(e) => !selecting && !isRenaming && beginDrag(e, c.id, 'chat', c.title || t('sidebar.untitledSession'))}
          role={selecting ? 'checkbox' : undefined}
          aria-checked={selecting ? isSelected : undefined}
          title={`${c.title || t('sidebar.untitledSession')} · ${formatRowTime(c.timestamp)}`}
          data-active={isActive ? 'true' : undefined}
          data-selected={isSelected ? 'true' : undefined}
          className={cn(
            'be-side-chatrow group',
            ghost && dragRef.current?.id === c.id && dragRef.current?.active && 'opacity-40',
          )}
        >
          {selecting && (
            <span
              aria-hidden
              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                isSelected ? 'border-primary bg-primary text-primary-foreground' : 'border-border/60 text-transparent'
              }`}
            >
              <Check size={10} weight="bold" />
            </span>
          )}
          <span className="flex items-center gap-1.5 min-w-0 flex-1">
            {c.pinned && <Pin size={10} className="shrink-0 text-amber-400" weight="fill" />}
            {c.forkedFrom && (
              <span title={`Forked from ${c.forkedFrom.title || 'another chat'}`} className="shrink-0">
                <GitBranch size={10} className="text-primary/70" />
              </span>
            )}
            {c.color && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: c.color }} />}
            <span className="min-w-0 flex-1">
              {isRenaming ? renameInput(renaming, c.title) : <span className="block truncate">{c.title || t('sidebar.untitledSession')}</span>}
              {snippet && !isRenaming && <span className="be-side-chat-meta block truncate">{snippet}</span>}
            </span>
          </span>
          {isRunning && (
            <span
              className="shrink-0 text-primary"
              title={t('sidebar.running')}
              aria-label={t('sidebar.running')}
            >
              <Loader2 size={11} className="animate-spin" />
            </span>
          )}
          {queuedCount > 0 && (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-primary/10 px-1 text-[10px] font-semibold text-primary"
              title={`${queuedCount} queued`}
              aria-label={`${queuedCount} queued`}
            >
              <ListChecks size={10} />
              {queuedCount}
            </span>
          )}
          {!isRenaming && (c.tags?.length ?? 0) > 0 && (
            <span className="shrink-0 rounded bg-white/[0.06] px-1 text-[10px] text-muted-foreground">{c.tags!.length}</span>
          )}
          {!isRenaming && !selecting && (
            <button
              onClick={(e) => openMenu(e, 'chat', c.id)}
              data-no-drag
              className={`shrink-0 rounded p-0.5 hover:text-foreground transition-opacity ${
                menu?.kind === 'chat' && menu.id === c.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
              title={t('sidebar.chatOptions')}
            >
              <MoreHorizontal size={13} />
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderGroupHeader = (folder: ChatFolder | null, count: number, depth: number) => {
    const isFolder = folder !== null;
    const isRenaming = isFolder && renaming?.kind === 'folder' && renaming.id === folder.id;
    const collapsed = isFolder && folder.collapsed;
    return (
      <div
        className="flex items-center justify-between gap-1 px-1.5 pb-1 group rounded-lg"
        style={{ paddingLeft: 6 + depth * 12 }}
        onPointerDown={(e) => isFolder && !isRenaming && beginDrag(e, folder.id, 'folder', folder.name)}
      >
        <button
          onClick={() => { if (didDragRef.current) return; if (isFolder) onToggleFolder(folder.id); }}
          className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
        >
          {isFolder && <ChevronDown size={11} className={`shrink-0 text-muted-foreground transition-transform ${collapsed ? '-rotate-90' : ''}`} />}
          {isFolder ? (
            collapsed ? <Folder size={12} className="shrink-0" style={{ color: folder.color }} />
              : <FolderOpen size={12} className="shrink-0" style={{ color: folder.color }} />
          ) : (
            <Folder size={12} className="shrink-0 text-muted-foreground" />
          )}
          {isRenaming ? renameInput(renaming, folder.name) : (
            <span className="truncate text-[11px] font-medium tracking-normal text-muted-foreground">{folder ? folder.name : t('sidebar.unfiled')}</span>
          )}
          <span className="be-side-gcount">{count}</span>
        </button>
        {isFolder && !isRenaming && (
          <button
            onClick={(e) => openMenu(e, 'folder', folder.id)}
            data-no-drag
            className={`shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground transition-opacity cursor-pointer ${
              menu?.kind === 'folder' && menu.id === folder.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
            title={t('sidebar.folderOptions')}
          >
            <MoreHorizontal size={12} />
          </button>
        )}
      </div>
    );
  };

  const renderDateHeader = (bucket: ChatDateBucket, count: number) => (
    <div className="flex items-center justify-between gap-1 px-1.5 pb-1" style={{ paddingLeft: 6 }}>
      <span className="truncate text-[11px] font-medium tracking-normal text-muted-foreground">{bucketLabel[bucket]}</span>
      <span className="be-side-gcount">{count}</span>
    </div>
  );

  const renderGroupRows = (groupKey: string, conversations: Conversation[], depth = 0, treeMode = false) => {
    const overLimit = conversations.length > GROUP_PAGE_SIZE;
    const forceAll = query.trim().length > 0;
    const expanded = !overLimit || expandedGroups.has(groupKey) || forceAll;
    const shown = expanded ? conversations : conversations.slice(0, GROUP_PAGE_SIZE);
    const hiddenCount = conversations.length - shown.length;
    const useBuckets = treeMode && sort !== 'alpha';
    const buckets = useBuckets ? groupConversationsByDate(shown) : null;
    const wrapRow = (c: Conversation) =>
      treeMode ? (
        <div key={c.id} className="be-side-tree-item">
          {renderRow(c, 0)}
        </div>
      ) : (
        renderRow(c, depth)
      );
    return (
      <>
        {buckets
          ? buckets.map((b) => (
              <React.Fragment key={`${groupKey}:${b.bucket}`}>
                {b.bucket && (
                  <div className="be-side-tree-date">
                    {bucketLabel[b.bucket]}
                  </div>
                )}
                {b.conversations.map((c) => wrapRow(c))}
              </React.Fragment>
            ))
          : shown.map((c) => wrapRow(c))}
        {overLimit && !expanded && (
          <div className={treeMode ? 'be-side-tree-item' : undefined}>
            <button
              type="button"
              onClick={() => toggleGroupExpanded(groupKey)}
              className="mx-1 mt-0.5 rounded-lg px-2 py-1 text-[10px] font-medium text-muted-foreground hover:bg-white/[0.04] hover:text-foreground transition-colors cursor-pointer"
            >
              {t('sidebar.showMore', { count: hiddenCount })}
            </button>
          </div>
        )}
        {overLimit && expanded && !forceAll && (
          <div className={treeMode ? 'be-side-tree-item' : undefined}>
            <button
              type="button"
              onClick={() => toggleGroupExpanded(groupKey)}
              className="mx-1 mt-0.5 rounded-lg px-2 py-1 text-[10px] font-medium text-muted-foreground hover:bg-white/[0.04] hover:text-foreground transition-colors cursor-pointer"
            >
              {t('sidebar.showLess')}
            </button>
          </div>
        )}
      </>
    );
  };

  const countGroupConversations = (group: ChatHistoryGroup): number =>
    group.conversations.length +
    (group.children?.reduce((sum, child) => sum + countGroupConversations(child), 0) ?? 0);

  const renderProjectGroup = (g: ChatHistoryGroup): React.ReactNode => {
    const proj = g.project;
    if (!proj) return null;
    const key = `project:${proj.id}`;
    const isCollapsed = collapsedProjectIds.includes(proj.id);
    const isSynthetic =
      proj.id === DEFAULT_PROJECT_ID ||
      proj.id === UNASSIGNED_PROJECT_ID ||
      proj.isDefault === true;
    const isSelected =
      proj.id === UNASSIGNED_PROJECT_ID
        ? false
        : proj.id === DEFAULT_PROJECT_ID
          ? selectedRootId === null
          : selectedRootId === proj.id;
    const isDraggingThis =
      dragRef.current?.kind === 'project' &&
      dragRef.current.id === proj.id &&
      dragRef.current.active;
    const isDropTarget =
      !(dragRef.current?.kind === 'project' && dragRef.current.id === proj.id) &&
      dropKey === key &&
      dragging;
    const targetRootId = isSynthetic ? null : proj.id;
    const childGroups = g.children ?? [];
    const hasBranchContent = childGroups.length > 0 || g.conversations.length > 0;
    const selectThisProject = () => {
      if (proj.id === UNASSIGNED_PROJECT_ID) return;
      void selectProject(proj.id === DEFAULT_PROJECT_ID ? null : proj.id);
      // Keep the active node visible: expand every collapsed ancestor.
      let parent = projectParentById[proj.id] ?? null;
      const seen = new Set<string>();
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        setProjectCollapsed(parent, false);
        parent = projectParentById[parent] ?? null;
      }
    };
    return (
      <div
        key={key}
        data-droppable
        data-drop-key={key}
        className={cn(
          'be-side-proj-group',
          isDropTarget && 'bg-primary/10 ring-1 ring-primary/40',
        )}
      >
        <ProjectGroupHeader
          project={proj}
          allProjects={projectGroupInfos}
          count={countGroupConversations(g)}
          collapsed={isCollapsed}
          hasChildren={hasBranchContent}
          selected={isSelected}
          onSelect={() => {
            if (didDragRef.current) return;
            selectThisProject();
          }}
          onDragStart={
            isSynthetic
              ? undefined
              : (e) =>
                  beginDrag(
                    e,
                    proj.id,
                    'project',
                    projectDisplayName(
                      { label: proj.label ?? null, path: proj.path || null },
                      'Project',
                    ),
                  )
          }
          dragging={isDraggingThis}
          onToggleCollapse={() => {
            if (didDragRef.current) return;
            toggleProjectCollapsed(proj.id);
          }}
          onNewSessionInProject={() => {
            if (onNewChatInProject) onNewChatInProject(targetRootId);
            else onNewChat();
          }}
          onAddSubProject={
            proj.id === UNASSIGNED_PROJECT_ID
              ? undefined
              : () => {
                  setPickingParentId(proj.id);
                  setPickingProject(true);
                }
          }
          onMoveProjectToParent={
            isSynthetic
              ? undefined
              : (parentId) => {
                  setProjectParent(proj.id, parentId);
                  if (parentId) setProjectCollapsed(parentId, false);
                }
          }
          onRenameProject={
            isSynthetic
              ? undefined
              : (nextLabel) => { void renameProject(proj.id, nextLabel); }
          }
          onRemoveProject={
            isSynthetic
              ? undefined
              : async () => {
                  const ok = await confirmDialog({
                    title: `Remove "${proj.label || proj.path}" from projects?`,
                    tone: 'danger',
                  });
                  if (ok) void removeProject(proj.id);
                }
          }
        />
        {!isCollapsed && hasBranchContent && (
          <div className="be-side-tree">
            {childGroups.map((child) => {
              const childHasContent =
                (child.children?.length ?? 0) > 0 || child.conversations.length > 0;
              return (
                <div
                  key={`sub:${child.project?.id}`}
                  className={cn(
                    'be-side-tree-item be-side-tree-branch',
                    childHasContent && 'be-side-tree-branch--folder',
                  )}
                >
                  {renderProjectGroup(child)}
                </div>
              );
            })}
            {g.conversations.length > 0 && renderGroupRows(key, g.conversations, 0, true)}
          </div>
        )}
      </div>
    );
  };

  const dragging = ghost !== null;
  const hasAnything = view.pinned.length > 0 || view.groups.length > 0;
  const allSelectedPinned = selectedIds.size > 0
    && [...selectedIds].every((id) => conversations.find((c) => c.id === id)?.pinned);

  const sectionTitle = selecting
    ? t('sidebar.selectedCount', { count: selectedIds.size })
    : groupBy === 'projects'
      ? 'Projects'
      : groupBy === 'folders'
        ? t('sidebar.groupFolders')
        : t('sidebar.recentChats');

  const showSearchInput = searchOpen || query.length > 0;

  return (
    <div className="be-side-chats flex flex-col gap-2">
      {/* Inline search — revealed when triggered from "Search sessions" or while filtering. */}
      {showSearchInput && (
        <div className="be-side-chatsearch mx-1 flex items-center gap-1.5 px-2.5">
          <Search size={13} className="shrink-0 text-muted-foreground" />
          <input
            ref={searchInputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (query) setQuery('');
                else onSearchOpenChange?.(false);
              }
            }}
            placeholder={t('sidebar.searchChats')}
            className="w-full min-w-0 bg-transparent text-[12px] text-foreground placeholder:text-muted-foreground/70 outline-none"
          />
          <button
            type="button"
            onClick={() => {
              setQuery('');
              onSearchOpenChange?.(false);
            }}
            aria-label="Close search"
            className="shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Pinned sessions sit cleanly above Projects (matching the reference's top-level session row). */}
      {view.pinned.length > 0 && (
        <div
          data-droppable
          data-drop-key="pinned"
          className={`flex flex-col gap-0.5 rounded-lg ${dropKey === 'pinned' && dragging ? 'bg-primary/10 ring-1 ring-primary/40' : ''}`}
        >
          {view.pinned.map((c) => renderRow(c))}
        </div>
      )}

      {/* Section header: "Projects" on the left, add-project (+) + sliders display popover on the right.
          Also a drop target for projects dragged out to top level. */}
      <div
        className={cn(
          'be-side-chead rounded-md transition-colors',
          dropKey === 'project-root' &&
            dragging &&
            dragRef.current?.kind === 'project' &&
            'bg-primary/10 ring-1 ring-primary/40',
        )}
        data-droppable
        data-drop-key="project-root"
      >
        <span className="be-side-chead-title">{sectionTitle}</span>
        <div className="ml-auto flex items-center gap-0.5">
          {selecting ? (
            <IconBtn title={t('sidebar.done')} onClick={exitSelection}><X size={12} /></IconBtn>
          ) : (
            <>
              {groupBy === 'projects' && (
                <button
                  type="button"
                  onClick={() => {
                    setPickingParentId(null);
                    setPickingProject(true);
                  }}
                  title="New project"
                  aria-label="New project"
                  className="be-side-project-action"
                >
                  <FolderPlus size={14} />
                </button>
              )}
              <ProjectDisplayButton
                groupBy={groupBy}
                onChangeGroupBy={changeGroupBy}
                sort={sort}
                onChangeSort={setSort}
                pinnedOnly={pinnedOnly}
                onTogglePinnedOnly={() => setPinnedOnly((p) => !p)}
                showEmptyProjects={showEmptyProjects}
                onToggleShowEmptyProjects={toggleShowEmptyProjects}
                tags={tags}
                tagFilter={tagFilter}
                onChangeTagFilter={setTagFilter}
                canSelect={visibleIds.length > 0}
                onStartSelect={() => setSelecting(true)}
                onOpenSearch={() => onSearchOpenChange?.(true)}
                onAddProject={() => {
                  setPickingParentId(null);
                  setPickingProject(true);
                }}
                onCreateFolder={() => onCreateFolder()}
              />
            </>
          )}
        </div>
      </div>

      {/* Bulk actions — visible only in selection mode. */}
      {selecting && (
        <div className="mx-1 flex items-center gap-1 rounded-lg border border-border/20 bg-white/[0.03] px-1.5 py-1">
          <button
            type="button"
            onClick={selectAll}
            className="rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/40 hover:text-foreground cursor-pointer"
          >
            {t('sidebar.selectAll')}
          </button>
          <button
            type="button"
            onClick={selectNone}
            disabled={selectedIds.size === 0}
            className="rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/40 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent cursor-pointer"
          >
            {t('sidebar.clearSelection')}
          </button>
          <span className="ml-auto flex items-center gap-0.5">
            <button
              type="button"
              onClick={pinSelected}
              disabled={selectedIds.size === 0}
              title={allSelectedPinned ? t('sidebar.unpin') : t('sidebar.pin')}
              aria-label={allSelectedPinned ? t('sidebar.unpin') : t('sidebar.pin')}
              className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent cursor-pointer"
            >
              {allSelectedPinned ? <PinOff size={12} /> : <Pin size={12} />}
            </button>
            <button
              type="button"
              onClick={() => void deleteSelected()}
              disabled={selectedIds.size === 0}
              title={t('sidebar.delete')}
              aria-label={t('sidebar.delete')}
              className="rounded-md p-1 text-rose-300 hover:bg-rose-500/10 disabled:opacity-40 disabled:hover:bg-transparent cursor-pointer"
            >
              <Trash2 size={12} />
            </button>
          </span>
        </div>
      )}

      {/* List — shares the sidebar's single scroll column (no nested scroll box);
          long sections collapse to GROUP_PAGE_SIZE rows and expand in place. */}
      <div className={cn('be-side-chatlist', dragging && 'cursor-grabbing')}>
        {!pinnedOnly && view.groups.map((g) => {
          if (g.project) {
            return renderProjectGroup(g);
          }
          if (g.bucket) {
            const key = `bucket:${g.bucket}`;
            return (
              <div key={key} className="flex flex-col gap-0.5 rounded-lg border-t border-border/5 pt-2.5 first:border-t-0 first:pt-0">
                {renderDateHeader(g.bucket, g.conversations.length)}
                {renderGroupRows(key, g.conversations)}
              </div>
            );
          }
          const key = g.folder ? `folder:${g.folder.id}` : 'unfiled';
          const isDropTarget = dropKey === key && dragging;
          return (
            <div
              key={key}
              data-droppable
              data-drop-key={key}
              className={`flex flex-col gap-0.5 rounded-lg border-t border-border/5 pt-2.5 first:border-t-0 first:pt-0 transition-colors ${isDropTarget ? 'bg-primary/10 ring-1 ring-primary/40' : ''}`}
            >
              {(g.folder || !query.trim()) && renderGroupHeader(g.folder, g.conversations.length, g.depth)}
              {!(g.folder?.collapsed) && renderGroupRows(key, g.conversations, g.depth + (g.folder ? 1 : 0))}
            </div>
          );
        })}

        {((pinnedOnly && view.pinned.length === 0) || (!pinnedOnly && !hasAnything)) && (
          <div className="flex flex-col items-center gap-2 py-4 px-2 text-center">
            <span className="text-[11px] text-muted-foreground">
              {query.trim() || pinnedOnly ? t('sidebar.noMatches') : t('sidebar.noSessions')}
            </span>
            {query.trim() || pinnedOnly ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setPinnedOnly(false);
                }}
                className="rounded-lg border border-border/30 px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-white/[0.05] hover:text-foreground transition-colors cursor-pointer"
              >
                Clear filters
              </button>
            ) : (
              <button
                type="button"
                onClick={onNewChat}
                className="inline-flex items-center gap-1 rounded-lg border border-border/30 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <Plus size={12} />
                {t('sidebar.newChat')}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Drag ghost */}
      {ghost && (
        <div className="pointer-events-none fixed z-[110] max-w-[180px] truncate rounded-lg glass-card-strong border border-border/40 px-2 py-1 text-[11px] text-foreground shadow-xl" style={{ left: ghost.x + 12, top: ghost.y + 12 }}>
          {ghost.label}
        </div>
      )}

      {/* Options menu */}
      {menu && (
        <ChatHistoryMenu
          anchor={menu}
          conversation={menu.kind === 'chat' ? conversations.find((c) => c.id === menu.id) : undefined}
          folder={menu.kind === 'folder' ? folders.find((f) => f.id === menu.id) : undefined}
          folders={folders}
          projects={projectGroupInfos}
          onAssignProject={onAssignConversationProject}
          onClose={() => setMenu(null)}
          onRename={(kind, id) => setRenaming({ kind, id })}
          onSetConversationColor={onSetConversationColor}
          onSetFolderColor={onSetFolderColor}
          onMoveConversation={onMoveConversation}
          onTogglePin={onTogglePin}
          onForkConversation={onForkConversation}
          onPurge={async (id) => { if (await confirmDialog({ title: t('sidebar.confirmDeleteForever'), tone: 'danger' })) onDeleteConversation(id); }}
          onDeleteFolder={onDeleteFolder}
          onMoveFolder={onMoveFolder}
          onAddTag={onAddTag}
          onRemoveTag={onRemoveTag}
        />
      )}

      {/* Add project / sub-project folder picker */}
      {pickingProject && (
        <FolderPicker
          variant="project"
          initialMode="create"
          initialPath={
            (pickingParentId
              ? projectGroupInfos.find((p) => p.id === pickingParentId)?.path
              : null) ??
            fallbackRoot ??
            defaultRoot
          }
          onClose={() => {
            setPickingProject(false);
            setPickingParentId(null);
          }}
          onApproved={(root) => {
            const parentId = pickingParentId;
            setPickingProject(false);
            setPickingParentId(null);
            if (parentId && parentId !== root.id) {
              setProjectParent(root.id, parentId);
              setProjectCollapsed(parentId, false);
            } else if (!parentId) {
              // Folders created inside the Default Project workspace are nested
              // under it automatically instead of floating as top-level roots.
              const base = (fallbackRoot ?? defaultRoot ?? '').replace(/[\\/]+$/, '').toLowerCase();
              const child = root.path.replace(/[\\/]+$/, '').toLowerCase();
              if (base && (child.startsWith(`${base}\\`) || child.startsWith(`${base}/`))) {
                setProjectParent(root.id, DEFAULT_PROJECT_ID);
                setProjectCollapsed(DEFAULT_PROJECT_ID, false);
              }
            }
            // Refresh first so the new root exists in the store before the new
            // chat reads its path from the pending project.
            void refreshProjects().finally(() => {
              if (onNewChatInProject) onNewChatInProject(root.id);
            });
          }}
          approveLabel={pickingParentId ? 'Add sub-project' : 'Add project'}
        />
      )}
    </div>
  );
}

function IconBtn({ children, title, onClick, active }: { children: React.ReactNode; title: string; onClick: () => void; active?: boolean }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`p-1 rounded-full flex items-center cursor-pointer transition-[color,background-color,border-color,opacity,transform] border border-border/5 ${
        active ? 'bg-white/[0.08] text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
      }`}
    >
      {children}
    </button>
  );
}
