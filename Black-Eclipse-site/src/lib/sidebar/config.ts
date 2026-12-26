// â”€â”€ Sidebar customization â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Canonical list of the SPA's primary navigation items, plus the user's
// per-item customization (order, visibility, keyboard shortcut). The sidebar
// and the Settings â€º Sidebar panel both read from here so they never drift.
//
// Persistence is client-side (localStorage) â€” deliberately presentation-layer
// only, matching the currency + search-recents conventions in this repo.

'use client';

import {
  LayoutDashboard, ChartCandlestick, GlobeStand, ChartPie, Bot, Home,
  BookOpen, Newspaper, Orbit, Globe, Bell, ScanEye, Blocks, Brain, FolderOpen,
  Database, FlaskConical,
  type LucideIcon,
} from '@/lib/icons';
import type { AppTab } from '@/components/layout/sidebar';
import { isReservedSidebarShortcut } from '@/lib/shortcuts';

/** The top-level sidebar modes. A section belongs to one, or to both. `bots` is
 *  a mode with no nav SECTIONS â€” it renders its own panel (the bot list) instead
 *  of a generic nav list. Graph Studio is its own mode but uses the standard nav
 *  list filtered to graph sections (plus the shared ChatBot/Tables items). */
export type NavGroup = 'terminal' | 'agentic' | 'bots' | 'graph';

export interface SidebarSectionDef {
  /** Matches an AppTab id. */
  id: AppTab;
  label: string;
  icon: LucideIcon;
  /**
   * Which mode(s) the item is listed under. `'both'` items (ChatBot) stay
   * visible in either mode so the agent is always one click away.
   */
  group: NavGroup | 'both';
}

/** The primary navigation menu, in the shipped default order. Eclipse Agent
 *  leads every menu (it is `both`, so it is first in Terminal and Agentic).
 *  Command Center follows directly after Dashboard and Charts directly below
 *  Command Center. The order is fully user-customizable.
 *
 *  The Agentic mode lists ChatBot, Skills, Eclipse Memory and Artifacts. Bots is
 *  its own mode (a switcher tab) that lists the user's actual bots in the panel,
 *  so it is deliberately NOT a static nav section. The other agentic capabilities
 *  (Code, Editor, Jobs, Tasks, Pages, UI Builder, Plugins, Model Control Center,
 *  Search, Research, Backtest) are deliberately NOT sidebar tabs â€” ChatBot
 *  reaches them through its tools. */
export const DEFAULT_SIDEBAR_SECTIONS: SidebarSectionDef[] = [
  { id: 'chat', label: 'Eclipse Agent', icon: Bot, group: 'both' },
  { id: 'home', label: 'Dashboard', icon: Home, group: 'terminal' },
  { id: 'dashboard', label: 'Command Center', icon: LayoutDashboard, group: 'terminal' },
  { id: 'charts', label: 'Charts', icon: ChartCandlestick, group: 'terminal' },
  { id: 'strategy-studio', label: 'Strategy Studio', icon: FlaskConical, group: 'terminal' },
  { id: 'investor-eye', label: 'Investor Eye', icon: ScanEye, group: 'terminal' },
  { id: 'discovery', label: 'Market Discover', icon: GlobeStand, group: 'terminal' },
  { id: 'portfolio', label: 'Portfolio', icon: ChartPie, group: 'terminal' },
  { id: 'journal', label: 'Journal', icon: BookOpen, group: 'terminal' },
  { id: 'news', label: 'Market News', icon: Newspaper, group: 'terminal' },
  { id: 'heatmap', label: 'Market Bubbles', icon: Orbit, group: 'terminal' },
  { id: 'economics', label: 'Economics', icon: Globe, group: 'terminal' },
  { id: 'alerts', label: 'Price Alerts', icon: Bell, group: 'terminal' },
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, group: 'graph' },
  { id: 'tables', label: 'Tables', icon: Database, group: 'graph' },
  { id: 'skills', label: 'Skills', icon: Blocks, group: 'agentic' },
  { id: 'memory', label: 'Eclipse Memory', icon: Brain, group: 'agentic' },
  { id: 'artifacts', label: 'Artifacts', icon: FolderOpen, group: 'agentic' },
];

