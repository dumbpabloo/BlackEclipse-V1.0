"use client";

// ── General settings panel ────────────────────────────────────────────────
// Uses canonical `SettingsSection` / `SettingsRow` / `SettingsToggle`
// primitives (T3Code structural rhythm × IMPRINT frosted glass) with explicit
// `device` vs `workspace` scope badges and `data-setting-id` search targets.

import { useEffect, useState } from "react";
import { alertDialog, confirmDialog } from "@/lib/ui/confirm-dialog";
import { Loader2, Monitor, RefreshCcw, RotateCcw, ShieldCheck, Wrench } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DISPLAY_CURRENCIES, getDisplayCurrency, setDisplayCurrency } from "@/lib/currency";
import { DISPLAY_TIMEZONES, browserTimeZone, getDisplayTimeZone, isValidTimeZone, setDisplayTimeZone } from "@/lib/timezone";
import { HEATMAP_MARKETS } from "@/lib/heatmap";
import {
  CHALLENGE_STANCES,
  challengeStanceLabel,
  getChallengeStance,
  setChallengeStance,
  subscribeChallengeStance,
  type ChallengeStance,
} from "@/lib/agent/challenge-stance";
import {
  DEFAULT_GENERAL_PREFS, loadGeneralPrefs, saveGeneralPrefs, type GeneralPrefs,
} from "@/lib/general-prefs";
import { useWindowGlass } from "@/lib/desktop/window-glass";
import { useTaskbarBadgeEnabled } from "@/lib/desktop/taskbar";
import { useLaunchPrefs } from "@/lib/desktop/launch-prefs";
import { SettingsRow, SettingsSection, SettingsToggle } from "@/components/settings/primitives";
import { useOptionalSettingsContext } from "@/components/settings/settings-context";

export interface GeneralAppPreferences {
  defaultMarket: string;
  refreshMs: number;
}

const ALL_MARKETS = HEATMAP_MARKETS.map((m) => ({ id: m.id, label: m.country }));
const REFRESH_OPTIONS = [10000, 15000, 30000, 60000];

