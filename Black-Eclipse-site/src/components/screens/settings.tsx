"use client";

// ── Settings Orchestrator ──────────────────────────────────────────────────
// Thin state + data container over `SettingsShell` (T3Code layout × IMPRINT
// frosted glass). Navigation, search, sticky header, close slot, and floating
// save toast live in `src/components/settings/settings-shell.tsx`; paired
// sections live in `src/components/settings/hub-sections.tsx`.

import dynamic from "@/lib/compat/next-dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { confirmDialog } from "@/lib/ui/confirm-dialog";
import { notifyLlmConfigChanged } from "@/lib/agent/llm-config-events";
import { useModelCatalog } from "@/lib/agent/model-catalog";
import { getUserMarket, setUserMarket } from "@/lib/user-market";
import { sound } from "@/lib/sounds";
import { DEFAULT_GENERAL_PREFS, loadGeneralPrefs, type GeneralPrefs } from "@/lib/general-prefs";
import { getSettingsSnapshot, saveSettingsSnapshot } from "@/lib/settings-cache";
import { resolveSettingsRoute, type SettingsNavId } from "@/lib/settings/nav-config";
import { SettingsProvider, type SettingsToast } from "@/components/settings/settings-context";
import { SettingsShell } from "@/components/settings/settings-shell";
import { SettingsSkeleton } from "@/components/settings/primitives";
import { MarketDataSection, type MarketInfoRow } from "@/components/settings/market-data-section";
import {
  AudioVoiceHub,
  McpConnectionsHub,
  PersonaAgentsHub,
  SecurityRiskHub,
  SystemDataHub,
} from "@/components/settings/hub-sections";

// ── Code-split panes (streamed behind geometry-matched SettingsSkeleton) ───
const fallback = () => <SettingsSkeleton rows={4} />;

const GeneralSettingsPanel = dynamic(() => import("./general-settings").then((m) => m.GeneralSettingsPanel), { ssr: false, loading: fallback });
const CustomizationSettingsPanel = dynamic(() => import("./customization-settings").then((m) => m.CustomizationSettingsPanel), { ssr: false, loading: fallback });
const SidebarSettingsPanel = dynamic(() => import("./sidebar-settings").then((m) => m.SidebarSettingsPanel), { ssr: false, loading: fallback });
const AIProviderSettings = dynamic(() => import("./ai-provider-settings").then((m) => m.AIProviderSettings), { ssr: false, loading: fallback });
const AnalyticsSettingsPanel = dynamic(() => import("./analytics-settings").then((m) => m.AnalyticsSettingsPanel), { ssr: false, loading: fallback });
const AlertNotificationsPanel = dynamic(() => import("./alert-notifications-settings").then((m) => m.AlertNotificationsPanel), { ssr: false, loading: fallback });
const TradingSettingsPanel = dynamic(() => import("./trading-settings").then((m) => m.TradingSettingsPanel), { ssr: false, loading: fallback });
const ProviderRegistry = dynamic(() => import("./provider-registry-panel").then((m) => m.ProviderRegistry), { ssr: false, loading: fallback });
const NewsHubSection = dynamic(() => import("./settings-hub-sections").then((m) => m.NewsHubSection), { ssr: false, loading: fallback });
const InvestorEyeHubSection = dynamic(() => import("./settings-hub-sections").then((m) => m.InvestorEyeHubSection), { ssr: false, loading: fallback });

// ── Shared Types (kept exported for existing callers) ──────────────────────
type LLMProviderName =
  | "auto" | "mock"
  | "openai" | "anthropic" | "google" | "mistral" | "groq"
  | "ollama" | "ollama-cloud" | "lmstudio" | "deepseek" | "xai"
  | "openrouter" | "opencode" | "opencode-go"
  | "together" | "perplexity" | "fireworks" | "custom";

export interface LLMConfig {
  provider: LLMProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
  connectionId?: string;
  hasApiKey?: boolean;
  contextWindow?: number | null;
  temperature?: number | null;
  apiStyle?: "chat" | "responses";
  maxTokens?: number | null;
  reasoningEffort?: "low" | "medium" | "high" | "very_high" | null;
  codingModel?: string | null;
}

export interface PrivacyStatus {
  localModelsOnly: boolean;
  mode: "off" | "local-models";
  source: "setting" | "environment" | "default";
  envDefault: "off" | "local-models";
}

interface NewsFeed {
  id: string;
  url: string;
  source: string;
  enabled: boolean;
}

interface AppPreferences {
  defaultMarket: string;
  refreshMs: number;
}

