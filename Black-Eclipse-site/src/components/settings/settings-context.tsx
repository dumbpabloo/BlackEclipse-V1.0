"use client";

// ── Shared Settings Context ────────────────────────────────────────────────
// Resolves the TODO(P2) in `settings.tsx`: lifts shell navigation, highlight
// target, save-toast status, and an optional bottom draft-action slot (used by
// Appearance live preview) so the modal never shows conflicting status bars.

import * as React from "react";
import type { SettingsNavId } from "@/lib/settings/nav-config";

export interface SettingsToast {
  kind: "ok" | "error";
  text: string;
}

export interface SettingsContextValue {
  section: SettingsNavId;
  tab: string | undefined;
  highlightId: string | null;
  /** Increments on every explicit navigateTo call so re-jumping to the same tab works. */
  navNonce: number;
  navigateTo: (section: SettingsNavId, tab?: string, highlightId?: string) => void;
  setTab: (tab: string) => void;
  saving: boolean;
  loading: boolean;
  toast: SettingsToast | null;
}

const SettingsContext = React.createContext<SettingsContextValue | null>(null);

export function SettingsProvider({
  value,
  children,
}: {
  value: SettingsContextValue;
  children: React.ReactNode;
}) {
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettingsContext(): SettingsContextValue {
  const ctx = React.useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useSettingsContext must be used inside <SettingsProvider>");
  }
  return ctx;
}

export function useOptionalSettingsContext(): SettingsContextValue | null {
  return React.useContext(SettingsContext);
}
