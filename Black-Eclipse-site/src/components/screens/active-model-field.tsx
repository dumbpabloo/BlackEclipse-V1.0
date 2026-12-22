"use client";

// The active connection's model field: switch among catalog models and run a
// live discovery probe ("Find models") that opens the Manage-models dialog.
// Extracted from ai-provider-settings.tsx to keep that screen under its size
// budget while keeping live discovery one click away.

import { useEffect, useState } from "react";
import { RefreshCw } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { discoverRuntimeModels } from "@/lib/harness/clients/model-runtime-browser";
import { loadModelCatalog } from "@/lib/agent/model-catalog";
import { ManageModelsDialog } from "./manage-models-dialog";

export function ActiveModelField({
  providerId,
  providerLabel,
  model,
  baseUrl,
  apiKey,
  configured,
  busy,
  catalogModels,
  onModelChange,
}: {
  providerId: string;
  providerLabel: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  configured: boolean;
  busy: boolean;
  catalogModels: string[];
  onModelChange: (model: string) => void;
}) {
  const [finding, setFinding] = useState(false);
  const [findNote, setFindNote] = useState<string | null>(null);
  const [foundModels, setFoundModels] = useState<string[]>([]);
  const [manageOpen, setManageOpen] = useState(false);

  const merged = Array.from(new Set([...foundModels, ...catalogModels]));
  const modelOptions = model && !merged.includes(model) ? [model, ...merged] : merged;

  useEffect(() => {
    setFoundModels([]);
    setFindNote(null);
  }, [providerId, baseUrl]);

  const findModels = async (openDialog = true): Promise<boolean> => {
    if (!providerId || finding) return false;
    setFinding(true);
    setFindNote(null);
    try {
      const res = await discoverRuntimeModels(providerId, { baseUrl, apiKey, model });
      if (res.ok) {
        const ids = res.models.map((m) => m.id).filter(Boolean);
        setFoundModels(ids);
        void loadModelCatalog(true);
        setFindNote(`Found ${ids.length} model${ids.length === 1 ? "" : "s"}`);
        return true;
      }
      setFindNote(res.detail || "Could not list models from this provider.");
      return false;
    } catch (err) {
      setFindNote(err instanceof Error ? err.message : "Could not list models.");
      return false;
    } finally {
      setFinding(false);
      if (openDialog) setManageOpen(true);
    }
  };

  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2">
      <p className="text-[10px] tracking-normal text-muted-foreground">
        Model {modelOptions.length > 0 ? `· ${modelOptions.length} available` : ""}
      </p>
      <div className="mt-0.5 flex items-center gap-1.5">
        {modelOptions.length > 0 ? (
          <select
            value={model}
            onChange={(e) => onModelChange(e.target.value)}
            disabled={busy}
            title="Change the active model"
            className="min-w-0 flex-1 cursor-pointer truncate rounded-md border border-white/10 bg-transparent py-1 font-mono text-[12px] font-semibold text-foreground focus:border-primary/40 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            {modelOptions.map((m) => (
              <option key={m} value={m} className="bg-background text-foreground">
                {m}
              </option>
            ))}
          </select>
        ) : (
          <p className="min-w-0 flex-1 truncate font-mono text-[12px] font-semibold text-foreground" title={model}>
            {model || "—"}
          </p>
        )}
        {configured && (
          <button
            type="button"
            onClick={() => void findModels()}
            disabled={finding || busy}
            title="Probe this provider for its live model list"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/40 bg-accent/30 px-2 py-1 text-[10px] font-medium text-foreground/85 transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={10} className={cn(finding && "animate-spin")} />
            {finding ? "Finding…" : "Find models"}
          </button>
        )}
      </div>
      {findNote && <p className="mt-1 truncate text-[10px] text-muted-foreground">{findNote}</p>}
      {manageOpen && providerId && (
        <ManageModelsDialog
          providerId={providerId}
          providerLabel={providerLabel}
          allModels={modelOptions}
          selected={model}
          onDiscover={() => findModels(false)}
          canDiscover
          onClose={() => setManageOpen(false)}
        />
      )}
    </div>
  );
}
