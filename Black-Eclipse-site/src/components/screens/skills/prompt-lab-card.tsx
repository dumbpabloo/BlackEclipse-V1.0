"use client";

// Prompt Lab operator card: inspect measured OPRO sessions, stage the best
// instruction as an INERT surface candidate, and queue it for the existing
// verification path. Activation and rollback stay in the surface activation
// card below; this card never activates anything.

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/lib/i18n/use-t";
import {
  activateEvolutionSurfaceStateBrowser,
  getPromptLabSessionBrowser,
  listEvolutionStatesBrowser,
  listEvolutionSurfaceActivationsBrowser,
  listPromptLabOpportunitiesBrowser,
  listPromptLabSessionsBrowser,
  queueEvolutionSurfaceLabCandidateBrowser,
  rollbackEvolutionSurfaceActivationBrowser,
  stagePromptLabSessionBrowser,
  startPromptLabSessionBrowser,
} from "@/lib/harness/clients/evolution-browser";
import type {
  EvolutionHarnessState,
  EvolutionSurfaceActivation,
} from "@/lib/harness/clients/evolution-client";
import type {
  PromptLabOpportunity,
  PromptLabSession,
} from "@/lib/harness/clients/prompt-lab-client";
import { cn } from "@/lib/utils";

export interface PromptLabCardProps {
  className?: string;
}

function formatScore(value: number | null): string {
  return value == null ? "—" : value.toFixed(3);
}

function stagedCandidateId(staged: Record<string, unknown> | undefined): string | null {
  if (!staged) return null;
  const value = staged.candidateId ?? staged.candidate_id ?? staged.id;
  return typeof value === "string" ? value : null;
}