/** Job-based groups shown inside each nav mode (four-up mode tabs own the mode
 *  switch; these groups organise the pages underneath). Order here is the
 *  visual group order. Item order inside a group still follows the user's
 *  saved sidebar order, so custom reorders keep working. */
export type SidebarGroupLabelKey =
  | 'sidebar.group.markets'
  | 'sidebar.group.research'
  | 'sidebar.group.operate'
  | 'sidebar.group.workspace'
  | 'sidebar.group.more';

export interface SidebarNavGroupDef {
  id: string;
  labelKey: SidebarGroupLabelKey;
  ids: AppTab[];
}

export const SIDEBAR_NAV_GROUPS: Record<'terminal' | 'agentic' | 'graph', SidebarNavGroupDef[]> = {
  terminal: [
    { id: 'markets', labelKey: 'sidebar.group.markets', ids: ['chat', 'home', 'charts', 'discovery', 'news', 'heatmap', 'economics'] },
    { id: 'research', labelKey: 'sidebar.group.research', ids: ['strategy-studio', 'investor-eye', 'portfolio', 'journal'] },
    { id: 'operate', labelKey: 'sidebar.group.operate', ids: ['dashboard', 'alerts'] },
  ],
  agentic: [
    { id: 'workspace', labelKey: 'sidebar.group.workspace', ids: ['chat', 'skills', 'memory', 'artifacts'] },
  ],
  graph: [
    { id: 'workspace', labelKey: 'sidebar.group.workspace', ids: ['chat', 'overview', 'tables'] },
  ],
};

export interface GroupedSidebarItems<T> {
  id: string;
  labelKey: SidebarGroupLabelKey;
  items: T[];
}

/**
 * Split the active mode's visible nav items into their job-based groups.
 *  - Groups render in `SIDEBAR_NAV_GROUPS` order; empty groups are omitted.
 *  - Items keep the order they arrive in (the user's saved sidebar order).
 *  - Sections not yet assigned to a group are never dropped: they fall into a
 *    trailing "More" group until a group is chosen for them.
 */
export function groupSidebarSections<T extends { id: AppTab }>(
  items: readonly T[],
  mode: 'terminal' | 'agentic' | 'graph',
): GroupedSidebarItems<T>[] {
  const defs = SIDEBAR_NAV_GROUPS[mode];
  const groupedIds = new Set<AppTab>();
  const out: GroupedSidebarItems<T>[] = [];
  for (const def of defs) {
    const ids = new Set(def.ids);
    const grouped = items.filter((item) => ids.has(item.id));
    if (grouped.length === 0) continue;
    grouped.forEach((item) => groupedIds.add(item.id));
    out.push({ id: def.id, labelKey: def.labelKey, items: grouped });
  }
  const leftovers = items.filter((item) => !groupedIds.has(item.id));
  if (leftovers.length > 0) {
    out.push({ id: 'more', labelKey: 'sidebar.group.more', items: leftovers });
  }
  return out;
}

/** Whether a sidebar section is listed in a top-level mode. Shared `both`
 *  sections (Eclipse Agent) stay visible in every non-bots mode so the agent
 *  leads Terminal, Agentic and Workflows alike; Bots has its own panel. */
export function sectionInNavMode(def: SidebarSectionDef, mode: NavGroup): boolean {
  if (mode === 'bots') return false;
  return def.group === 'both' || def.group === mode;
}

/** The modes a section is listed under. */
export function navGroupsFor(def: SidebarSectionDef): NavGroup[] {
  return def.group === 'both' ? ['terminal', 'agentic'] : [def.group];
}

/** The mode a tab id belongs to, for syncing the switcher to the active tab.
 *  `'both'` tabs (ChatBot) never force a switch â€” the user's choice stands.
 *  Bots is a mode of its own even though it has no static nav section. */
export function modeForTab(id: AppTab): NavGroup | null {
  if (id === 'bots') return 'bots';
  const def = DEFAULT_SIDEBAR_SECTIONS.find((s) => s.id === id);
  return def && def.group !== 'both' ? def.group : null;
}

/** Modes that own their left panel and have no generic nav list. */
export const PANEL_MODES: NavGroup[] = ['bots'];

