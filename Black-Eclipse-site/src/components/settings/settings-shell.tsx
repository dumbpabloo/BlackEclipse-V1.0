"use client";

// ── Settings Shell (T3Code layout × BlackEclipse IMPRINT frosted glass) ─────
// • Compact 232px single-line left rail (4 groups, 16 unique-icon sections)
// • Setting-level search (`/` or `Cmd/Ctrl+F`) with direct row jump + highlight
// • Dedicated 52px sticky pane header owning the Close button (zero overlap)
// • Transient floating save toast (reclaims permanent 52px footer height)

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  AlertCircle,
  Check,
  Cog,
  Loader2,
  RefreshCcw,
  Search,
  X,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  SETTINGS_NAV_BY_ID,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  type SettingsNavId,
} from "@/lib/settings/nav-config";
import { searchSettings, type SettingsSearchEntry } from "@/lib/settings/search-index";
import { SettingsScopeBadge } from "./primitives";
import type { SettingsToast } from "./settings-context";

const TAB_LABELS: Record<string, string> = {
  theme: "Theme & Presets",
  glass: "Glass & Surfaces",
  aurora: "Aurora",
  charts: "Charts",
  chatbot: "Agent Page",
  access: "Language & Access",
  sound: "UI Sounds",
  voice: "Voice & Dictation",
  persona: "Agent Presets",
  agents: "Agent Presets",
  mcp: "MCP Servers",
  connections: "Remote Channels",
  coverage: "Coverage",
  providers: "Providers",
  routing: "Routing",
  sources: "Custom Sources",
  orderflow: "Charts & Orderflow",
  overview: "Feature Map",
  maritime: "Maritime",
  reading: "Reading",
  alerts: "Alerts & Pop-ups",
  feeds: "RSS Feeds",
  security: "Security & Approvals",
  guardrails: "Money Guardrails",
  risk: "Risk & AI",
  health: "Health",
  local: "Local Data",
  components: "Components",
  danger: "Reset & Removal",
  git: "Git",
  updates: "Updates",
};

