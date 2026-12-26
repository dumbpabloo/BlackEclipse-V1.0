"use client";

// ── Tabbed bodies for Settings › News / Data & Storage / Investor Eye ────────
// These three panes used to be single scrolls that mixed unrelated jobs:
// reading vs. delivery vs. sources (News), local data vs. optional components
// vs. the reset zone (Data), and the feature map vs. its feeds (Investor Eye).
// Each body owns its own tab strip so the Settings shell stays small and the
// panes stay independent.

import dynamic from "@/lib/compat/next-dynamic";
import { useEffect, useState } from "react";
import { Activity, Boxes, Database, Eye as EyeIcon, Globe2, Loader2, Newspaper, Plug, RotateCcw, Trash2, Volume2 } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { TabBar } from "@/components/ui/tab-bar";
import { Panel, SubSection } from "./settings-ui";
import { useOptionalSettingsContext } from "@/components/settings/settings-context";

const PanelFallback = () => (
  <div className="flex items-center justify-center py-16" aria-label="Loading settings section">
    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
  </div>
);

const NewsSettingsPanel = dynamic(() => import("./news-settings-panel").then((m) => m.NewsSettingsPanel), { ssr: false, loading: PanelFallback });
const NewsFeedsPanel = dynamic(() => import("./news-feeds-panel").then((m) => m.NewsFeedsPanel), { ssr: false, loading: PanelFallback });
const ProviderRegistry = dynamic(() => import("./provider-registry-panel").then((m) => m.ProviderRegistry), { ssr: false, loading: PanelFallback });
const FeaturePacksSettings = dynamic(() => import("@/components/settings/feature-packs-settings").then((m) => m.FeaturePacksSettings), { ssr: false, loading: PanelFallback });
const SetupDangerZone = dynamic(() => import("./setup-danger-zone").then((m) => m.SetupDangerZone), { ssr: false, loading: PanelFallback });
const InvestorEyeFeatureMap = dynamic(() => import("./provider-registry-panel").then((m) => m.InvestorEyeFeatureMap), { ssr: false, loading: PanelFallback });
const InvestorEyeSources = dynamic(() => import("./provider-registry-panel").then((m) => m.InvestorEyeSources), { ssr: false, loading: PanelFallback });
const InvestorEyeKeyProviders = dynamic(() => import("./provider-registry-panel").then((m) => m.InvestorEyeKeyProviders), { ssr: false, loading: PanelFallback });

export type NewsHubTab = "reading" | "alerts" | "feeds" | "providers";

export function NewsHubSection({
  feeds,
  saving,
  onSaveFeeds,
  initialTab = "reading",
}: {
  feeds: Array<{ id: string; url: string; source: string; enabled: boolean }>;
  saving: boolean;
  onSaveFeeds: (feeds: Array<{ id: string; url: string; source: string; enabled: boolean }>) => void;
  initialTab?: NewsHubTab;
}) {
  const ctx = useOptionalSettingsContext();
  const [tab, setTab] = useState<NewsHubTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, ctx?.navNonce]);
  return (
    <>
      <TabBar
        items={[
          { id: "reading", label: "Reading", icon: Newspaper },
          { id: "alerts", label: "Alerts & pop-ups", icon: Volume2 },
          { id: "feeds", label: "RSS feeds", icon: Globe2 },
          { id: "providers", label: "Providers", icon: Plug },
        ]}
        activeId={tab}
        onChange={(id) => setTab(id as NewsHubTab)}
        variant="subtle"
        wrap
      />
      {tab === "reading" && <NewsSettingsPanel pane="reading" />}
      {tab === "alerts" && <NewsSettingsPanel pane="alerts" />}
      {tab === "feeds" && (
        <NewsFeedsPanel feeds={feeds} saving={saving} onSave={onSaveFeeds} />
      )}
      {tab === "providers" && <ProviderRegistry home="news" title="News providers" />}
    </>
  );
}

export type DataHubTab = "local" | "components" | "danger";