/** The ONE list of top-level modes. Anything that validates a persisted or
 *  incoming mode value reads THIS, so adding a mode cannot silently drop the
 *  user's saved value. */
export const NAV_GROUPS: NavGroup[] = ['terminal', 'agentic', 'bots', 'graph'];

export function isNavGroup(value: unknown): value is NavGroup {
  return typeof value === 'string' && (NAV_GROUPS as string[]).includes(value);
}

/** Per-item user config; id is the AppTab id. */
export interface SidebarSectionConfig {
  id: AppTab;
  enabled: boolean;
  /** Empty string = no shortcut assigned. */
  shortcut: string;
}

export interface SidebarConfig {
  sections: SidebarSectionConfig[];
  shortcutVersion?: number;
  /**
   * True once the user assigns (or clears) a key in Settings. Until then the
   * shortcut slots are treated as the shipped scheme and re-numbered F1..F12
   * down the menu, which repairs legacy/remote orders that left gaps or
   * duplicate keys. Explicit custom assignments are never re-numbered.
   */
  shortcutsCustomized?: boolean;
}

/** Shortcut choices offered in Settings. Keyboard codes (not labels).
 *  Reserved keys stay selectable — the user may prefer them even though the
 *  browser owns them — but the label says so instead of failing silently. */
export const SHORTCUT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'None' },
  ...Array.from({ length: 12 }, (_, i) => {
    const value = `F${i + 1}`;
    return { value, label: isReservedSidebarShortcut(value) ? `${value} (browser)` : value };
  }),
];

/** The number of function-key slots the menu ships with (F1..F12). */
export const SHORTCUT_SLOT_COUNT = 12;

/** The key for a menu slot: slot 0 is F1, slot 11 is F12, later slots none. */
export function defaultShortcutForIndex(index: number): string {
  return index < SHORTCUT_SLOT_COUNT ? `F${index + 1}` : '';
}

function isFunctionKeyShortcut(value: string): boolean {
  return /^F([1-9]|1[0-2])$/.test(value);
}

/** Re-number the first twelve menu slots F1..F12 in their visible order. */
export function assignDefaultShortcuts(sections: SidebarSectionConfig[]): SidebarSectionConfig[] {
  return sections.map((section, index) => ({ ...section, shortcut: defaultShortcutForIndex(index) }));
}

/** Keep the first binding of each key; drop duplicates and out-of-range values. */
export function dedupeShortcuts(sections: SidebarSectionConfig[]): SidebarSectionConfig[] {
  const seen = new Set<string>();
  return sections.map((section) => {
    if (!section.shortcut) return section;
    if (!isFunctionKeyShortcut(section.shortcut) || seen.has(section.shortcut)) {
      return { ...section, shortcut: '' };
    }
    seen.add(section.shortcut);
    return section;
  });
}

/**
 * A pre-v3 save built from the shipped scheme — any historical order, with the
 * Dashboard inserted, or with the retired F12 folding bug — still carries six
 * or more plain F-keys. Anything smaller is a deliberate custom assignment and
 * is preserved through the upgrade.
 */
function looksLikeDefaultShortcutSet(sections: SidebarSectionConfig[]): boolean {
  const assigned = sections.map((section) => section.shortcut).filter(Boolean);
  return assigned.length >= 6 && assigned.every(isFunctionKeyShortcut);
}

export const SIDEBAR_CONFIG_KEY = 'be_sidebar_config_v1';

/** The order shipped before ChatBot was moved to the top (migration baseline).
 *  Kept as plain ids because it includes `market-workspace`, since retired. */
const LEGACY_DEFAULT_ORDER: string[] = [
  'dashboard', 'market-workspace', 'chat', 'discovery', 'portfolio',
  'journal', 'news', 'heatmap', 'economics', 'alerts',
];

/** The order shipped before the Dashboard-first reorder (ChatBot → Charts →
 *  Dashboard → …). An untouched save from that release adopts the new order. */
const PREVIOUS_DEFAULT_ORDER: string[] = [
  'chat', 'charts', 'home', 'dashboard', 'investor-eye', 'discovery',
  'portfolio', 'journal', 'news', 'heatmap', 'economics', 'alerts',
  'strategy-studio', 'correlation', 'earnings-hub', 'yield-curve',
  'order-flow', 'overview', 'skills', 'memory', 'artifacts', 'tables',
];

