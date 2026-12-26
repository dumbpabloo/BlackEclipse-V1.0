"use client";

// ── Market Data Section ────────────────────────────────────────────────────
// Extracted from `settings.tsx` so the shell stays small. Uses canonical
// SettingsSection / SettingsRow primitives and persists market visibility
// selections locally so toggling a market is never silently lost on close.

import dynamic from "@/lib/compat/next-dynamic";
import { useEffect, useState } from "react";
import { Activity, Boxes, Check, Database, Globe2, Plug } from "@/lib/icons";
import { TabBar } from "@/components/ui/tab-bar";
import { cn } from "@/lib/utils";
import {
  SettingsEmptyState,
  SettingsRow,
  SettingsSection,
  SettingsSkeleton,
} from "./primitives";
import { useOptionalSettingsContext } from "./settings-context";

const fallback = () => <SettingsSkeleton rows={4} />;

const ProviderRegistry = dynamic(() => import("@/components/screens/provider-registry-panel").then((m) => m.ProviderRegistry), { ssr: false, loading: fallback });
const FinancialDataConsole = dynamic(() => import("@/components/screens/financial-data-console").then((m) => m.FinancialDataConsole), { ssr: false, loading: fallback });
const SearchRetrievalSettings = dynamic(() => import("@/components/screens/search-retrieval-settings").then((m) => m.SearchRetrievalSettings), { ssr: false, loading: fallback });
const DataSourcesPanel = dynamic(() => import("@/components/screens/data-sources-panel").then((m) => m.DataSourcesPanel), { ssr: false, loading: fallback });
const ChartsDataConnectionsPanel = dynamic(() => import("@/components/screens/charts-data-connections").then((m) => m.ChartsDataConnectionsPanel), { ssr: false, loading: fallback });

export interface MarketInfoRow {
  id: string;
  country: string;
  exchange: string;
  timezone: string;
  isCrypto: boolean;
  enabled: boolean;
  assetCount: number;
  pricedCount: number;
}

const SELECTED_MARKETS_KEY = "be:selected-markets";

function loadSavedMarkets(fallbackIds: string[]): string[] {
  if (typeof window === "undefined") return fallbackIds;
  try {
    const raw = window.localStorage.getItem(SELECTED_MARKETS_KEY);
    if (!raw) return fallbackIds;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((x) => typeof x === "string")
      ? parsed
      : fallbackIds;
  } catch {
    return fallbackIds;
  }
}

export function MarketDataSection({
  markets,
  marketsLoading,
  initialTab = "coverage",
  onPersisted,
}: {
  markets: MarketInfoRow[];
  marketsLoading: boolean;
  initialTab?: string;
  onPersisted?: (msg: string) => void;
}) {
  const ctx = useOptionalSettingsContext();
  const validTabs = new Set(["coverage", "providers", "routing", "sources", "orderflow"]);
  const [tab, setTab] = useState(validTabs.has(initialTab) ? initialTab : "coverage");
  const [selected, setSelected] = useState<string[]>(() => {
    const enabled = markets.filter((m) => m.enabled).map((m) => m.id);
    return loadSavedMarkets(enabled.length > 0 ? enabled : ["US"]);
  });

  useEffect(() => {
    if (validTabs.has(initialTab)) setTab(initialTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab, ctx?.navNonce]);

  useEffect(() => {
    if (markets.length === 0) return;
    if (typeof window !== "undefined" && window.localStorage.getItem(SELECTED_MARKETS_KEY) !== null) {
      return;
    }
    const enabled = markets.filter((m) => m.enabled).map((m) => m.id);
    if (enabled.length > 0) setSelected(enabled);
  }, [markets]);

  const toggleMarket = (id: string) => {
    setSelected((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        window.localStorage.setItem(SELECTED_MARKETS_KEY, JSON.stringify(next));
        onPersisted?.("Saved market visibility");
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  return (
    <div className="space-y-5">
      <TabBar
        items={[
          { id: "coverage", label: "Coverage", icon: Globe2 },
          { id: "providers", label: "Providers", icon: Plug },
          { id: "routing", label: "Routing", icon: Activity },
          { id: "sources", label: "Custom sources", icon: Database },
          { id: "orderflow", label: "Charts & Orderflow", icon: Activity },
        ]}
        activeId={tab}
        onChange={setTab}
        variant="subtle"
        wrap
        className="mb-0"
      />

      {tab === "coverage" && (
        markets.length === 0 ? (
          <SettingsEmptyState
            icon={Boxes}
            title={marketsLoading ? "Loading markets from JDDS…" : "No markets found in JDDS yet"}
            description={
              marketsLoading
                ? "Fetching loaded exchanges and asset counts."
                : "Import or scrape market data to populate the database."
            }
          />
        ) : (
          <SettingsSection
            title="Markets & Exchanges"
            icon={Globe2}
            scope="device"
            data-setting-id="market.coverage"
            description="Toggle which markets loaded in JDDS appear across Market Discover, charts, and search."
          >
            {markets.map((m) => {
              const active = selected.includes(m.id);
              return (
                <SettingsRow
                  key={m.id}
                  title={
                    <span className="inline-flex items-center gap-2">
                      {m.country}
                      {m.isCrypto && (
                        <span className="rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          Crypto
                        </span>
                      )}
                    </span>
                  }
                  description={
                    <span className="font-mono text-[10px]">
                      {m.exchange} · {m.assetCount} assets · {m.pricedCount} priced
                    </span>
                  }
                >
                  <button
                    type="button"
                    onClick={() => toggleMarket(m.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                      active
                        ? "border-primary/35 bg-primary/10 text-foreground"
                        : "border-white/[0.1] bg-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {active && <Check size={12} className="text-primary" />}
                    {active ? "Showing" : "Hidden"}
                  </button>
                </SettingsRow>
              );
            })}
          </SettingsSection>
        )
      )}

      {tab === "providers" && (
        <div className="space-y-6">
          <div data-setting-id="market.providers">
            <ProviderRegistry home="market" title="Market Discover providers" />
          </div>
          <FinancialDataConsole />
        </div>
      )}

      {tab === "routing" && (
        <div className="space-y-6" data-setting-id="market.routing">
          <SettingsSection
            title="Price-source priority & fallback"
            icon={Activity}
            scope="workspace"
            data-anchor="priority"
          >
            <div className="px-5 py-4 text-[11px] leading-relaxed text-muted-foreground">
              JDDS serves stored prices first, then the built-in scraper chain escalates automatically:
              TradingView scanner → HTTP/scraper → Playwright browser → optional yfinance bridge.
              Configure keys for alternative sources on the Providers tab to widen coverage and rate limits.
            </div>
          </SettingsSection>
          <SearchRetrievalSettings />
        </div>
      )}

      {tab === "sources" && (
        <div data-setting-id="market.sources">
          <DataSourcesPanel />
        </div>
      )}

      {tab === "orderflow" && (
        <div data-setting-id="market.orderflow">
          <ChartsDataConnectionsPanel />
        </div>
      )}
    </div>
  );
}