export function GeneralSettingsPanel({
  markets,
  prefs,
  onPrefsChange,
  onGeneralChange,
}: {
  markets: { id: string; country: string }[];
  prefs: GeneralAppPreferences;
  onPrefsChange: (patch: Partial<GeneralAppPreferences>) => void;
  onGeneralChange?: (prefs: GeneralPrefs) => void;
}) {
  const ctx = useOptionalSettingsContext();
  const hl = (id: string) => ctx?.highlightId === id;

  const [general, setGeneral] = useState<GeneralPrefs>(DEFAULT_GENERAL_PREFS);
  useEffect(() => { setGeneral(loadGeneralPrefs()); }, []);
  const windowGlass = useWindowGlass();
  const taskbarBadge = useTaskbarBadgeEnabled();
  const launchPrefs = useLaunchPrefs();

  const updateGeneral = (patch: Partial<GeneralPrefs>) => {
    setGeneral((g) => {
      const next = { ...g, ...patch };
      saveGeneralPrefs(next);
      onGeneralChange?.(next);
      return next;
    });
  };

  const [currency, setCurrency] = useState<string>("USD");
  useEffect(() => { setCurrency(getDisplayCurrency()); }, []);
  const applyCurrency = (code: string | null) => {
    if (!code) return;
    setCurrency(code);
    setDisplayCurrency(code);
  };

  const [challengeStance, setChallengeStanceState] = useState<ChallengeStance>("balanced");
  useEffect(() => {
    setChallengeStanceState(getChallengeStance());
    return subscribeChallengeStance(setChallengeStanceState);
  }, []);

  const [timeZone, setTimeZone] = useState<string>("UTC");
  useEffect(() => { setTimeZone(getDisplayTimeZone()); }, []);
  const applyTimeZone = (tz: string | null) => {
    if (!tz || !isValidTimeZone(tz)) return;
    setTimeZone(tz);
    setDisplayTimeZone(tz);
  };

  const [setupBusy, setSetupBusy] = useState(false);
  const restartOnboarding = async () => {
    if (general.confirmDestructive) {
      const ok = await confirmDialog({
        title: "Open the Eclipse setup questions again?",
        description: "Your API keys, chats and portfolio are kept.",
      });
      if (!ok) return;
    }
    setSetupBusy(true);
    try {
      const res = await fetch("/api/setup/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "onboarding" }),
      });
      const data = (await res.json()) as { reload?: string; error?: string };
      if (!res.ok) throw new Error(data.error || "Could not restart setup");
      window.location.assign(data.reload || "/?setup=1");
    } catch (err) {
      await alertDialog({ title: err instanceof Error ? err.message : "Could not restart setup" });
      setSetupBusy(false);
    }
  };

  const resetAll = () => {
    setDisplayCurrency("USD");
    setCurrency("USD");
    setDisplayTimeZone("UTC");
    setTimeZone("UTC");
    onPrefsChange({ defaultMarket: "US", refreshMs: 15000 });
    updateGeneral(DEFAULT_GENERAL_PREFS);
  };

  return (
    <div className="space-y-6">
      {/* Startup & Display */}
      <SettingsSection title="Startup & Display" icon={Monitor} scope="mixed">
        <SettingsRow
          id="general.market"
          highlighted={hl("general.market")}
          title="Default market"
          description="Initial market region shown across dashboards."
          scope="workspace"
          stackOnMobile
        >
          <Select value={prefs.defaultMarket} onValueChange={(v) => onPrefsChange({ defaultMarket: v ?? "US" })}>
            <SelectTrigger className="w-full sm:w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {markets.length > 0
                ? markets.map((m) => <SelectItem key={m.id} value={m.id}>{m.country}</SelectItem>)
                : ALL_MARKETS.map((m) => <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </SettingsRow>

        <SettingsRow
          id="general.currency"
          highlighted={hl("general.currency")}
          title="Display currency"
          description="Portfolio totals and analytics render in this currency; individual asset prices keep their native market currency."
          scope="device"
          stackOnMobile
        >
          <Select value={currency} onValueChange={applyCurrency}>
            <SelectTrigger className="w-full sm:w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DISPLAY_CURRENCIES.map((c) => (
                <SelectItem key={c.code} value={c.code}>{c.code} — {c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>

        <SettingsRow
          id="general.timezone"
          highlighted={hl("general.timezone")}
          title="Display timezone"
          description="Timestamps across the app render in this zone, printed alongside the time."
          scope="device"
          stackOnMobile
        >
          <Select value={timeZone} onValueChange={applyTimeZone}>
            <SelectTrigger className="w-full sm:w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={browserTimeZone()}>Device timezone — {browserTimeZone()}</SelectItem>
              {DISPLAY_TIMEZONES.filter((t) => t.id !== browserTimeZone()).map((t) => (
                <SelectItem key={t.id} value={t.id}>{t.label} — {t.id}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>

        <SettingsRow
          id="general.challenge-stance"
          highlighted={hl("general.challenge-stance")}
          title="Challenge stance"
          description="How hard Eclipse pushes back when a premise, method or thesis is wrong. Balanced corrects wrong facts and flags major risks; Red team verifies and argues the strongest counter-case first; Direct skips pleasantries and leads with the correction."
          scope="device"
          stackOnMobile
        >
          <Select
            value={challengeStance}
            onValueChange={(v) => {
              if (!v) return;
              const next = v as ChallengeStance;
              setChallengeStance(next);
              setChallengeStanceState(next);
            }}
          >
            <SelectTrigger className="w-full sm:w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CHALLENGE_STANCES.map((stance) => (
                <SelectItem key={stance} value={stance}>{challengeStanceLabel(stance)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsSection>

      {/* Desktop Window */}
      {(windowGlass.available || taskbarBadge.available || launchPrefs.available) && (
        <SettingsSection title="Window" icon={Monitor} scope="device">
          {windowGlass.available && (
            <SettingsRow
              id="general.window-glass"
              highlighted={hl("general.window-glass")}
              title="Glass window"
              description="Translucent, blurred window over your desktop. The left sidebar stays solid."
            >
              <SettingsToggle
                checked={windowGlass.enabled}
                onChange={windowGlass.setEnabled}
                label="Glass window"
              />
            </SettingsRow>
          )}
          {taskbarBadge.available && (
            <SettingsRow
              id="general.taskbar"
              highlighted={hl("general.taskbar")}
              title="Taskbar activity"
              description="Unread badge count and progress bar while Eclipse is working."
            >
              <SettingsToggle
                checked={taskbarBadge.enabled}
                onChange={taskbarBadge.setEnabled}
                label="Taskbar activity"
              />
            </SettingsRow>
          )}
          {launchPrefs.available && (
            <>
              <SettingsRow
                id="general.fast-launch"
                highlighted={hl("general.fast-launch")}
                title="Fast launch"
                description="Keep Eclipse warm in the tray when you close the window for instant reopening."
              >
                <SettingsToggle
                  checked={launchPrefs.keepWarm}
                  onChange={launchPrefs.setKeepWarm}
                  label="Fast launch"
                />
              </SettingsRow>
              <SettingsRow
                id="general.autostart"
                highlighted={hl("general.autostart")}
                title="Start with Windows"
                description="Launch Eclipse minimized when you sign in."
              >
                <SettingsToggle
                  checked={launchPrefs.autoStart}
                  onChange={launchPrefs.setAutoStart}
                  label="Start with Windows"
                />
              </SettingsRow>
              {launchPrefs.error && (
                <div className="px-5 py-2.5 text-[11px] text-destructive">
                  {launchPrefs.error}
                </div>
              )}
            </>
          )}
        </SettingsSection>
      )}

      {/* Live Data */}
      <SettingsSection title="Live Data" icon={RefreshCcw} scope="workspace">
        <SettingsRow
          id="general.refresh"
          highlighted={hl("general.refresh")}
          title="Live refresh interval"
          description="How often dashboards re-fetch prices."
          stackOnMobile
        >
          <Select value={String(prefs.refreshMs)} onValueChange={(v) => onPrefsChange({ refreshMs: Number(v) })}>
            <SelectTrigger className="w-full sm:w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {REFRESH_OPTIONS.map((ms) => (
                <SelectItem key={ms} value={String(ms)}>{ms / 1000}s</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsSection>

      {/* Setup & Safety */}
      <SettingsSection title="Setup & Safety" icon={ShieldCheck} scope="mixed">
        <SettingsRow
          id="general.confirm-destructive"
          highlighted={hl("general.confirm-destructive")}
          title="Confirm before clearing data"
          description="Ask first before wiping local chats, watchlist, or portfolio from System & Data."
          scope="device"
        >
          <SettingsToggle
            checked={general.confirmDestructive}
            onChange={(v) => updateGeneral({ confirmDestructive: v })}
            label="Confirm before clearing data"
          />
        </SettingsRow>

        <SettingsRow
          id="general.setup"
          highlighted={hl("general.setup")}
          title="Run setup again"
          description="Reopens the welcome, AI, and data questions. Your keys, chats, and portfolio are kept."
          scope="workspace"
        >
          <Button
            variant="outline"
            size="sm"
            className="cursor-pointer rounded-lg"
            disabled={setupBusy}
            onClick={() => void restartOnboarding()}
          >
            {setupBusy ? <Loader2 size={13} className="animate-spin mr-1.5" /> : <Wrench size={13} className="mr-1.5" />}
            Run setup
          </Button>
        </SettingsRow>
      </SettingsSection>

      <div className="flex justify-end">
        <Button variant="ghost" size="sm" className="cursor-pointer rounded-lg text-muted-foreground hover:text-foreground" onClick={resetAll}>
          <RotateCcw size={13} className="mr-1.5" /> Reset General defaults
        </Button>
      </div>
    </div>
  );
}