/** The order shipped before Eclipse Agent moved back to the top (Dashboard →
 *  … → Charts → Eclipse Agent). An untouched save from that release adopts the
 *  new ChatBot-first order. */
const DASHBOARD_FIRST_DEFAULT_ORDER: string[] = [
  'home', 'dashboard', 'investor-eye', 'discovery', 'portfolio',
  'journal', 'news', 'heatmap', 'economics', 'alerts',
  'strategy-studio', 'order-flow', 'overview', 'tables', 'skills',
  'memory', 'artifacts', 'charts', 'chat',
];

/** The order shipped before Charts moved directly below Dashboard and the
 *  Order Blocks / Browser menu entries were retired. An untouched save from
 *  that release adopts the new order; retired ids are ignored by keepKnown. */
const CHARTS_TRAILING_DEFAULT_ORDER: string[] = [
  'chat', 'home', 'dashboard', 'investor-eye', 'discovery', 'portfolio',
  'journal', 'news', 'heatmap', 'economics', 'alerts', 'strategy-studio',
  'order-flow', 'overview', 'tables', 'browser', 'skills', 'memory',
  'artifacts', 'charts',
];

/** Shipped order before Charts moved directly below Command Center. */
const CHARTS_THIRD_DEFAULT_ORDER: string[] = [
  'chat', 'home', 'charts', 'dashboard', 'investor-eye', 'discovery',
  'portfolio', 'journal', 'accounting', 'news', 'heatmap', 'economics',
  'alerts', 'strategy-studio', 'overview', 'tables', 'skills', 'memory',
  'artifacts',
];

/** Older shipped order that predates Accounting; the server appends new
 *  sections at the end, producing this persisted variant. */
const CHARTS_TRAILING_ACCOUNTING_ORDER: string[] = [
  'chat', 'home', 'dashboard', 'investor-eye', 'discovery', 'portfolio',
  'journal', 'news', 'heatmap', 'economics', 'alerts', 'strategy-studio',
  'overview', 'tables', 'skills', 'memory', 'artifacts', 'charts',
  'accounting',
];

const CURRENT_DEFAULT_ORDER = DEFAULT_SIDEBAR_SECTIONS.map((s) => s.id);

/** Every order a never-customized install could have persisted. Comparing the
 *  full id list (not a prefix) means a user's deliberate reorder never matches.
 *  Retired ids (e.g. the removed Correlation / Earnings Hub / Yield Curve
 *  pages, or `market-workspace`) are ignored on both sides so an old saved
 *  default still reads as the shipped default after a page is removed. */
function isShippedDefaultOrder(ids: readonly string[]): boolean {
  const known = new Set<string>(CURRENT_DEFAULT_ORDER);
  const keepKnown = (order: readonly string[]) => order.filter((id) => known.has(id));
  const withoutInvestorEye = (order: readonly string[]) => order.filter((id) => id !== 'investor-eye');
  const target = keepKnown(ids);
  return [
    LEGACY_DEFAULT_ORDER,
    PREVIOUS_DEFAULT_ORDER,
    DASHBOARD_FIRST_DEFAULT_ORDER,
    CHARTS_TRAILING_DEFAULT_ORDER,
    CHARTS_THIRD_DEFAULT_ORDER,
    CHARTS_TRAILING_ACCOUNTING_ORDER,
    CURRENT_DEFAULT_ORDER,
    withoutInvestorEye(PREVIOUS_DEFAULT_ORDER),
    withoutInvestorEye(DASHBOARD_FIRST_DEFAULT_ORDER),
    withoutInvestorEye(CURRENT_DEFAULT_ORDER),
  ].some((order) => {
    const baseline = keepKnown(order);
    return baseline.length === target.length && baseline.every((id, i) => id === target[i]);
  });
}

/** Re-order a persisted nav whose order is a known untouched shipped default to
 *  the CURRENT canonical order. Used for the app-wide nav store, where there is
 *  no per-order "customized" flag. Any other order is returned unchanged. */
export function reorderShippedDefault(ids: readonly AppTab[]): AppTab[] {
  return isShippedDefaultOrder(ids) ? [...CURRENT_DEFAULT_ORDER] : [...ids];
}