interface IntegrationStatus {
  llm: { provider: string; model: string; configured: boolean };
  yahoo: boolean;
  fred: boolean;
  bea: boolean;
  bls: boolean;
  tradingEconomics: boolean;
  akshare: boolean;
  database: boolean;
  envFlags: Record<string, boolean>;
}

interface SettingsSnapshot {
  llm: LLMConfig;
  feeds: NewsFeed[];
  prefs: AppPreferences;
  integrations: IntegrationStatus | null;
  markets: MarketInfoRow[];
}

export type SectionId =
  | "general" | "appearance" | "audio" | "persona" | "sound" | "voice" | "ai" | "agents"
  | "investor-eye" | "economics" | "market" | "news" | "analytics" | "sidebar"
  | "alerts" | "data" | "git" | "mcp" | "system" | "security"
  | "money-guardrails" | "connections" | "trading" | "risk" | "updates";

export const SETTINGS_SECTIONS: readonly SectionId[] = [
  "general", "appearance", "audio", "persona", "sound", "voice", "ai", "agents",
  "investor-eye", "economics", "market", "news", "analytics", "sidebar",
  "alerts", "data", "git", "mcp", "system", "security",
  "money-guardrails", "connections", "trading", "risk", "updates",
] as const;

let marketsCache: MarketInfoRow[] | null = null;

const DEFAULT_LLM: LLMConfig = {
  provider: "auto",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  contextWindow: undefined,
};
const DEFAULT_PREFS: AppPreferences = { defaultMarket: "US", refreshMs: 15000 };

function readCachedSnapshot(): SettingsSnapshot | null {
  const cached = getSettingsSnapshot();
  if (!cached) return null;
  const llm = cached.llm as LLMConfig | undefined;
  const feeds = cached.newsFeeds as NewsFeed[] | undefined;
  const prefs = cached.preferences as AppPreferences | undefined;
  const integrations = cached.integrations as IntegrationStatus | null | undefined;
  if (!llm && !feeds && !prefs && !integrations) return null;
  return {
    llm: llm ? { ...llm, apiKey: "" } : DEFAULT_LLM,
    feeds: feeds ?? [],
    prefs: prefs ?? DEFAULT_PREFS,
    integrations: integrations ?? null,
    markets: marketsCache ?? [],
  };
}

let settingsCache: SettingsSnapshot | null = readCachedSnapshot();

/** Owns the model-catalog hook so the Python probe only runs on AI & Models. */
function AIConnectionSettings({
  llm,
  updateLlm,
  privacy,
  onPrivacyChange,
}: {
  llm: LLMConfig;
  updateLlm: (patch: Partial<LLMConfig>, debounce?: number) => void;
  privacy: PrivacyStatus;
  onPrivacyChange: (localModelsOnly: boolean) => Promise<boolean>;
}) {
  const modelCatalog = useModelCatalog();
  return (
    <AIProviderSettings
      llm={llm}
      updateLlm={updateLlm}
      modelCatalog={modelCatalog}
      privacy={privacy}
      onPrivacyChange={onPrivacyChange}
    />
  );
}