export function DataHubSection({
  onClear,
  initialTab = "local",
}: {
  onClear: (keys: string[], label: string) => Promise<void>;
  initialTab?: DataHubTab;
}) {
  const [tab, setTab] = useState<DataHubTab>(initialTab);
  return (
    <>
      <TabBar
        items={[
          { id: "local", label: "Local data", icon: Database },
          { id: "components", label: "Components", icon: Boxes },
          { id: "danger", label: "Reset & removal", icon: Trash2 },
        ]}
        activeId={tab}
        onChange={(id) => setTab(id as DataHubTab)}
        variant="subtle"
        wrap
      />

      {tab === "local" && (
        <Panel className="p-5 md:p-6">
          <div className="grid gap-2 sm:grid-cols-2">
            <Button variant="outline" size="sm" className="cursor-pointer justify-start rounded-xl" onClick={() => void onClear(["chats_guest"], "all chats")}>
              <Trash2 className="w-4 h-4 mr-1" /> Clear Chats
            </Button>
            <Button variant="outline" size="sm" className="cursor-pointer justify-start rounded-xl" onClick={() => void onClear(["watchlist_guest"], "your watchlist")}>
              <Trash2 className="w-4 h-4 mr-1" /> Clear Watchlist
            </Button>
            <Button variant="outline" size="sm" className="cursor-pointer justify-start rounded-xl" onClick={() => void onClear(["portfolio_tx_guest", "portfolio_alerts_guest"], "your portfolio")}>
              <Trash2 className="w-4 h-4 mr-1" /> Clear Portfolio
            </Button>
            <Button variant="outline" size="sm" className="cursor-pointer justify-start rounded-xl text-rose-400 hover:text-rose-300 hover:border-rose-500/40 hover:bg-rose-500/10" onClick={() => void onClear(["chats_guest", "watchlist_guest", "portfolio_tx_guest", "portfolio_alerts_guest"], "all local data")}>
              <RotateCcw className="w-4 h-4 mr-1" /> Reset All Local Data
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground mt-4 flex items-center gap-1.5">
            Cleared data is removed from this browser only.
          </p>
        </Panel>
      )}

      {tab === "components" && <FeaturePacksSettings />}
      {tab === "danger" && <SetupDangerZone />}
    </>
  );
}

export type InvestorEyeHubTab = "overview" | "sources" | "maritime";

export function InvestorEyeHubSection({
  initialTab = "overview",
}: {
  initialTab?: InvestorEyeHubTab;
}) {
  const ctx = useOptionalSettingsContext();
  const [tab, setTab] = useState<InvestorEyeHubTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, ctx?.navNonce]);
  return (
    <>
      <TabBar
        items={[
          { id: "overview", label: "Feature map", icon: EyeIcon },
          { id: "sources", label: "Event sources", icon: Plug },
          { id: "maritime", label: "Maritime", icon: Activity },
        ]}
        activeId={tab}
        onChange={(id) => setTab(id as InvestorEyeHubTab)}
        variant="subtle"
        wrap
      />

      {tab === "overview" && (
        <SubSection
          icon={EyeIcon}
          title="What powers each feature"
          description="Which provider backs each Investor Eye capability, and whether it is ready. Tap a chip to jump to its home section."
        >
          <InvestorEyeFeatureMap />
        </SubSection>
      )}

      {tab === "sources" && (
        <SubSection
          icon={Plug}
          title="Event sources"
          description="The keyless world-state feeds behind the map — no configuration required."
        >
          <InvestorEyeSources />
        </SubSection>
      )}

      {tab === "maritime" && (
        <SubSection
          icon={Plug}
          title="Live vessel positions (optional)"
          description="AISStream adds a short live AIS sample near the tracked chokepoints. Add a free key here; it is stored in the encrypted vault and used only by the Investor Eye maritime layer."
        >
          <InvestorEyeKeyProviders />
        </SubSection>
      )}
    </>
  );
}