export function defaultSidebarConfig(): SidebarConfig {
  return {
    shortcutVersion: 4,
    shortcutsCustomized: false,
    // F1..F12, unique per section, following the menu's shipped order. (The old
    // scheme folded every section past the tenth onto F12, which collided once
    // the list grew.)
    sections: DEFAULT_SIDEBAR_SECTIONS.map((s, index) => ({
      id: s.id,
      enabled: true,
      shortcut: defaultShortcutForIndex(index),
    })),
  };
}

export function loadSidebarConfig(): SidebarConfig {
  const base = defaultSidebarConfig();
  if (typeof window === 'undefined') return base;
  try {
    const raw = localStorage.getItem(SIDEBAR_CONFIG_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<SidebarConfig>;
    if (!Array.isArray(parsed?.sections)) return base;
    const incoming = parsed.sections.filter((section) => section && typeof section.id === 'string');
    if (incoming.length === 0) return base;
    const incomingIds = incoming.map((s) => s.id);
    const untouched = incoming.every((s) => s.enabled === true && s.shortcut === '');
    const defaultOrder = isShippedDefaultOrder(incomingIds);
    // An untouched shipped default (old v1/v2 save, or a v4 save with default
    // keys) follows the current canonical order — e.g. the ChatBot-first move.
    if (defaultOrder && parsed.shortcutsCustomized !== true && (parsed.shortcutVersion === 4 ? incoming.every((s) => typeof s.shortcut === 'string' && /^(F([1-9]|1[0-2]))?$/.test(s.shortcut)) : untouched)) return base;

    const known = new Set<string>(DEFAULT_SIDEBAR_SECTIONS.map((d) => d.id));

    // Preserve the user's saved ORDER for known ids, carrying over their
    // enabled/shortcut settings. Retired ids are dropped. Any newly shipped
    // section not present in a custom order is appended at the end.
    const merged: SidebarSectionConfig[] = [];
    for (const s of incoming) {
      if (!known.has(s.id) || merged.some((item) => item.id === s.id)) continue;
      const shortcut = typeof s.shortcut === 'string' && /^(F([1-9]|1[0-2]))?$/.test(s.shortcut) ? s.shortcut : '';
      merged.push({ id: s.id, enabled: s.enabled !== false, shortcut });
    }

    // Append any canonical section not present yet (upgrade path) at the end.
    const present = new Set(merged.map((s) => s.id));
    for (const def of DEFAULT_SIDEBAR_SECTIONS) {
      if (!present.has(def.id)) {
        merged.push({ id: def.id, enabled: true, shortcut: '' });
      }
    }

    // Repair, don't re-scheme. A user who never touched the keys gets the
    // shipped contract: the first twelve menu slots read F1..F12 in order. That
    // fixes legacy orders and the inserted-Dashboard gap (which used to leave
    // one slot blank and shift every following key by one). Deliberate custom
    // assignments survive the upgrade, de-duplicated.
    const customized = parsed.shortcutsCustomized === true
      || (parsed.shortcutVersion !== 4 && !looksLikeDefaultShortcutSet(merged));
    const sections = customized ? dedupeShortcuts(merged) : assignDefaultShortcuts(merged);
    return { sections, shortcutVersion: 4, shortcutsCustomized: customized };
  } catch {
    return base;
  }
}

export function saveSidebarConfig(cfg: SidebarConfig) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SIDEBAR_CONFIG_KEY, JSON.stringify({ ...cfg, shortcutVersion: 4 }));
  } catch {
    /* quota / private mode â€” in-memory only */
  }
}

export function resetSidebarConfig() {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(SIDEBAR_CONFIG_KEY);
  } catch {
    /* ignore */
  }
}

/** Build the id â†’ config lookup the sidebar consumes. */
export function configMap(cfg: SidebarConfig): Map<string, SidebarSectionConfig> {
  return new Map(cfg.sections.map((s) => [s.id, s]));
}

/** First section (in the user's order) with a matching key code. */
export function shortcutTab(cfg: SidebarConfig, code: string): AppTab | null {
  const hit = cfg.sections.find((s) => s.enabled && s.shortcut && s.shortcut === code);
  return hit ? hit.id : null;
}

