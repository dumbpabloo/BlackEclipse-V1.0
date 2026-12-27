// ── Consolidated Settings Information Architecture ─────────────────────────
// Reduces 23 tall, icon-duplicated rail items to 16 crisp, scannable sections
// organized into 4 logical groups (matching T3Code's low-noise category rail).
// Every legacy `SectionId` remains supported via `SECTION_ROUTE_MAP` so
// command-palette shortcuts and deep links keep working seamlessly.

import {
  Activity,
  BarChart3,
  Bell,
  Cpu,
  Database,
  Eye as EyeIcon,
  Globe2,
  Handshake,
  Newspaper,
  Palette,
  PanelLeft,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  UsersThree,
  Volume2,
} from "@/lib/icons";
import type { SettingsScope } from "@/lib/settings/types";

/** Canonical top-level navigation groups. */
export type SettingsNavGroup =
  | "Workspace"
  | "Intelligence"
  | "Market & Feeds"
  | "Safety & System";

/** Canonical top-level section IDs shown in the Settings rail. */
export type SettingsNavId =
  | "general"
  | "appearance"
  | "audio"
  | "sidebar"
  | "ai"
  | "persona"
  | "mcp"
  | "analytics"
  | "market"
  | "investor-eye"
  | "economics"
  | "news"
  | "security"
  | "trading"
  | "alerts"
  | "system";

/**
 * Public `SectionId` union kept compatible with all existing command-palette
 * routes, callers, and deep links.
 */
export type LegacySectionId =
  | "general" | "customization" | "persona" | "sound" | "voice" | "ai" | "agents"
  | "investor-eye" | "economics" | "market" | "news" | "analytics" | "sidebar"
  | "alerts" | "data" | "git" | "mcp" | "system" | "security"
  | "money-guardrails" | "connections" | "trading" | "risk" | "updates";

export interface SettingsNavItem {
  id: SettingsNavId;
  label: string;
  description: string;
  group: SettingsNavGroup;
  icon: React.ElementType;
  scope: SettingsScope;
  /** Optional sub-tabs for tabbed sections. */
  defaultTab?: string;
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  "Workspace",
  "Intelligence",
  "Market & Feeds",
  "Safety & System",
] as const;

export const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = [
  // Workspace
  {
    id: "general",
    label: "General",
    description: "Startup defaults, display currency & timezone, window behavior, and safety confirmations.",
    group: "Workspace",
    icon: SlidersHorizontal,
    scope: "mixed",
  },
  {
    id: "appearance",
    label: "Appearance",
    description: "Themes, glass surfaces, aurora glow, chart palette, agent backdrop, and accessibility.",
    group: "Workspace",
    icon: Palette,
    scope: "device",
    defaultTab: "theme",
  },
  {
    id: "audio",
    label: "Audio & Voice",
    description: "Terminal UI sound effects, voice dictation, and read-aloud narration.",
    group: "Workspace",
    icon: Volume2,
    scope: "device",
    defaultTab: "sound",
  },
  {
    id: "sidebar",
    label: "Navigation",
    description: "Workspace modes, sidebar item ordering, visibility, and F-key shortcuts.",
    group: "Workspace",
    icon: PanelLeft,
    scope: "device",
  },

  // Intelligence
  {
    id: "ai",
    label: "AI & Models",
    description: "Active model provider, API keys, local-only privacy mode, and advanced parameters.",
    group: "Intelligence",
    icon: Cpu,
    scope: "workspace",
  },
  {
    id: "persona",
    label: "Persona & Agents",
    description: "Assistant tone and style overlays, plus custom agent presets for Graph Studio.",
    group: "Intelligence",
    icon: UsersThree,
    scope: "workspace",
    defaultTab: "persona",
  },
  {
    id: "mcp",
    label: "MCP & Connections",
    description: "External Model Context Protocol tool servers and remote chat channels.",
    group: "Intelligence",
    icon: Plug,
    scope: "workspace",
    defaultTab: "mcp",
  },
  {
    id: "analytics",
    label: "Analytics",
    description: "Model usage over time: tokens, requests, response time, cost and where usage goes.",
    group: "Intelligence",
    icon: BarChart3,
    scope: "workspace",
  },

  // Market & Feeds
  {
    id: "market",
    label: "Market Data",
    description: "Market coverage, data providers, price routing, custom connectors, and orderflow feeds.",
    group: "Market & Feeds",
    icon: Globe2,
    scope: "workspace",
    defaultTab: "coverage",
  },
  {
    id: "investor-eye",
    label: "Investor Eye",
    description: "World-state feature map, keyless event sources, and live maritime feeds.",
    group: "Market & Feeds",
    icon: EyeIcon,
    scope: "workspace",
    defaultTab: "overview",
  },
  {
    id: "economics",
    label: "Economics",
    description: "Macro, central-bank, and economic calendar data providers.",
    group: "Market & Feeds",
    icon: Activity,
    scope: "workspace",
  },
  {
    id: "news",
    label: "News",
    description: "Reading layout, high-impact alert pop-ups, RSS feeds, and news API providers.",
    group: "Market & Feeds",
    icon: Newspaper,
    scope: "workspace",
    defaultTab: "reading",
  },

  // Safety & System
  {
    id: "security",
    label: "Security & Risk",
    description: "Approvals, capability audit, money guardrails, and AI risk disclosures.",
    group: "Safety & System",
    icon: ShieldCheck,
    scope: "workspace",
    defaultTab: "security",
  },
  {
    id: "trading",
    label: "Broker & Trading",
    description: "Broker connections, execution modes, and safety controls.",
    group: "Safety & System",
    icon: Handshake,
    scope: "workspace",
  },
  {
    id: "alerts",
    label: "Alerts",
    description: "Notification delivery channels for price and system alerts.",
    group: "Safety & System",
    icon: Bell,
    scope: "workspace",
  },
  {
    id: "system",
    label: "System & Data",
    description: "Database health, local storage, optional components, Git, and signed updates.",
    group: "Safety & System",
    icon: Database,
    scope: "mixed",
    defaultTab: "health",
  },
] as const;

