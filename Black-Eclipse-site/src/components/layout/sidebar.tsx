"use client";

import React, { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from '@/lib/compat/next-dynamic';
import {
  X,
  ChevronDown,
  Settings,
  SquarePen,
  ChartCandlestick,
  BrainCircuit,
  Ghost,
  Network,
  GitBranch,
  PanelLeft,
  BarChart3,
  type LucideIcon,
} from '@/lib/icons';
import { useSidebarConfigStore, useHydrateSidebarConfig } from '@/lib/sidebar/store';
import {
  DEFAULT_SIDEBAR_SECTIONS,
  configMap,
  groupSidebarSections,
  modeForTab,
  sectionInNavMode,
  type NavGroup,
} from '@/lib/sidebar/config';
import { MODE_SHORTCUTS } from '@/hooks/use-sidebar-keybinds';
import { formatShortcutKeys } from '@/lib/keyboard';
import { destinationToHref } from '@/lib/search/deep-link';
import { useNotificationsStore, unreadCountsByTab, totalUnread } from '@/lib/notifications/store';
import { useT, navLabelKey } from '@/lib/i18n';
import { useIsMobile } from '@/hooks/use-media-query';
import { useSettingsPrefetch } from '@/hooks/use-settings-prefetch';
import { useThemeStore } from '@/lib/theme';
import { BrandWordmark } from '@/components/layout/brand-wordmark';
import { ChatHistoryPanel } from '@/components/layout/chat-history-panel';
import { SidebarBrokerButton } from '@/components/layout/sidebar-broker-dialog';
import { BotsSidebarPanel } from '@/components/bots/bots-sidebar-panel';
import { SavedPagesNav } from '@/components/layout/saved-pages-nav';
import type { ChatOrganizationApi, Conversation } from '@/lib/chat/chat-organization';

// The conversation + folder shapes live in `lib/chat/chat-organization` (alongside
// their persistence + view logic); re-exported here so existing importers keep
// resolving `Conversation` from the sidebar module.
export type { ChatFolder, Conversation } from '@/lib/chat/chat-organization';

// Closed-by-default dialogs/panels: the graph dialog pulls in two ECharts
// force-graphs, and the mode panel pulls the workflow/node-library graph. Keep
// them out of the shell's first-load bundle; each loads on first open.
const SidebarGraphDialog = dynamic(
  () => import('@/components/layout/sidebar-graph-dialog').then((m) => m.SidebarGraphDialog),
  { ssr: false },
);
const SidebarAnalyticsDialog = dynamic(
  () => import('@/components/layout/sidebar-analytics-dialog').then((m) => m.SidebarAnalyticsDialog),
  { ssr: false },
);


const NAV_DEF = new Map(DEFAULT_SIDEBAR_SECTIONS.map((s) => [s.id, s]));

/** The top-level menu switcher. Terminal and Agentic choose a nav MODE; Bots is
 *  the one DEDICATED panel mode. Graph Studio is its own mode too, but renders
 *  the standard nav list (workflows/tables) instead of a custom panel. */
type NavSwitcherId = NavGroup;
const NAV_MODES: Array<{
  id: NavSwitcherId;
  labelKey: 'sidebar.terminal' | 'sidebar.agentic' | 'nav.bots' | 'sidebar.graph';
  icon: LucideIcon;
  /** The workspace tab a dedicated mode opens when selected. */
  opens?: AppTab;
}> = [
  { id: 'agentic', labelKey: 'sidebar.agentic', icon: BrainCircuit },
  { id: 'bots', labelKey: 'nav.bots', icon: Ghost, opens: 'bots' },
  { id: 'graph', labelKey: 'sidebar.graph', icon: GitBranch, opens: 'overview' },
  { id: 'terminal', labelKey: 'sidebar.terminal', icon: ChartCandlestick },
];

/** Display labels for the mode hotkeys, shown in each tab's tooltip so the
 *  shortcuts stay discoverable when the dropdown is gone. */
const MODE_SHORTCUT_LABELS = new Map(MODE_SHORTCUTS.map((s) => [s.mode, formatShortcutKeys(s.keys)] as const));

// The tab vocabulary lives ONCE in `lib/app-tabs.ts`; this shell re-exports it so
// `lib/search/types.ts` (which mirrors it) can never silently drift.
import type { AppTab } from '@/lib/app-tabs';
export type { AppTab };

interface SidebarProps {
  activeTab: AppTab;
  onChangeTab: (tab: AppTab) => void;
  conversations: Conversation[];
  organization: ChatOrganizationApi;
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onNewChatInProject?: (rootId: string | null) => void;
  onAssignConversationProject?: (chatId: string, rootId: string | null) => void;
  onForkConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onOpenSettings?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  /** Immersive surfaces (Investor Eye full page) unmount the sidebar. */
  hidden?: boolean;
  /** Conversations with a live run (parallel sessions show a spinner). */
  runningConversationIds?: string[];
  /** Waiting prompt count per conversation. */
  queuedCounts?: Record<string, number>;
}

/** The mode tab row + grouped page list that scrolls together with chat history.
 *  One scroll container mirrors the original sidebar: the mode tabs and page
 *  groups leave the viewport as the operator scrolls into chats. */
export function Sidebar({
  activeTab,
  onChangeTab,
  conversations,
  organization,
  activeConversationId,
  onSelectConversation,
  onNewChat,
  onNewChatInProject,
  onAssignConversationProject,
  onForkConversation,
  onDeleteConversation,
  onOpenSettings,
  mobileOpen = false,
  onCloseMobile,
  hidden = false,
  runningConversationIds,
  queuedCounts,
}: SidebarProps) {
  const prefetchSettings = useSettingsPrefetch();
  // Quick launchers in the footer: analytics usage sheet and graph browser.
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  // Inline session search toggle driven by the "Search sessions" top action.
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  // Collapsed nav groups, keyed by `${mode}:${groupId}`. In Agentic mode, the
  // secondary Workspace links (Skills / Memory / Artifacts) start collapsed so
  // the Projects tree sits immediately below the top action rows.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(['agentic:workspace']));
  // The collapse/expand affordance is a DESKTOP preference: the mobile drawer is
  // always full-width (expanded) and is dismissed with its own close (X) button,
  // so it never shows the collapse chevron alongside the cross.
  const isMobile = useIsMobile();
  // The collapse preference lives in the shared store so Ctrl/Cmd+B and the
  // header chevrons drive the same state.
  const desktopCollapsed = useSidebarConfigStore((s) => s.collapsed);
  const setDesktopCollapsed = useSidebarConfigStore((s) => s.setCollapsed);
  const isCollapsed = desktopCollapsed && !isMobile;
  const t = useT();
  // Centralized branding (Settings › Customization). Falls back to the shipped
  // Eclipse mark/name when not customized.
  const appName = useThemeStore((s) => s.theme.appName);
  const logoUrl = useThemeStore((s) => s.theme.logoUrl);
  // Reveal the scrollbar only while the operator is scrolling the rail.
  const scrollHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (scrollHideTimerRef.current) clearTimeout(scrollHideTimerRef.current);
  }, []);
  const handleSidebarScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.classList.add('is-scrolling');
    if (scrollHideTimerRef.current) clearTimeout(scrollHideTimerRef.current);
    scrollHideTimerRef.current = setTimeout(() => el.classList.remove('is-scrolling'), 750);
  };

  // User-customized menu: order, visibility, and shortcuts come from the
  // shared store (edited in Settings › Sidebar). Hydrate once on mount.
  useHydrateSidebarConfig();
  const sidebarConfig = useSidebarConfigStore((s) => s.config);
  const navMode = useSidebarConfigStore((s) => s.mode);
  const enabledModes = useSidebarConfigStore((s) => s.enabledModes);
  const setNavMode = useSidebarConfigStore((s) => s.setMode);
  const setNavModeFromNavigation = useSidebarConfigStore((s) => s.setModeFromNavigation);
  const visibleModes = useMemo(
    () => NAV_MODES.filter((m) => enabledModes[m.id] !== false),
    [enabledModes],
  );
  const activeMode = visibleModes.find((m) => m.id === navMode) ?? visibleModes[0] ?? NAV_MODES[0];
  const cfgMap = configMap(sidebarConfig);

  const navItems = useMemo(
    () =>
      sidebarConfig.sections
        .filter((s) => cfgMap.get(s.id)?.enabled !== false)
        .map((s) => {
          const def = NAV_DEF.get(s.id);
          if (!def) return null;
          // Only items belonging to the active mode are listed. Shared items
          // (Eclipse Agent) stay one click away in every non-bots mode so the
          // agent leads Terminal, Agentic and Workflows alike.
          if (!sectionInNavMode(def, navMode)) return null;
          const key = navLabelKey(s.id);
          return { ...def, label: key ? t(key) : def.label, shortcut: s.shortcut };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [sidebarConfig, cfgMap, navMode, t],
  );

  // Job-based groups (Markets / Research / Operate, Workspace). Items keep the
  // user's saved order inside their group; a group with no visible items is
  // omitted. Unknown future sections land in a fallback "More" group.
  const navGroups = useMemo(() => {
    if (navMode === 'bots') return [];
    return groupSidebarSections(navItems, navMode);
  }, [navItems, navMode]);

  // Red unread badges, fed by the notification center (price alerts, agent
  // approvals, finished background tasks). Counts key by the owning AppTab.
  const notificationItems = useNotificationsStore((s) => s.items);
  const unreadByTab = useMemo(() => unreadCountsByTab(notificationItems), [notificationItems]);

  // Unread belonging to modes that are not active is surfaced as a small dot
  // on that mode's tab, so nothing is invisible while another mode is open.
  // ChatBot is shared, so its unread counts on the Agentic tab; Bots mode lists
  // no static nav, so every unread notification counts there (as before).
  const modeUnread = useMemo(() => {
    const counts: Record<NavGroup, number> = {
      agentic: 0,
      bots: totalUnread(notificationItems),
      graph: 0,
      terminal: 0,
    };
    for (const def of DEFAULT_SIDEBAR_SECTIONS) {
      const count = unreadByTab[def.id] ?? 0;
      if (!count) continue;
      if (def.group === 'both') counts.agentic += count;
      else counts[def.group] += count;
    }
    return counts;
  }, [notificationItems, unreadByTab]);

  // Keep the active mode in sync with programmatic navigation: opening a Terminal
  // screen (command palette, deep link, cross-screen CTA) switches to Terminal,
  // and likewise for Agentic / Graph / Bots.
  //
  // This must fire ONLY when the active tab changes — not when the mode changes.
  // Otherwise a manual switch would be immediately reverted by this effect while
  // sitting on a screen belonging to the other mode. The last-synced tab is kept
  // in a ref so choosing the other mode for the same screen is respected.
  const lastSyncedTabRef = useRef<AppTab | null>(null);
  useEffect(() => {
    if (lastSyncedTabRef.current === activeTab) return;
    lastSyncedTabRef.current = activeTab;
    const mode = modeForTab(activeTab);
    if (mode) setNavModeFromNavigation(mode);
  }, [activeTab, setNavModeFromNavigation]);

  // Track the visible tab in the notification center: opening a tab clears its
  // red badge, and a notification raised for the visible tab never badges (it
  // is already in front of the operator). The sidebar stays mounted for the
  // whole SPA session (even `hidden`, its hooks still run), so this is the
  // shell's single visible-tab signal.
  useEffect(() => {
    useNotificationsStore.getState().setActiveTab(activeTab);
  }, [activeTab]);

  const handleSelectChat = (id: string) => {
    onSelectConversation(id);
    onChangeTab('chat');
    onCloseMobile?.();
  };

  const handleTabClick = (tab: AppTab) => {
    // Clicking the ChatBot icon always starts a fresh chat, never resumes the
    // previous conversation (history is still reachable from the list above).
    if (tab === 'chat') onNewChat();
    onChangeTab(tab);
    onCloseMobile?.();
  };

  // Switch modes from the four-up tab row. Re-clicking the current mode is a
  // no-op, so it never yanks the operator off the page they are on.
  const handleModeClick = (id: NavGroup) => {
    setNavMode(id);
    const opens = NAV_MODES.find((m) => m.id === id)?.opens;
    if (opens) {
      onChangeTab(opens);
      return;
    }
    if (navMode !== id) onChangeTab(id === 'agentic' ? 'chat' : 'home');
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const sidebarContent = (
    <div className="sidebar-root be-sidebar h-full w-full flex flex-col glass-card-strong border-r-0 shrink-0 select-none text-foreground font-sans relative overflow-hidden transition-[color,background-color,border-color,opacity,transform] duration-300 group/sidebar">
      {/* Fixed brand header — the same wordmark, now with an always-visible hide affordance. */}
      <div className="be-side-header">
        <div className="be-side-logo flex shrink-0 items-center">
          {logoUrl ? (
            <img src={logoUrl} alt={appName} className="be-side-wordmark select-none" draggable={false} />
          ) : (
            <BrandWordmark className="be-side-wordmark select-none" />
          )}
        </div>

        {!isMobile && (
          <button
            type="button"
            onClick={() => setDesktopCollapsed(true)}
            className="be-side-icon-btn be-side-hide"
            title={t('sidebar.hide')}
            aria-label={t('sidebar.hide')}
          >
            <PanelLeft size={16} />
          </button>
        )}
      </div>

      {/* ONE scroll column, exactly like the original: mode tabs → page groups →
          saved pages → chat history. Scrolling into chats moves the tabs and
          page groups off the top; nothing sticky replaces them. */}
      <div className="be-side-scroll" data-sidebar-scroll onScroll={handleSidebarScroll}>
        <div className="be-side-content">
          <div className="be-side-modes" role="tablist" aria-label={t('sidebar.modeSwitcher')}>
            {visibleModes.map(({ id, labelKey, icon: Icon }) => {
              const isActive = navMode === id;
              const unread = isActive ? 0 : (modeUnread[id] ?? 0);
              const label = t(labelKey);
              const shortcut = MODE_SHORTCUT_LABELS.get(id);
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={unread > 0 ? `${label} · ${unread} unread` : label}
                  data-mode={id}
                  onClick={() => handleModeClick(id)}
                  title={unread > 0 ? `${label}${shortcut ? ` (${shortcut})` : ''} · ${unread} unread` : shortcut ? `${label} (${shortcut})` : label}
                  className="be-side-mode"
                >
                  <Icon size={18} className="shrink-0" />
                  {unread > 0 && <span className="be-side-mode-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          {/* Bots is the one DEDICATED mode: the sidebar lists the user's bots
              instead of the generic nav list. Every other mode — including Graph
              Studio — shows the SAME grouped navigation. */}
          {navMode === 'bots' ? (
            <BotsSidebarPanel
              collapsed={false}
              onActivate={() => {
                onChangeTab('bots');
                onCloseMobile?.();
              }}
            />
          ) : (
            <nav aria-label={t('a11y.mainNavigation')} className="be-side-nav">
              {navMode === 'agentic' && (
                <div className="be-side-quick-actions">
                  <button
                    type="button"
                    onClick={() => {
                      onNewChat();
                      onChangeTab('chat');
                      onCloseMobile?.();
                    }}
                    className="be-side-row"
                  >
                    <span className="be-side-row-icon"><SquarePen size={16} className="shrink-0" /></span>
                    <span className="be-side-row-label">New session</span>
                  </button>
                </div>
              )}

              {navGroups.map((group) => {
                // In Agentic mode, Eclipse Agent is already surfaced as "New session" above.
                const items = navMode === 'agentic'
                  ? group.items.filter((item) => item.id !== 'chat')
                  : group.items;
                if (items.length === 0) return null;
                const groupKey = `${navMode}:${group.id}`;
                const isGroupCollapsed = collapsedGroups.has(groupKey);
                return (
                  <div key={group.id} className="be-side-group">
                    <button
                      type="button"
                      className="be-side-ghead"
                      aria-expanded={!isGroupCollapsed}
                      onClick={() => toggleGroup(groupKey)}
                    >
                      <ChevronDown size={14} className="shrink-0" />
                      <span>{t(group.labelKey)}</span>
                      <span className="be-side-gcount">{items.length}</span>
                    </button>
                    <div className="be-side-rows" hidden={isGroupCollapsed}>
                      {items.map((tab) => {
                        const isSelected = activeTab === tab.id;
                        const Icon = tab.icon;
                        const unreadCount = unreadByTab[tab.id] ?? 0;
                        return (
                          <a
                            key={tab.id}
                            href={destinationToHref({ tab: tab.id })}
                            data-sound="tick"
                            data-active={isSelected ? 'true' : undefined}
                            aria-current={isSelected ? 'page' : undefined}
                            draggable={false}
                            title={tab.label}
                            onClick={(e) => {
                              // In-app navigation only. The desktop shell has one window
                              // and its own tab strip, so the browser affordances a real
                              // anchor implies (Ctrl/Cmd+click for a new browser tab,
                              // middle-click, drag-to-tab) are not part of this product.
                              e.preventDefault();
                              handleTabClick(tab.id);
                            }}
                            className="be-side-row"
                          >
                            <span className="be-side-row-icon">
                              <Icon size={16} className="shrink-0" />
                            </span>
                            <span className="be-side-row-label">{tab.label}</span>
                            {unreadCount > 0 ? (
                              <span
                                className="be-side-unread"
                                title={`${unreadCount} unread`}
                                aria-label={`${unreadCount} unread`}
                              >
                                {unreadCount > 9 ? '9+' : unreadCount}
                              </span>
                            ) : null}
                          </a>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              <SavedPagesNav active={activeTab === 'pages'} onNavigate={onCloseMobile} />
            </nav>
          )}

          {/* Chat history lives in the same scroll column, but only surfaces
              on the Eclipse Agent page (or Agentic mode); Terminal and Workflows
              keep the menu focused until Eclipse Agent is opened. Bots mode is
              dedicated to the bots panel only. */}
          {navMode !== 'bots' && (navMode === 'agentic' || activeTab === 'chat') && (
            <ChatHistoryPanel
              conversations={conversations}
              organization={organization}
              activeConversationId={activeConversationId}
              onSelectConversation={handleSelectChat}
              onNewChat={onNewChat}
              onNewChatInProject={(rootId) => {
                if (onNewChatInProject) onNewChatInProject(rootId);
                else onNewChat();
                onChangeTab('chat');
                onCloseMobile?.();
              }}
              onAssignConversationProject={onAssignConversationProject}
              onForkConversation={onForkConversation}
              onDeleteConversation={onDeleteConversation}
              runningConversationIds={runningConversationIds}
              queuedCounts={queuedCounts}
              searchOpen={sessionSearchOpen}
              onSearchOpenChange={setSessionSearchOpen}
            />
          )}
        </div>
      </div>

      {/* Fixed utility footer: one T3-style icon row — broker, analytics, graph, settings. */}
      <div className="be-side-foot">
        <SidebarBrokerButton variant="status" />
        <button
          type="button"
          onClick={() => setAnalyticsOpen(true)}
          aria-label={t('sidebar.analytics')}
          data-tip={t('sidebar.analytics')}
          className="be-side-icon-btn"
        >
          <BarChart3 size={16} />
        </button>
        <button
          type="button"
          onClick={() => setGraphOpen(true)}
          aria-label={t('sidebar.graph')}
          data-tip={t('sidebar.graph')}
          className="be-side-icon-btn"
        >
          <Network size={16} />
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          onPointerEnter={prefetchSettings}
          onFocus={prefetchSettings}
          data-active={activeTab === 'settings' ? 'true' : undefined}
          className="be-side-icon-btn"
          aria-label={t('sidebar.openSettings')}
          data-tip={t('sidebar.openSettings')}
        >
          <Settings size={16} />
        </button>
      </div>

      {analyticsOpen && <SidebarAnalyticsDialog open onOpenChange={setAnalyticsOpen} />}
      {graphOpen && <SidebarGraphDialog open onOpenChange={setGraphOpen} />}
    </div>
  );

  // Immersive surfaces and the title-bar sidebar button both fully unmount the sidebar;
  // there is no partially-collapsed icon rail. The mobile drawer ignores the
  // desktop `collapsed` preference.
  if (hidden || isCollapsed) return null;

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden md:block h-screen select-none z-50 shrink-0 transition-[color,background-color,border-color,opacity,transform] duration-300 w-[264px]">
        {sidebarContent}
      </div>

      {/* Mobile drawer overlays */}
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div className="fixed inset-0 bg-background/80 backdrop-blur-sm" onClick={onCloseMobile} />
          <div className="relative flex w-[264px] max-w-[80vw] h-full animate-slide-in">
            {sidebarContent}
            <button
              onClick={onCloseMobile}
              className="absolute top-4 right-4 z-10 text-muted-foreground hover:text-foreground"
              aria-label={t('sidebar.hide')}
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