export function Settings({
  initialSection,
  initialAnchor,
}: {
  initialSection?: SectionId;
  initialAnchor?: string;
} = {}) {
  const initialRoute = resolveSettingsRoute(initialSection, initialAnchor);
  const [section, setSection] = useState<SettingsNavId>(initialRoute.section);
  const [tab, setTab] = useState<string | undefined>(initialRoute.tab);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [navNonce, setNavNonce] = useState(0);

  const [loading, setLoading] = useState(() => !settingsCache);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<SettingsToast | null>(null);

  const [llm, setLlm] = useState<LLMConfig>(settingsCache?.llm ?? DEFAULT_LLM);
  const [feeds, setFeeds] = useState<NewsFeed[]>(settingsCache?.feeds ?? []);
  const [prefs, setPrefs] = useState<AppPreferences>(settingsCache?.prefs ?? DEFAULT_PREFS);
  const [general, setGeneral] = useState<GeneralPrefs>(DEFAULT_GENERAL_PREFS);
  const [markets, setMarkets] = useState<MarketInfoRow[]>(settingsCache?.markets ?? marketsCache ?? []);
  const [marketsLoading, setMarketsLoading] = useState(
    () => (settingsCache?.markets ?? marketsCache ?? []).length === 0,
  );
  const [integrations, setIntegrations] = useState<IntegrationStatus | null>(
    settingsCache?.integrations ?? null,
  );
  const [privacy, setPrivacy] = useState<PrivacyStatus>({
    localModelsOnly: false,
    mode: "off",
    source: "default",
    envDefault: "off",
  });

  useEffect(() => {
    setGeneral(loadGeneralPrefs());
  }, []);

  const applySettings = (s: {
    llm?: LLMConfig;
    newsFeeds?: NewsFeed[];
    preferences?: AppPreferences;
    integrations?: IntegrationStatus;
    privacy?: PrivacyStatus;
  }) => {
    if (s.llm) setLlm({ ...s.llm, apiKey: "" });
    if (s.privacy) setPrivacy(s.privacy);
    if (s.newsFeeds) setFeeds(s.newsFeeds);
    if (s.preferences) {
      setPrefs(s.preferences);
      if (s.preferences.defaultMarket && !getUserMarket()) {
        setUserMarket(s.preferences.defaultMarket);
      }
    }
    if (s.integrations) setIntegrations(s.integrations);
    settingsCache = {
      llm: s.llm ? { ...s.llm, apiKey: "" } : settingsCache?.llm ?? DEFAULT_LLM,
      feeds: s.newsFeeds ?? settingsCache?.feeds ?? [],
      prefs: s.preferences ?? settingsCache?.prefs ?? DEFAULT_PREFS,
      integrations: s.integrations ?? settingsCache?.integrations ?? null,
      markets: marketsCache ?? settingsCache?.markets ?? [],
    };
    saveSettingsSnapshot({
      llm: settingsCache.llm,
      newsFeeds: settingsCache.feeds,
      preferences: settingsCache.prefs,
      integrations: settingsCache.integrations,
    });
  };

  const fetchAll = async () => {
    if (!settingsCache) setLoading(true);
    try {
      const s = await fetch("/api/settings").then((r) => r.json());
      applySettings(s);
    } catch {
      setToast({ kind: "error", text: "Failed to load settings. Is the server running?" });
    } finally {
      setLoading(false);
    }
    setMarketsLoading((marketsCache ?? []).length === 0);
    void fetch("/api/markets")
      .then((r) => r.json())
      .then((m) => {
        if (Array.isArray(m.markets)) {
          setMarkets(m.markets);
          marketsCache = m.markets;
          if (settingsCache) settingsCache.markets = m.markets;
        }
      })
      .catch(() => {})
      .finally(() => setMarketsLoading(false));
  };

  useEffect(() => {
    void fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = useCallback(async (body: Record<string, unknown>): Promise<boolean> => {
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setToast({ kind: "error", text: data.error || "Failed to save" });
        sound.error();
        return false;
      }
      if (data.llm) setLlm({ ...data.llm, apiKey: "" });
      if (data.privacy) setPrivacy(data.privacy as PrivacyStatus);
      if (Array.isArray(data.newsFeeds)) setFeeds(data.newsFeeds);
      if (data.preferences) setPrefs(data.preferences);
      if (body.llm) notifyLlmConfigChanged();
      if (settingsCache) {
        if (data.llm) settingsCache.llm = { ...data.llm, apiKey: "" };
        if (Array.isArray(data.newsFeeds)) settingsCache.feeds = data.newsFeeds;
        if (data.preferences) settingsCache.prefs = data.preferences;
      }
      saveSettingsSnapshot({
        ...(data.llm ? { llm: { ...data.llm, apiKey: "" } } : {}),
        ...(Array.isArray(data.newsFeeds) ? { newsFeeds: data.newsFeeds } : {}),
        ...(data.preferences ? { preferences: data.preferences } : {}),
      });
      setToast({ kind: "ok", text: "Saved" });
      sound.success();
      return true;
    } catch {
      setToast({ kind: "error", text: "Failed to save" });
      sound.error();
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuePrefs = useCallback(
    (next: AppPreferences) => {
      if (persistTimer.current) clearTimeout(persistTimer.current);
      persistTimer.current = setTimeout(() => void persist({ preferences: next }), 500);
    },
    [persist],
  );
  useEffect(() => () => {
    if (persistTimer.current) clearTimeout(persistTimer.current);
  }, []);

  const updatePrefs = (patch: Partial<AppPreferences>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      queuePrefs(next);
      return next;
    });
  };

  const llmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (llmTimer.current) clearTimeout(llmTimer.current);
  }, []);
  const updateLlm = (patch: Partial<LLMConfig>, debounce = 600) => {
    setLlm((p) => {
      const next = { ...p, ...patch };
      const connectionChanged = next.provider !== p.provider || next.model !== p.model;
      if (llmTimer.current) clearTimeout(llmTimer.current);
      llmTimer.current = setTimeout(() => {
        void persist({ llm: next }).then((saved) => {
          if (!saved) {
            setLlm((current) => (current === next ? p : current));
          } else if (connectionChanged) {
            notifyLlmConfigChanged({ resetChoice: true });
          }
        });
      }, debounce);
      return next;
    });
  };

  const updatePrivacy = (localModelsOnly: boolean) => persist({ privacy: { localModelsOnly } });

  useEffect(() => {
    if (!toast || toast.kind === "error") return;
    const t = setTimeout(() => setToast(null), 2000);
    return () => clearTimeout(t);
  }, [toast]);

  // Clear highlight flash shortly after scrolling into view.
  useEffect(() => {
    if (!highlightId) return;
    const t = setTimeout(() => setHighlightId(null), 2200);
    return () => clearTimeout(t);
  }, [highlightId]);

  const navigateTo = useCallback((nextSection: SettingsNavId, nextTab?: string, nextHighlightId?: string) => {
    setSection(nextSection);
    setTab(nextTab);
    setHighlightId(nextHighlightId ?? null);
    setNavNonce((n) => n + 1);
  }, []);

  const clearStorage = async (keys: string[], label: string) => {
    if (general.confirmDestructive && typeof window !== "undefined") {
      const ok = await confirmDialog({
        title: `Clear ${label}?`,
        description: "This only affects this device and cannot be undone.",
        tone: "danger",
      });
      if (!ok) return;
    }
    keys.forEach((k) => localStorage.removeItem(k));
    setToast({ kind: "ok", text: `Cleared ${keys.length} local item${keys.length > 1 ? "s" : ""}.` });
  };

  const ctxValue = useMemo(
    () => ({
      section,
      tab,
      highlightId,
      navNonce,
      navigateTo,
      setTab,
      saving,
      loading,
      toast,
    }),
    [section, tab, highlightId, navNonce, navigateTo, saving, loading, toast],
  );

  return (
    <SettingsProvider value={ctxValue}>
      <SettingsShell
        section={section}
        tab={tab}
        highlightId={highlightId}
        initialAnchor={initialAnchor}
        onNavigate={navigateTo}
        loading={loading}
        saving={saving}
        toast={toast}
        onReload={() => {
          setToast(null);
          void fetchAll();
        }}
      >
        {section === "general" && (
          <GeneralSettingsPanel
            markets={markets}
            prefs={prefs}
            onPrefsChange={updatePrefs}
            onGeneralChange={setGeneral}
          />
        )}

        {section === "appearance" && (
          <CustomizationSettingsPanel initialTab={tab} />
        )}

        {section === "audio" && (
          <AudioVoiceHub initialTab={tab} />
        )}

        {section === "sidebar" && <SidebarSettingsPanel />}

        {section === "ai" && (
          <AIConnectionSettings
            llm={llm}
            updateLlm={updateLlm}
            privacy={privacy}
            onPrivacyChange={updatePrivacy}
          />
        )}

        {section === "persona" && (
          <PersonaAgentsHub initialTab={tab} />
        )}

        {section === "mcp" && (
          <McpConnectionsHub initialTab={tab} />
        )}

        {section === "analytics" && <AnalyticsSettingsPanel />}

        {section === "market" && (
          <MarketDataSection
            markets={markets}
            marketsLoading={marketsLoading}
            initialTab={tab}
            onPersisted={(text) => setToast({ kind: "ok", text })}
          />
        )}

        {section === "investor-eye" && (
          <InvestorEyeHubSection initialTab={tab as "overview" | "sources" | "maritime" | undefined} />
        )}

        {section === "economics" && (
          <ProviderRegistry home="economics" title="Economics & macro providers" />
        )}

        {section === "news" && (
          <NewsHubSection
            feeds={feeds}
            saving={saving}
            onSaveFeeds={(next) => {
              setFeeds(next);
              void persist({ newsFeeds: next });
            }}
            initialTab={tab as "reading" | "alerts" | "feeds" | "providers" | undefined}
          />
        )}

        {section === "security" && (
          <SecurityRiskHub initialTab={tab} />
        )}

        {section === "trading" && <TradingSettingsPanel />}

        {section === "alerts" && <AlertNotificationsPanel />}

        {section === "system" && (
          <SystemDataHub
            initialTab={tab}
            integrations={integrations}
            enabledFeedCount={feeds.filter((f) => f.enabled).length}
            onClear={clearStorage}
          />
        )}
      </SettingsShell>
    </SettingsProvider>
  );
}
