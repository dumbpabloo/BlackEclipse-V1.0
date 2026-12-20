"use client";

import { useEffect, useState } from "react";
import { Check, Cpu, Download, Loader2 } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { SetupDraft } from "../types";

type MlProfile = "core" | "classical" | "deeplearning" | "both";

interface StackInfo {
  profile?: MlProfile;
  classical: { installed: boolean; packages: Record<string, boolean> };
  deeplearning: { installed: boolean; packages: Record<string, boolean> };
  pythonFound: boolean;
  job: { phase: string; message: string; profile: string } | null;
}

const OPTIONS: {
  id: MlProfile;
  title: string;
  badge: string;
  description: string;
  packages: string;
}[] = [
  {
    id: "core",
    title: "Core only (Lightweight)",
    badge: "Default",
    description:
      "Zero extra downloads. Uses Eclipse's built-in pure NumPy models for regression, classification, random forest, clustering, and anomaly detection.",
    packages: "numpy (already included)",
  },
  {
    id: "classical",
    title: "Classical ML & Quant",
    badge: "Recommended for quants",
    description:
      "Adds gradient boosting, tree ensembles, Optuna hyperparameter tuning, and SHAP feature attribution for tabular finance & backtesting.",
    packages: "scikit-learn, lightgbm, xgboost, catboost, optuna, shap",
  },
  {
    id: "deeplearning",
    title: "Deep Learning (PyTorch)",
    badge: "Larger download",
    description:
      "Adds PyTorch and safetensors for neural networks: MLP, Tabular ResNet, GRU, LSTM, TCN, Transformer, and Autoencoder.",
    packages: "torch, safetensors",
  },
  {
    id: "both",
    title: "Both (Full ML & DL Stack)",
    badge: "Data science",
    description:
      "Installs both the classical ML/quant stack and PyTorch deep learning so every model family is ready.",
    packages: "scikit-learn, lightgbm, xgboost, catboost, optuna, shap, torch, safetensors",
  },
];

export function MlStep({
  draft,
  setDraft,
}: {
  draft: SetupDraft;
  setDraft: (patch: Partial<SetupDraft>) => void;
}) {
  const [status, setStatus] = useState<StackInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const selected: MlProfile = draft.mlStack ?? "core";

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch("/api/setup/ml-stack", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as StackInfo;
        if (!active) return;
        setStatus(data);
        if (!hydrated && data.profile && !draft.mlStack) {
          setHydrated(true);
          setDraft({ mlStack: data.profile });
        } else if (!hydrated) {
          setHydrated(true);
        }
        if (data.job?.phase === "installing") {
          setInstalling(true);
          setMessage(data.job.message);
        } else if (data.job?.phase === "done" || data.job?.phase === "error") {
          setInstalling(false);
          setMessage(data.job.message);
        }
      } catch {
        /* status check is advisory */
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (installing) void load();
    }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [installing]);

  const installSelected = async (profile: MlProfile) => {
    setInstalling(true);
    setMessage(null);
    try {
      const res = await fetch("/api/setup/ml-stack", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ profile, install: true }),
      });
      const data = (await res.json()) as StackInfo & { error?: string };
      if (!res.ok) {
        setInstalling(false);
        setMessage(data.error || "Could not start installation.");
        return;
      }
      setStatus(data);
      setMessage(data.job?.message || "Installation started in the background.");
      if (data.job?.phase !== "installing") setInstalling(false);
    } catch (err) {
      setInstalling(false);
      setMessage(err instanceof Error ? err.message : "Could not start installation.");
    }
  };

  const isInstalled = (id: MlProfile): boolean => {
    if (id === "core") return true;
    if (!status) return false;
    if (id === "classical") return status.classical.installed;
    if (id === "deeplearning") return status.deeplearning.installed;
    return status.classical.installed && status.deeplearning.installed;
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 sm:grid-cols-2">
        {OPTIONS.map((opt) => {
          const active = selected === opt.id;
          const installed = isInstalled(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setDraft({ mlStack: opt.id })}
              className={cn(
                "flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-colors cursor-pointer",
                active
                  ? "border-primary/60 bg-primary/10"
                  : "border-white/10 bg-white/[0.02] hover:border-white/20",
              )}
            >
              <div className="flex w-full items-center gap-2">
                <span className="text-[13px] font-semibold text-foreground">{opt.title}</span>
                {installed && (
                  <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    <Check size={10} weight="bold" /> Installed
                  </span>
                )}
              </div>
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                {opt.description}
              </p>
              <div className="mt-auto flex w-full items-center justify-between gap-2 pt-1">
                <span className="truncate font-mono text-[10px] text-muted-foreground/70">
                  {opt.packages}
                </span>
                <span className="shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {opt.badge}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3.5">
        <div className="flex items-start gap-2.5">
          <Cpu size={15} className="mt-0.5 shrink-0 text-primary" />
          <div className="text-[11.5px] leading-relaxed text-muted-foreground">
            <p className="font-semibold text-foreground">Optional install — you can change this anytime</p>
            <p>
              Selected: <span className="font-medium text-foreground">{selected}</span>.
              {selected !== "core" && !isInstalled(selected)
                ? " You can install now in the background or continue and install later."
                : " Ready to use."}
            </p>
          </div>
        </div>
        {selected !== "core" && !isInstalled(selected) && (
          <button
            type="button"
            disabled={installing}
            onClick={() => void installSelected(selected)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-3 py-1.5 text-[12px] font-medium text-foreground transition-colors hover:bg-primary/25 disabled:opacity-50 cursor-pointer"
          >
            {installing ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            {installing ? "Installing…" : "Install now"}
          </button>
        )}
      </div>

      {message && (
        <p className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[11.5px] text-muted-foreground">
          {message}
        </p>
      )}
    </div>
  );
}
