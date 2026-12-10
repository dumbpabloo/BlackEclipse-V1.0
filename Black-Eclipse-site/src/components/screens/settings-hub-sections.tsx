"use client";

// ── Tabbed bodies for Settings › News / Data & Storage / Investor Eye ────────
// These three panes used to be single scrolls that mixed unrelated jobs:
// reading vs. delivery vs. sources (News), local data vs. optional components
// vs. the reset zone (Data), and the feature map vs. its feeds (Investor Eye).
// Each body owns its own tab strip so the Settings shell stays small and the
// panes stay independent.

import dynamic from "next/dynamic";
import { useState } from "react";
import { Globe2, Loader2, Newspaper, Plug, Volume2 } from "@/lib/icons";
import { TabBar } from "@/components/ui/tab-bar";

const PanelFallback = () => (
  <div className="flex items-center justify-center py-16" aria-label="Loading settings section">
    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
  </div>
);

const NewsSettingsPanel = dynamic(() => import("./news-settings-panel").then((m) => m.NewsSettingsPanel), { ssr: false, loading: PanelFallback });
const NewsFeedsPanel = dynamic(() => import("./news-feeds-panel").then((m) => m.NewsFeedsPanel), { ssr: false, loading: PanelFallback });
const ProviderRegistry = dynamic(() => import("./provider-registry-panel").then((m) => m.ProviderRegistry), { ssr: false, loading: PanelFallback });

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
  const [tab, setTab] = useState<NewsHubTab>(initialTab);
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