export function SettingsShell({
  section,
  tab,
  highlightId,
  initialAnchor,
  onNavigate,
  loading,
  saving,
  toast,
  onReload,
  children,
}: {
  section: SettingsNavId;
  tab?: string;
  highlightId?: string | null;
  initialAnchor?: string;
  onNavigate: (section: SettingsNavId, tab?: string, highlightId?: string) => void;
  loading: boolean;
  saving: boolean;
  toast: SettingsToast | null;
  onReload: () => void;
  children: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const activeItem = SETTINGS_NAV_BY_ID[section] ?? SETTINGS_NAV_ITEMS[0];
  const ActiveIcon = activeItem.icon;

  const trimmed = query.trim();
  const searchResults = useMemo(() => searchSettings(trimmed), [trimmed]);

  useEffect(() => {
    setActiveIdx(0);
  }, [trimmed]);

  // Reset scroll to top on section switch unless jumping to a specific setting.
  useEffect(() => {
    if (highlightId) return;
    scrollRef.current?.scrollTo({ top: 0 });
  }, [section, highlightId]);

  // Smooth-scroll to the targeted setting row after a search jump or deep link.
  useEffect(() => {
    if (!highlightId) return;
    const t = setTimeout(() => {
      const target = rootRef.current?.querySelector(`[data-setting-id="${highlightId}"]`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 120);
    return () => clearTimeout(t);
  }, [highlightId, section, tab]);

  // Restore deep-link `[data-anchor="..."]` scrolling (e.g. #priority, #news-notifications).
  useEffect(() => {
    if (!initialAnchor || loading) return;
    const t = setTimeout(() => {
      rootRef.current?.querySelector(`[data-anchor="${initialAnchor}"]`)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 150);
    return () => clearTimeout(t);
  }, [initialAnchor, loading]);

  // Keep keyboard-selected search result visible in the scrollable rail.
  useEffect(() => {
    if (!trimmed) return;
    rootRef.current
      ?.querySelector(`[data-search-idx="${activeIdx}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, trimmed]);

  // Global modal keyboard shortcuts:
  //   `/` or `Cmd/Ctrl+F` → focus search
  //   `Esc` while searching → clear query first (don't close modal)
  //   `↑/↓` when not typing → cycle rail items
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.key === "/" && !typing) {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key === "Escape" && target === searchRef.current && trimmed) {
        e.preventDefault();
        e.stopPropagation();
        setQuery("");
        return;
      }
      if (!typing && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        const idx = SETTINGS_NAV_ITEMS.findIndex((i) => i.id === section);
        const nextIdx =
          e.key === "ArrowDown"
            ? (idx + 1) % SETTINGS_NAV_ITEMS.length
            : (idx - 1 + SETTINGS_NAV_ITEMS.length) % SETTINGS_NAV_ITEMS.length;
        e.preventDefault();
        const next = SETTINGS_NAV_ITEMS[nextIdx];
        onNavigate(next.id, next.defaultTab);
      }
    };
    const node = rootRef.current;
    node?.addEventListener("keydown", onKey);
    return () => node?.removeEventListener("keydown", onKey);
  }, [section, trimmed, onNavigate]);

  const jumpToMatch = (entry: SettingsSearchEntry) => {
    onNavigate(entry.section, entry.tab, entry.id);
    setQuery("");
    searchRef.current?.blur();
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!trimmed || searchResults.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % searchResults.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + searchResults.length) % searchResults.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      jumpToMatch(searchResults[activeIdx] ?? searchResults[0]);
    }
  };

  const showFloatingToast = loading || saving || Boolean(toast);

  return (
    <div ref={rootRef} className="flex h-full w-full overflow-hidden" tabIndex={-1}>
      {/* Left Navigation Rail — compact 1-line rows, 4 clean groups */}
      <aside className="sidebar-root hidden md:flex w-[244px] shrink-0 flex-col border-r border-border/25 dark:border-white/[0.06] glass-card-strong">
        <div className="flex h-[52px] shrink-0 items-center gap-2.5 px-4 border-b border-border/25 dark:border-white/[0.06]">
          <Cog size={15} className="text-primary shrink-0" />
          <span className="text-[13px] font-semibold tracking-tight text-foreground">
            Settings
          </span>
        </div>

        {/* Search input with `/` hint and clear button */}
        <div className="px-3 pt-3 pb-2 shrink-0">
          <div className="relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/70"
            />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Search settings…"
              aria-label="Search settings"
              className="h-8 w-full rounded-lg border border-border/40 bg-muted/35 dark:border-white/[0.08] dark:bg-white/[0.03] pl-8 pr-7 text-[12px] text-foreground placeholder:text-muted-foreground/70 outline-none transition-colors focus:border-primary/40 focus:bg-muted/60 dark:focus:bg-white/[0.05]"
            />
            {trimmed ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/60 hover:text-foreground cursor-pointer"
              >
                <X size={11} />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border/40 bg-muted/50 dark:border-white/[0.08] dark:bg-white/[0.03] px-1.5 py-0.5 font-mono text-[9px] leading-none text-muted-foreground/70">
                /
              </kbd>
            )}
          </div>
        </div>

        {/* Rail list OR setting-level search results */}
        <nav className="flex-1 overflow-y-auto scrollbar-hide px-2.5 pb-3" aria-label="Settings sections">
          {trimmed ? (
            <div className="space-y-0.5 pt-1">
              {searchResults.length === 0 ? (
                <p className="px-3 py-6 text-center text-[11px] text-muted-foreground">
                  No settings match “{trimmed}”.
                </p>
              ) : (
                searchResults.map((entry, idx) => {
                  const nav = SETTINGS_NAV_BY_ID[entry.section];
                  const Icon = nav?.icon ?? Cog;
                  const active = idx === activeIdx;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      data-search-idx={idx}
                      data-sound="tick"
                      onClick={() => jumpToMatch(entry)}
                      onMouseEnter={() => setActiveIdx(idx)}
                      className={cn(
                        "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer",
                        active
                          ? "bg-white/[0.08] text-foreground"
                          : "text-muted-foreground hover:bg-white/[0.04] hover:text-foreground",
                      )}
                    >
                      <Icon size={13} className={cn("mt-0.5 shrink-0", active && "text-primary")} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] font-medium leading-tight">
                          {entry.title}
                        </span>
                        <span className="block truncate text-[10px] text-muted-foreground/75 mt-0.5">
                          {nav?.label}
                          {entry.tab ? ` › ${TAB_LABELS[entry.tab] ?? entry.tab}` : ""}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <div className="space-y-4 pt-1">
              {SETTINGS_NAV_GROUPS.map((group) => {
                const items = SETTINGS_NAV_ITEMS.filter((i) => i.group === group);
                return (
                  <div key={group} className="space-y-0.5">
                    <p className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/55">
                      {group}
                    </p>
                    {items.map((item) => {
                      const Icon = item.icon;
                      const active = section === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-sound="tick"
                          aria-current={active ? "page" : undefined}
                          onClick={() => onNavigate(item.id, item.defaultTab)}
                          className={cn(
                            "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[12.5px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            active
                              ? "bg-white/[0.08] font-medium text-foreground"
                              : "font-normal text-muted-foreground hover:bg-white/[0.04] hover:text-foreground",
                          )}
                        >
                          <Icon
                            size={14}
                            className={cn(
                              "shrink-0 transition-colors",
                              active ? "text-primary" : "text-muted-foreground/80",
                            )}
                          />
                          <span className="truncate">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </nav>
      </aside>

      {/* Right Content Pane */}
      <div className="relative flex flex-1 flex-col min-w-0 bg-transparent">
        {/* Sticky 52px Pane Header — owns the Close button slot so nothing collides */}
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/25 dark:border-white/[0.06] px-4 md:px-6 glass-card">
          <div className="flex items-center gap-2.5 min-w-0">
            <ActiveIcon size={15} className="text-primary shrink-0" />
            <h2 className="truncate text-[14px] font-semibold tracking-tight text-foreground">
              {activeItem.label}
            </h2>
            <SettingsScopeBadge scope={activeItem.scope} className="hidden sm:inline-flex" />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onReload()}
              title="Reload settings from server"
              aria-label="Reload settings"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <RefreshCcw size={13} className={cn(loading && "animate-spin")} />
            </button>
            <DialogPrimitive.Close
              aria-label="Close settings"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-white/[0.08] hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X size={15} />
            </DialogPrimitive.Close>
          </div>
        </header>

        {/* Scrollable Content */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto scrollbar-hide p-5 md:p-8">
          <div className={cn("mx-auto pb-8", section === "persona" ? "max-w-5xl" : "max-w-4xl")}>
            {/* Mobile: compact search + horizontal section pills */}
            <div className="mb-5 space-y-3 md:hidden">
              <div className="relative">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/70"
                />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                  className="h-9 w-full rounded-lg border border-border/40 bg-muted/35 dark:border-white/[0.08] dark:bg-white/[0.03] pl-8 pr-8 text-[12px] text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary/40"
                />
                {trimmed && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              {trimmed ? (
                <div className="space-y-1 rounded-xl border border-border/30 dark:border-white/[0.08] glass-card p-1.5">
                  {searchResults.length === 0 ? (
                    <p className="px-3 py-3 text-center text-[11px] text-muted-foreground">
                      No settings match “{trimmed}”.
                    </p>
                  ) : (
                    searchResults.map((entry) => {
                      const nav = SETTINGS_NAV_BY_ID[entry.section];
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => jumpToMatch(entry)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] hover:bg-white/[0.06] cursor-pointer"
                        >
                          <span className="truncate font-medium text-foreground">{entry.title}</span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {nav?.label}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : (
                <div className="-mx-5 px-5 overflow-x-auto scrollbar-hide">
                  <div className="flex w-max gap-1.5">
                    {SETTINGS_NAV_ITEMS.map((item) => {
                      const Icon = item.icon;
                      const active = section === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-sound="tick"
                          onClick={() => onNavigate(item.id, item.defaultTab)}
                          className={cn(
                            "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer",
                            active
                              ? "border-primary/35 bg-accent/70 dark:bg-white/[0.08] text-foreground"
                              : "border-border/35 dark:border-white/[0.08] text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <Icon size={12} className={active ? "text-primary" : "text-muted-foreground"} />
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Subtle section subtitle */}
            <p className="mb-5 text-[12px] leading-relaxed text-muted-foreground max-w-xl">
              {activeItem.description}
            </p>

            {children}
          </div>
        </div>

        {/* Transient Floating Status Pill — replaces permanent 52px footer */}
        {showFloatingToast && (
          <div
            role="status"
            aria-live="polite"
            className={cn(
              "pointer-events-auto absolute right-5 bottom-4 z-30 flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[11.5px] font-medium shadow-lg backdrop-blur-md",
              toast?.kind === "error"
                ? "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:bg-rose-950/90 dark:text-rose-200"
                : "border-border/40 bg-popover/95 text-popover-foreground dark:border-white/[0.12]",
            )}
          >
            {loading ? (
              <>
                <Loader2 size={12} className="animate-spin text-primary" />
                <span>Loading settings…</span>
              </>
            ) : toast ? (
              <>
                {toast.kind === "error" ? (
                  <AlertCircle size={12} className="text-rose-400 shrink-0" />
                ) : (
                  <Check size={12} className="text-primary shrink-0" />
                )}
                <span className="max-w-[260px] truncate">{toast.text}</span>
              </>
            ) : (
              <>
                <Loader2 size={12} className="animate-spin text-primary" />
                <span>Saving…</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
