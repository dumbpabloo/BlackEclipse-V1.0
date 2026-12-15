"use client";

// ── Installable data-source presets ─────────────────────────────────────────
// The onboarding affordance for an empty registry. A reviewed preset (e.g.
// London Strategic Edge) is one key + one click away from being live; nothing
// is installed by the agent, and the key is only ever sent to the server.

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Check, Database, KeyRound, Loader2 } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface PresetView {
  id: string;
  name: string;
  description: string;
  baseUrl: string;
  path: string;
  capabilities: string[];
  auth: { scheme: string; header: string | null };
  docsUrl: string;
  notes: string[];
  requiresSecret: boolean;
  installed: boolean;
  connectorId: string | null;
  enabled: boolean;
}

interface ProbeResult {
  ok: boolean;
  message: string;
}

export function DataSourcePresets({
  onInstalled,
  embedded = false,
}: {
  onInstalled?: () => void;
  /** Render inside the shared provider card instead of as a separate section. */
  embedded?: boolean;
}) {
  const [presets, setPresets] = useState<PresetView[]>([]);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [probe, setProbe] = useState<Record<string, ProbeResult>>({});

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/data-sources/presets", { cache: "no-store" });
      const data = await res.json();
      if (Array.isArray(data.presets)) setPresets(data.presets);
    } catch {
      /* the wizard is still available below; do not blank the panel */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async (preset: PresetView) => {
    setBusy(preset.id);
    setMessage(null);
    setProbe((p) => {
      const next = { ...p };
      delete next[preset.id];
      return next;
    });
    try {
      const key = keys[preset.id] ?? "";
      const res = await fetch("/api/data-sources/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ presetId: preset.id, secret: key || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.error || "Install failed");
        return;
      }
      setKeys((k) => ({ ...k, [preset.id]: "" }));
      setMessage(`${preset.name} ${data.action === "updated" ? "updated" : "installed"}.`);
      await load();
      onInstalled?.();

      // Prove the connection with one daily candle read (the key stays
      // server-side). Daily bars are served by the preview endpoint without a
      // date window; an intraday probe can legitimately return no rows.
      if (data.connector?.id) {
        const candleRes = await fetch(
          `/api/data-sources/candles?symbol=AAPL&market=us_stocks&timeframe=1d&id=${encodeURIComponent(data.connector.id)}`,
          { cache: "no-store" }
        );
        const candle = await candleRes.json();
        const first = Array.isArray(candle.bars) ? candle.bars[0] : null;
        setProbe((p) => ({
          ...p,
          [preset.id]: first
            ? {
                ok: true,
                message: `${candle.bars.length} bars · latest ${first.timestamp} close ${first.close}`,
              }
            : { ok: false, message: candle.error?.message || "No bars returned" },
        }));
      }
    } catch {
      setMessage("Install failed");
    } finally {
      setBusy(null);
    }
  };

  if (presets.length === 0) return null;

  return (
    <div className={embedded ? "divide-y divide-border/10" : "space-y-3"}>
      {message && (
        <p className={cn("text-xs text-muted-foreground flex items-center gap-1.5", embedded && "px-4 py-2.5")}>
          <AlertCircle className="w-3.5 h-3.5 text-primary" /> {message}
        </p>
      )}
      {presets.map((preset) => {
        const result = probe[preset.id];
        return (
          <div
            key={preset.id}
            className={cn(
              "space-y-3",
              embedded ? "px-4 py-3.5" : "rounded-2xl border border-border/20 glass-card p-4"
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Database className="w-3.5 h-3.5 text-primary" /> {preset.name}
                  {preset.installed && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border border-primary/25 bg-primary/10 text-primary">
                      {preset.enabled ? "LIVE" : "INSTALLED"}
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-muted-foreground mt-1">{preset.description}</p>
                <p className="text-[10px] font-mono text-muted-foreground truncate mt-1">
                  {preset.baseUrl}
                  {preset.path} · {preset.auth.header ?? preset.auth.scheme}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {preset.capabilities.map((cap) => (
                  <span key={cap} className="px-2 py-0.5 rounded-full text-[10px] font-semibold border border-border/30 text-muted-foreground">
                    {cap}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              {preset.requiresSecret && (
                <div className="relative flex-1 min-w-[200px]">
                  <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                  <Input
                    type="password"
                    className="pl-9 h-9"
                    autoComplete="off"
                    placeholder={preset.installed ? "Paste a new key to replace the stored one" : "Paste your API key"}
                    value={keys[preset.id] ?? ""}
                    onChange={(e) => setKeys((k) => ({ ...k, [preset.id]: e.target.value }))}
                  />
                </div>
              )}
              <Button
                size="sm"
                className="cursor-pointer rounded-xl"
                disabled={
                  busy === preset.id ||
                  (preset.requiresSecret && !(keys[preset.id] ?? "").trim() && !preset.installed)
                }
                onClick={() => void install(preset)}
              >
                {busy === preset.id ? (
                  <Loader2 className="w-3.5 h-3.5 mr-1 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5 mr-1" />
                )}
                {preset.installed ? "Update key" : "Connect"}
              </Button>
            </div>

            <ul className="space-y-1">
              {preset.notes.map((note) => (
                <li key={note} className="text-[10px] text-muted-foreground leading-relaxed">
                  · {note}
                </li>
              ))}
            </ul>

            {result && (
              <p className={cn("text-[10px] font-mono", result.ok ? "text-primary" : "text-rose-400")}>
                {result.ok ? "candles: " : "candles failed: "}
                {result.message}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