export function PromptLabCard({ className }: PromptLabCardProps) {
  const t = useT();
  const [opportunities, setOpportunities] = useState<PromptLabOpportunity[]>([]);
  const [sessions, setSessions] = useState<PromptLabSession[]>([]);
  const [states, setStates] = useState<EvolutionHarnessState[]>([]);
  const [activations, setActivations] = useState<EvolutionSurfaceActivation[]>([]);
  const [selected, setSelected] = useState<PromptLabSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyActivation, setBusyActivation] = useState<string | null>(null);
  const [stagedId, setStagedId] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const [startBusy, setStartBusy] = useState(false);
  const [startTarget, setStartTarget] = useState("agent.live.precision");
  const [startBase, setStartBase] = useState("You are a precise assistant.");
  const [startTasks, setStartTasks] = useState(
    "core.echo.001, core.reasoning.001, core.semantic.001",
  );
  const [startDataset, setStartDataset] = useState("benchmark_v1");
  const [startSteps, setStartSteps] = useState("2");
  const [startCandidates, setStartCandidates] = useState("2");
  const [startCost, setStartCost] = useState("0.50");

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [
        nextOpportunities, nextSessions, nextStates, nextActivations,
      ] = await Promise.all([
        listPromptLabOpportunitiesBrowser({ limit: 8 }),
        listPromptLabSessionsBrowser(12),
        listEvolutionStatesBrowser({ limit: 200 }),
        listEvolutionSurfaceActivationsBrowser(200),
      ]);
      setOpportunities(nextOpportunities);
      setSessions(nextSessions);
      setStates((nextStates.states ?? []).filter((item) =>
        item.scope.startsWith("prompt-lab:")
        && (item.status === "candidate" || item.status === "current")));
      setActivations((nextActivations ?? []).filter((item) =>
        item.scope.startsWith("prompt-lab:")));
      if (nextSessions.length > 0) {
        const first = nextSessions[0];
        const detail = await getPromptLabSessionBrowser(first.id);
        setSelected(detail);
      } else {
        setSelected(null);
      }
      setStagedId(null);
      setQueued(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const inspect = useCallback(async (id: string) => {
    setBusyId(id);
    setStagedId(null);
    setQueued(false);
    try {
      setSelected(await getPromptLabSessionBrowser(id));
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  }, []);

  const stage = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      const result = await stagePromptLabSessionBrowser(id, {});
      const candidateId = stagedCandidateId(result.staged);
      await load();
      setStagedId(candidateId);
      setSelected(await getPromptLabSessionBrowser(id));
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  }, [load]);

  const start = useCallback(async () => {
    setStartBusy(true);
    setFailed(false);
    setErrorMessage(null);
    try {
      const taskIds = startTasks.split(",").map((item) => item.trim()).filter(Boolean);
      const result = await startPromptLabSessionBrowser({
        target: {
          id: startTarget.trim() || "agent.live.precision",
          kind: "system_block",
          slot: "system_block",
          baseText: startBase,
          immutablePrefix: "",
          immutableSuffix: "",
          maxChars: 2_000,
          description: "Operator-started live prompt experiment.",
          requiredInvariants: [],
          optimizable: true,
        },
        baseSnapshot: {
          systemPrompt: startBase,
          toolNames: [],
          maxSteps: 8,
          maxToolCalls: 8,
        },
        dataset: startDataset.trim() || "benchmark_v1",
        taskIds,
        split: "validation",
        live: true,
        useStoredModel: true,
        config: {
          maxSteps: Math.max(1, Number(startSteps) || 2),
          candidatesPerStep: Math.max(1, Number(startCandidates) || 2),
          maxCostUsd: Math.max(0.01, Number(startCost) || 0.5),
          maxTokens: 50_000,
          maxWallClockSeconds: 240,
          trials: 1,
          live: true,
        },
      });
      setSessions((current) => [result.session, ...current]);
      setSelected(result.session);
    } catch (err) {
      setFailed(true);
      setErrorMessage(err instanceof Error ? err.message : "Failed to start Prompt Lab session");
    } finally {
      setStartBusy(false);
    }
  }, [
    startBase, startCandidates, startCost, startDataset, startSteps,
    startTarget, startTasks,
  ]);

  const activate = useCallback(async (state: EvolutionHarnessState) => {
    setBusyActivation(state.id);
    try {
      await activateEvolutionSurfaceStateBrowser(state.id, state.scope);
      await load();
    } catch {
      setFailed(true);
    } finally {
      setBusyActivation(null);
    }
  }, [load]);

  const rollback = useCallback(async (activation: EvolutionSurfaceActivation) => {
    setBusyActivation(activation.id);
    try {
      await rollbackEvolutionSurfaceActivationBrowser(activation.id);
      await load();
    } catch {
      setFailed(true);
    } finally {
      setBusyActivation(null);
    }
  }, [load]);

  const queue = useCallback(async (id: string) => {
    setBusyId(id);
    try {
      await queueEvolutionSurfaceLabCandidateBrowser(id);
      setQueued(true);
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  }, []);

  return (
    <div className={cn("glass-card-subtle rounded-lg border border-border/40 p-3", className)}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[12px] font-medium text-foreground">
            {t("evolution.promptLab.title")}
          </div>
          <div className="text-[11px] text-muted-foreground">
            {t("evolution.promptLab.subtitle")}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="shrink-0 rounded-lg border border-border/40 px-2 py-0.5 text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
        >
          {t("evolution.promptLab.refresh")}
        </button>
      </div>

      {loading ? (
        <div className="mt-2 text-[11px] text-muted-foreground">
          {t("evolution.promptLab.loading")}
        </div>
      ) : failed ? (
        <div className="mt-2 text-[11px] text-destructive">
          {errorMessage || t("evolution.promptLab.failed")}
        </div>
      ) : (
        <>
        <details className="mt-3 rounded-lg border border-border/30 p-2">
          <summary className="cursor-pointer text-[11px] font-medium text-foreground">
            {t("evolution.promptLab.startTitle")}
          </summary>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label className="text-[11px] text-muted-foreground">
              {t("evolution.promptLab.startTarget")}
              <input value={startTarget} onChange={(e) => setStartTarget(e.target.value)}
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {t("evolution.promptLab.startDataset")}
              <input value={startDataset} onChange={(e) => setStartDataset(e.target.value)}
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <label className="text-[11px] text-muted-foreground md:col-span-2">
              {t("evolution.promptLab.startBase")}
              <textarea value={startBase} onChange={(e) => setStartBase(e.target.value)} rows={2}
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <label className="text-[11px] text-muted-foreground md:col-span-2">
              {t("evolution.promptLab.startTasks")}
              <input value={startTasks} onChange={(e) => setStartTasks(e.target.value)}
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {t("evolution.promptLab.startSteps")}
              <input value={startSteps} onChange={(e) => setStartSteps(e.target.value)} inputMode="numeric"
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {t("evolution.promptLab.startCandidates")}
              <input value={startCandidates} onChange={(e) => setStartCandidates(e.target.value)} inputMode="numeric"
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <label className="text-[11px] text-muted-foreground">
              {t("evolution.promptLab.startCost")}
              <input value={startCost} onChange={(e) => setStartCost(e.target.value)} inputMode="decimal"
                className="mt-1 w-full rounded border border-border/40 bg-transparent px-2 py-1 text-foreground" />
            </label>
            <div className="flex items-end">
              <button type="button" onClick={() => void start()} disabled={startBusy}
                className="rounded-lg border border-border/40 px-2 py-1 text-[11px] text-foreground hover:bg-accent disabled:opacity-50">
                {startBusy ? t("evolution.promptLab.starting") : t("evolution.promptLab.start")}
              </button>
            </div>
          </div>
          <div className="mt-1 text-[10px] text-muted-foreground/70">
            {t("evolution.promptLab.startNote")}
          </div>
        </details>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div>
            <div className="text-[11px] font-medium text-foreground">
              {t("evolution.promptLab.opportunities")}
            </div>
            {opportunities.length === 0 ? (
              <div className="mt-1 text-[11px] text-muted-foreground/80">
                {t("evolution.promptLab.noOpportunities")}
              </div>
            ) : (
              <ul className="mt-1 space-y-1">
                {opportunities.map((opportunity) => (
                  <li key={opportunity.id} className="text-[11px] text-muted-foreground">
                    <div className="text-foreground/90">{opportunity.targetId}</div>
                    <div>
                      {t("evolution.promptLab.opportunity", {
                        tier: opportunity.tier,
                        priority: opportunity.priority,
                        trigger: opportunity.triggerKind,
                      })}
                    </div>
                    {!opportunity.eligible ? (
                      <div className="text-destructive/80">
                        {t("evolution.promptLab.ineligible", {
                          reasons: opportunity.reasons.join(", "),
                        })}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <div className="text-[11px] font-medium text-foreground">
              {t("evolution.promptLab.sessions")}
            </div>
            {sessions.length === 0 ? (
              <div className="mt-1 text-[11px] text-muted-foreground/80">
                {t("evolution.promptLab.empty")}
              </div>
            ) : (
              <ul className="mt-1 space-y-1">
                {sessions.map((session) => (
                  <li key={session.id} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {t("evolution.promptLab.session", {
                        target: session.target.id,
                        status: session.status,
                        score: formatScore(session.bestScore),
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => void inspect(session.id)}
                      disabled={busyId === session.id}
                      className="shrink-0 rounded-lg border border-border/40 px-2 py-0.5 text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {t("evolution.promptLab.select")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        </>
      )}

      {selected ? (
        <div className="mt-3 rounded-lg border border-border/30 p-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="text-foreground/90">
              {t("evolution.promptLab.baseline", {
                score: formatScore(selected.baselineScore),
              })}
              {" · "}
              {t("evolution.promptLab.best", { score: formatScore(selected.bestScore) })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void stage(selected.id)}
                disabled={busyId === selected.id}
                className="rounded-lg border border-border/40 px-2 py-0.5 text-foreground hover:bg-accent disabled:opacity-50"
              >
                {busyId === selected.id ? t("evolution.promptLab.staging") : t("evolution.promptLab.stage")}
              </button>
              {stagedId ? (
                <button
                  type="button"
                  onClick={() => void queue(stagedId)}
                  disabled={queued || busyId === stagedId}
                  className="rounded-lg border border-border/40 px-2 py-0.5 text-foreground hover:bg-accent disabled:opacity-50"
                >
                  {queued
                    ? t("evolution.promptLab.queued")
                    : busyId === stagedId
                      ? t("evolution.promptLab.queueing")
                      : t("evolution.promptLab.queue")}
                </button>
              ) : null}
            </div>
          </div>
          {stagedId ? (
            <div className="mt-1 text-[11px] text-muted-foreground">
              {t("evolution.promptLab.staged", { id: stagedId })}
            </div>
          ) : null}
          <div className="mt-2 text-[11px] font-medium text-foreground">
            {t("evolution.promptLab.trajectory")}
          </div>
          <div className="mt-1 max-h-48 space-y-1 overflow-y-auto">
            {selected.trajectory.candidates
              .slice()
              .sort((a, b) => a.step - b.step || (b.score ?? -1) - (a.score ?? -1))
              .map((candidate) => (
                <div
                  key={candidate.id}
                  className="flex items-start justify-between gap-2 rounded border border-border/20 px-1.5 py-1 text-[11px]"
                >
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {candidate.text}
                  </span>
                  <span className="shrink-0 text-foreground/80">
                    {candidate.measured
                      ? t("evolution.promptLab.score", { score: formatScore(candidate.score) })
                      : t("evolution.promptLab.unmeasured")}
                  </span>
                </div>
              ))}
          </div>
          {selected.stopReason ? (
            <div className="mt-1 text-[11px] text-muted-foreground/80">
              {t("evolution.promptLab.stop", { reason: selected.stopReason })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 rounded-lg border border-border/30 p-2">
        <div className="text-[11px] font-medium text-foreground">
          {t("evolution.promptLab.activations")}
        </div>
        {states.length === 0 && activations.length === 0 ? (
          <div className="mt-1 text-[11px] text-muted-foreground/80">
            {t("evolution.promptLab.noActivations")}
          </div>
        ) : (
          <ul className="mt-1 space-y-1">
            {states.map((state) => (
              <li key={state.id} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {state.scope} · {state.status} · {state.candidateId ?? state.id}
                </span>
                <button
                  type="button"
                  onClick={() => void activate(state)}
                  disabled={busyActivation === state.id || state.status === "current"}
                  className="shrink-0 rounded-lg border border-border/40 px-2 py-0.5 text-foreground hover:bg-accent disabled:opacity-50"
                >
                  {busyActivation === state.id
                    ? t("evolution.promptLab.activating")
                    : state.status === "current"
                      ? t("evolution.promptLab.active")
                      : t("evolution.promptLab.activate")}
                </button>
              </li>
            ))}
            {activations.map((activation) => (
              <li key={activation.id} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {activation.scope} · {activation.rolledBackAt ? "rolled back" : "live"}
                </span>
                <button
                  type="button"
                  onClick={() => void rollback(activation)}
                  disabled={busyActivation === activation.id || Boolean(activation.rolledBackAt)}
                  className="shrink-0 rounded-lg border border-border/40 px-2 py-0.5 text-foreground hover:bg-accent disabled:opacity-50"
                >
                  {busyActivation === activation.id
                    ? t("evolution.promptLab.rollingBack")
                    : t("evolution.promptLab.rollback")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-1 text-[10px] text-muted-foreground/70">
          {t("evolution.promptLab.activationNote")}
        </div>
      </div>
    </div>
  );
}

export default PromptLabCard;
