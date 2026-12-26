"use client";

// ── Consolidated Tabbed Hubs ────────────────────────────────────────────────
// Keeps the Settings rail compact (16 items instead of 23) by grouping paired
// domains behind a clean subtle TabBar. Each sub-panel remains code-split via
// `dynamic()` so inactive tabs never add load cost.

import dynamic from "@/lib/compat/next-dynamic";
import { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  Boxes,
  ChatsCircle,
  Cpu,
  Database,
  Download,
  GitBranch,
  Mic,
  Plug,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UsersThree,
  Volume2,
  Wallet,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { TabBar } from "@/components/ui/tab-bar";
import { SettingsRow, SettingsSection, SettingsSkeleton } from "./primitives";
import { useOptionalSettingsContext } from "./settings-context";

const fallback = () => <SettingsSkeleton rows={4} />;

const SoundSettingsPanel = dynamic(() => import("@/components/screens/sound-settings").then((m) => m.SoundSettingsPanel), { ssr: false, loading: fallback });
const VoiceSettingsPanel = dynamic(() => import("@/components/screens/voice-settings").then((m) => m.VoiceSettingsPanel), { ssr: false, loading: fallback });
const PersonaSettingsPanel = dynamic(() => import("@/components/settings/personas-settings").then((m) => m.PersonaSettingsPanel), { ssr: false, loading: fallback });
const AgentsSettingsPanel = dynamic(() => import("@/components/settings/agents-settings").then((m) => m.AgentsSettingsPanel), { ssr: false, loading: fallback });
const MCPSettingsPanel = dynamic(() => import("@/components/screens/mcp-settings").then((m) => m.MCPSettingsPanel), { ssr: false, loading: fallback });
const ConnectionsSettingsPanel = dynamic(() => import("@/components/screens/connections-settings").then((m) => m.ConnectionsSettingsPanel), { ssr: false, loading: fallback });
const SecuritySettingsPanel = dynamic(() => import("@/components/screens/security-settings").then((m) => m.SecuritySettingsPanel), { ssr: false, loading: fallback });
const MoneyGuardrailsSettings = dynamic(() => import("@/components/screens/money-guardrails-settings").then((m) => m.MoneyGuardrailsSettings), { ssr: false, loading: fallback });
const RiskAiSettingsPanel = dynamic(() => import("@/components/screens/risk-ai-settings").then((m) => m.RiskAiSettingsPanel), { ssr: false, loading: fallback });
const GitPanel = dynamic(() => import("@/components/screens/git-panel").then((m) => m.GitPanel), { ssr: false, loading: fallback });
const UpdatesSettingsPanel = dynamic(() => import("@/components/screens/updates-settings").then((m) => m.UpdatesSettingsPanel), { ssr: false, loading: fallback });
const FeaturePacksSettings = dynamic(() => import("@/components/settings/feature-packs-settings").then((m) => m.FeaturePacksSettings), { ssr: false, loading: fallback });
const SetupDangerZone = dynamic(() => import("@/components/screens/setup-danger-zone").then((m) => m.SetupDangerZone), { ssr: false, loading: fallback });

export function AudioVoiceHub({ initialTab = "sound" }: { initialTab?: string }) {
  const ctx = useOptionalSettingsContext();
  const [tab, setTab] = useState(initialTab === "voice" ? "voice" : "sound");
  useEffect(() => {
    if (initialTab === "sound" || initialTab === "voice") setTab(initialTab);
  }, [initialTab, ctx?.navNonce]);

  return (
    <div className="space-y-5">
      <TabBar
        items={[
          { id: "sound", label: "UI Sounds", icon: Volume2 },
          { id: "voice", label: "Voice & Dictation", icon: Mic },
        ]}
        activeId={tab}
        onChange={setTab}
        variant="subtle"
        className="mb-0"
      />
      {tab === "sound" && <SoundSettingsPanel />}
      {tab === "voice" && <VoiceSettingsPanel />}
    </div>
  );
}

export function PersonaAgentsHub({ initialTab = "persona" }: { initialTab?: string }) {
  const ctx = useOptionalSettingsContext();
  const [tab, setTab] = useState(initialTab === "agents" ? "agents" : "persona");
  useEffect(() => {
    if (initialTab === "persona" || initialTab === "agents") setTab(initialTab);
  }, [initialTab, ctx?.navNonce]);

  return (
    <div className="space-y-5">
      <TabBar
        items={[
          { id: "persona", label: "Persona", icon: UsersThree },
          { id: "agents", label: "Agent Presets", icon: Bot },
        ]}
        activeId={tab}
        onChange={setTab}
        variant="subtle"
        className="mb-0"
      />
      {tab === "persona" && <PersonaSettingsPanel />}
      {tab === "agents" && <AgentsSettingsPanel />}
    </div>
  );
}

export function McpConnectionsHub({ initialTab = "mcp" }: { initialTab?: string }) {
  const ctx = useOptionalSettingsContext();
  const [tab, setTab] = useState(initialTab === "connections" ? "connections" : "mcp");
  useEffect(() => {
    if (initialTab === "mcp" || initialTab === "connections") setTab(initialTab);
  }, [initialTab, ctx?.navNonce]);

  return (
    <div className="space-y-5">
      <TabBar
        items={[
          { id: "mcp", label: "MCP Servers", icon: Plug },
          { id: "connections", label: "Remote Channels", icon: ChatsCircle },
        ]}
        activeId={tab}
        onChange={setTab}
        variant="subtle"
        className="mb-0"
      />
      {tab === "mcp" && <MCPSettingsPanel />}
      {tab === "connections" && <ConnectionsSettingsPanel />}
    </div>
  );
}

export function SecurityRiskHub({ initialTab = "security" }: { initialTab?: string }) {
  const ctx = useOptionalSettingsContext();
  const valid = new Set(["security", "guardrails", "risk"]);
  const [tab, setTab] = useState(valid.has(initialTab) ? initialTab : "security");
  useEffect(() => {
    if (valid.has(initialTab)) setTab(initialTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab, ctx?.navNonce]);

  return (
    <div className="space-y-5">
      <TabBar
        items={[
          { id: "security", label: "Security & Approvals", icon: ShieldCheck },
          { id: "guardrails", label: "Money Guardrails", icon: Wallet },
          { id: "risk", label: "Risk & AI", icon: ShieldAlert },
        ]}
        activeId={tab}
        onChange={setTab}
        variant="subtle"
        wrap
        className="mb-0"
      />
      {tab === "security" && <SecuritySettingsPanel />}
      {tab === "guardrails" && <MoneyGuardrailsSettings />}
      {tab === "risk" && <RiskAiSettingsPanel />}
    </div>
  );
}

export function SystemDataHub({
  initialTab = "health",
  integrations,
  enabledFeedCount,
  onClear,
}: {
  initialTab?: string;
  integrations: {
    database: boolean;
    llm: { provider: string; model: string; configured: boolean };
  } | null;
  enabledFeedCount: number;
  onClear: (keys: string[], label: string) => Promise<void>;
}) {
  const ctx = useOptionalSettingsContext();
  const valid = new Set(["health", "local", "components", "git", "updates"]);
  const [tab, setTab] = useState(valid.has(initialTab) ? initialTab : "health");
  useEffect(() => {
    if (valid.has(initialTab)) setTab(initialTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab, ctx?.navNonce]);

  return (
    <div className="space-y-5">
      <TabBar
        items={[
          { id: "health", label: "Health", icon: Cpu },
          { id: "local", label: "Local data", icon: Database },
          { id: "components", label: "Components", icon: Boxes },
          { id: "git", label: "Git", icon: GitBranch },
          { id: "updates", label: "Updates", icon: Download },
        ]}
        activeId={tab}
        onChange={setTab}
        variant="subtle"
        wrap
        className="mb-0"
      />

      {tab === "health" && (
        <SettingsSection title="Runtime & Services" icon={Activity} scope="workspace" data-setting-id="system.health">
          {[
            { label: "Database (JDDS)", ok: integrations?.database, detail: integrations?.database ? "Connected" : "Unavailable" },
            {
              label: "AI Model",
              ok: integrations?.llm.configured,
              detail: integrations ? `${integrations.llm.provider} · ${integrations.llm.model}` : "—",
            },
            { label: "Investor Eye runtime", ok: true, detail: "Scheduler active" },
            { label: "News ingestion", ok: true, detail: `${enabledFeedCount} feeds enabled` },
          ].map((row) => (
            <SettingsRow key={row.label} title={row.label}>
              <span className="font-mono text-[11px] text-muted-foreground">{row.detail}</span>
              <span
                className={
                  row.ok
                    ? "inline-block h-2 w-2 rounded-full bg-primary shrink-0"
                    : "inline-block h-2 w-2 rounded-full bg-muted-foreground/40 shrink-0"
                }
              />
            </SettingsRow>
          ))}
        </SettingsSection>
      )}

      {tab === "local" && (
        <div className="space-y-6">
          <SettingsSection
            title="Clear Browser Data"
            scope="device"
            data-setting-id="system.local"
            description="Cleared data is removed from this device only and cannot be undone."
          >
            <SettingsRow title="Chats" description="Remove locally cached chat conversations.">
              <Button variant="outline" size="sm" className="rounded-lg cursor-pointer" onClick={() => void onClear(["chats_guest"], "all chats")}>
                <Trash2 size={13} className="mr-1.5" /> Clear
              </Button>
            </SettingsRow>
            <SettingsRow title="Watchlist" description="Remove saved watchlist symbols on this device.">
              <Button variant="outline" size="sm" className="rounded-lg cursor-pointer" onClick={() => void onClear(["watchlist_guest"], "your watchlist")}>
                <Trash2 size={13} className="mr-1.5" /> Clear
              </Button>
            </SettingsRow>
            <SettingsRow title="Portfolio" description="Remove local portfolio transactions and alerts.">
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg cursor-pointer"
                onClick={() => void onClear(["portfolio_tx_guest", "portfolio_alerts_guest"], "your portfolio")}
              >
                <Trash2 size={13} className="mr-1.5" /> Clear
              </Button>
            </SettingsRow>
            <SettingsRow title="Reset all local data" description="Clear chats, watchlist, and portfolio together.">
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg cursor-pointer border-rose-500/30 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                onClick={() =>
                  void onClear(["chats_guest", "watchlist_guest", "portfolio_tx_guest", "portfolio_alerts_guest"], "all local data")
                }
              >
                Reset all
              </Button>
            </SettingsRow>
          </SettingsSection>
          <SetupDangerZone />
        </div>
      )}

      {tab === "components" && <FeaturePacksSettings />}
      {tab === "git" && <GitPanel />}
      {tab === "updates" && <UpdatesSettingsPanel />}
    </div>
  );
}