export const SETTINGS_NAV_BY_ID: Record<SettingsNavId, SettingsNavItem> = Object.fromEntries(
  SETTINGS_NAV_ITEMS.map((item) => [item.id, item]),
) as Record<SettingsNavId, SettingsNavItem>;

export interface ResolvedSettingsRoute {
  section: SettingsNavId;
  tab?: string;
}

/** Maps every current and legacy `SectionId` to its canonical section + sub-tab. */
export const SECTION_ROUTE_MAP: Record<string, ResolvedSettingsRoute> = {
  general: { section: "general" },
  customization: { section: "appearance", tab: "theme" },
  appearance: { section: "appearance", tab: "theme" },
  sound: { section: "audio", tab: "sound" },
  voice: { section: "audio", tab: "voice" },
  audio: { section: "audio", tab: "sound" },
  sidebar: { section: "sidebar" },
  ai: { section: "ai" },
  persona: { section: "persona", tab: "persona" },
  agents: { section: "persona", tab: "agents" },
  mcp: { section: "mcp", tab: "mcp" },
  connections: { section: "mcp", tab: "connections" },
  analytics: { section: "analytics" },
  market: { section: "market", tab: "coverage" },
  "investor-eye": { section: "investor-eye", tab: "overview" },
  economics: { section: "economics" },
  news: { section: "news", tab: "reading" },
  security: { section: "security", tab: "security" },
  "money-guardrails": { section: "security", tab: "guardrails" },
  risk: { section: "security", tab: "risk" },
  trading: { section: "trading" },
  alerts: { section: "alerts" },
  system: { section: "system", tab: "health" },
  data: { section: "system", tab: "local" },
  git: { section: "system", tab: "git" },
  updates: { section: "system", tab: "updates" },
};

/** Resolve an incoming section id and optional anchor into a canonical route. */
export function resolveSettingsRoute(
  rawSection?: string,
  anchor?: string,
): ResolvedSettingsRoute {
  const base = (rawSection && SECTION_ROUTE_MAP[rawSection]) || { section: "general" as SettingsNavId };
  if (base.section === "market" && anchor === "priority") {
    return { section: "market", tab: "routing" };
  }
  if (base.section === "news" && anchor === "news-notifications") {
    return { section: "news", tab: "alerts" };
  }
  return base;
}
