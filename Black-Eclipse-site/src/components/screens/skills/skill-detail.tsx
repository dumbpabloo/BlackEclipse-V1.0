"use client";

// ── Skill Detail — instructions, contracts, history, actions ────────────────
// Progressive disclosure: this is where the full SKILL.md instructions are
// fetched and shown (the library only loaded metadata). Actions respect the
// server-side operator check; the UI hides/disables what the server would deny.

import { useEffect, useMemo, useState } from "react";
import { confirmDialog } from "@/lib/ui/confirm-dialog";
import {
  AlertTriangle, ArrowLeft, CheckCircle2, FlaskConical, History, Info, Network, Pencil, Play, Power,
  Trash2, XCircle,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { PaginationFooter, usePagination } from "@/components/ui/pagination";
import { cn } from "@/lib/utils";
import type { SkillDetail as SkillDetailType, SkillVersionHistoryEntry } from "@/lib/harness/skills-types";
import { getSkillVersionHistory, skillVersionAction } from "@/lib/harness/clients/skills-browser";
import { EvalBadge, formatDuration, formatWhen, LoadingState, MetaRow, Panel, RiskBadge, StatusBadge } from "./skill-ui";
import { SkillQualityPanel } from "./skill-quality";
import { SkillPromotionEvidencePanel, SkillVersionComparisonPanel } from "./skill-evidence";

type DetailTab = "versions" | "quality" | "evaluations" | "activity" | "reviews";

export function SkillDetailPanel({
  skill,
  loading,
  error,
  isOperator,
  onBack,
  onRun,
  onEvaluate,
  onLifecycle,
  onEdit,
  onDelete,
  onSaveInstructions,
  onViewInGraph,
  backLabel = "Back to library",
}: {
  skill: SkillDetailType | null;
  loading: boolean;
  error: string | null;
  isOperator: boolean;
  onBack: () => void;
  onRun: (skillId: string, input: Record<string, unknown>, mode: string) => void;
  onEvaluate: (skillId: string, version: string) => void;
  onLifecycle: (skillId: string, action: "enable" | "disable" | "deprecate" | "rollback", version?: string) => void;
  onEdit?: (skill: SkillDetailType) => void;
  onDelete?: (skillId: string) => void;
  onSaveInstructions?: (skill: SkillDetailType, instructions: string) => Promise<void>;
  onViewInGraph?: (skillId: string) => void;
  backLabel?: string;
}) {
  const [runInput, setRunInput] = useState("{}");
  const [runMode, setRunMode] = useState("interactive");
  const [inputError, setInputError] = useState<string | null>(null);
  // Schema-driven mode: one control per declared input instead of raw JSON.
  const [rawMode, setRawMode] = useState(false);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [boolValues, setBoolValues] = useState<Record<string, boolean>>({});
  const [historyTab, setHistoryTab] = useState<DetailTab>("versions");
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState("");
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [instructionsError, setInstructionsError] = useState<string | null>(null);

  useEffect(() => {
    setRunInput("{}");
    setInputError(null);
    setFieldValues({});
    setBoolValues({});
    setRawMode(false);
    setHistoryTab("versions");
    setEditingInstructions(false);
    setInstructionsDraft("");
    setInstructionsError(null);
  }, [skill?.id]);

  const inputFields = useMemo(() => {
    const props = (skill?.inputSchema?.properties ?? {}) as Record<string, { description?: string; type?: string; required?: boolean }>;
    return Object.entries(props);
  }, [skill]);

  const requiredInputs = useMemo(() => {
    const required = (skill?.inputSchema?.required as string[] | undefined) ?? [];
    return new Set(required);
  }, [skill]);

  if (loading) {
    return <LoadingState label="Loading skill…" />;
  }
  if (error || !skill) {
    return (
      <div>
        <BackButton onBack={onBack} label={backLabel} />
        <div className="rounded-2xl border border-rose-400/30 bg-rose-400/5 p-6 text-center">
          <AlertTriangle size={24} className="mx-auto text-rose-400" />
          <p className="mt-2 text-sm font-semibold text-foreground">{error ?? "Skill not found"}</p>
        </div>
      </div>
    );
  }

  const canEnable = skill.status !== "enabled" && skill.status !== "deprecated";
  const canDisable = skill.status === "enabled";
  const version = skill.latestVersion ?? skill.version;
  const canRun = skill.storedStatus === "enabled" || skill.storedStatus === "validated" || skill.storedStatus === "testing";
  const editable = skill.origin === "author";
  const tabs: Array<{ id: DetailTab; label: string }> = [
    { id: "versions", label: `Versions (${skill.versions.length})` },
    { id: "quality", label: "Quality" },
    { id: "evaluations", label: `Evaluations (${skill.evaluations.length})` },
    { id: "activity", label: `Activity (${skill.executions.length})` },
    { id: "reviews", label: `Reviews (${skill.reviews.length})` },
  ];

  const handleRun = () => {
    let parsed: Record<string, unknown>;
    if (rawMode || inputFields.length === 0) {
      try {
        parsed = runInput.trim() ? JSON.parse(runInput) : {};
      } catch {
        setInputError("Input must be valid JSON.");
        return;
      }
    } else {
      parsed = {};
      try {
        for (const [name, spec] of inputFields) {
          const type = spec.type ?? "string";
          if (type === "boolean") {
            if (boolValues[name]) parsed[name] = true;
            continue;
          }
          const raw = fieldValues[name];
          if (raw === undefined || raw.trim() === "") {
            if (requiredInputs.has(name)) parsed[name] = raw === undefined ? "" : raw;
            continue;
          }
          if (type === "number" || type === "integer") {
            const value = Number(raw);
            if (!Number.isFinite(value)) throw new Error(`${name} must be a number.`);
            parsed[name] = type === "integer" ? Math.trunc(value) : value;
          } else if (type === "array" || type === "object") {
            parsed[name] = JSON.parse(raw);
          } else {
            parsed[name] = raw;
          }
        }
      } catch (err) {
        setInputError(err instanceof Error ? err.message : "Invalid input.");
        return;
      }
    }
    setInputError(null);
    onRun(skill.id, parsed, runMode);
  };

  const inputCls =
    "w-full rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs text-foreground outline-none transition-colors focus:border-primary/40 focus-visible:ring-2 focus-visible:ring-primary/40";

  return (
    <div className="animate-fade-in-up">
      <BackButton onBack={onBack} label={backLabel} />

      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-medium tracking-tight text-foreground">{skill.name}</h2>
            <StatusBadge status={skill.status} />
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {skill.id} · v{version} · {skill.category}
          </p>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">{skill.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onViewInGraph && (
            <Button variant="outline" size="sm" className="cursor-pointer rounded-lg" onClick={() => onViewInGraph(skill.id)}>
              <Network size={13} /> View in Graph
            </Button>
          )}
          {onEdit && (
            <Button size="sm" className="cursor-pointer rounded-lg" onClick={() => onEdit(skill)} disabled={!isOperator}>
              <Pencil size={13} /> {editable ? "Edit" : "Copy & edit"}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          {/* Instructions are the core of a skill — always visible and editable in place. */}
          <Panel className="p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-medium text-foreground">Instructions</h3>
                <span className="font-mono text-[11px] text-muted-foreground">SKILL.md</span>
              </div>
              {!editingInstructions && onSaveInstructions && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 cursor-pointer rounded-lg"
                  onClick={() => {
                    setInstructionsDraft(skill.instructions ?? "");
                    setInstructionsError(null);
                    setEditingInstructions(true);
                  }}
                  disabled={!isOperator}
                >
                  <Pencil size={13} /> Edit
                </Button>
              )}
            </div>

            {editingInstructions ? (
              <div>
                {!editable && (
                  <p className="mb-2 text-[11px] text-muted-foreground">
                    Built-in skill — saving creates your own editable copy and opens it.
                  </p>
                )}
                <textarea
                  value={instructionsDraft}
                  onChange={(e) => setInstructionsDraft(e.target.value)}
                  rows={14}
                  spellCheck={false}
                  aria-label="Skill instructions"
                  className="min-h-[220px] w-full resize-y rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none transition-colors focus:border-primary/40 focus-visible:ring-2 focus-visible:ring-primary/40"
                />
                {instructionsError && <p className="mt-1.5 text-[11px] text-rose-300">{instructionsError}</p>}
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    className="cursor-pointer rounded-lg"
                    disabled={savingInstructions || !isOperator}
                    onClick={async () => {
                      if (!instructionsDraft.trim()) {
                        setInstructionsError("Instructions cannot be empty.");
                        return;
                      }
                      if (!onSaveInstructions) return;
                      setInstructionsError(null);
                      setSavingInstructions(true);
                      try {
                        await onSaveInstructions(skill, instructionsDraft);
                        setEditingInstructions(false);
                      } catch (err) {
                        setInstructionsError(err instanceof Error ? err.message : "Could not save instructions.");
                      } finally {
                        setSavingInstructions(false);
                      }
                    }}
                  >
                    {savingInstructions ? "Saving…" : editable ? "Save new version" : "Save as my copy"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="cursor-pointer rounded-lg"
                    disabled={savingInstructions}
                    onClick={() => {
                      setEditingInstructions(false);
                      setInstructionsError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : skill.instructions ? (
              <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground">
                {skill.instructions}
              </pre>
            ) : (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Info size={13} /> This skill is manifest-only (no prose procedure). Click Edit to add instructions.
              </p>
            )}
          </Panel>

          <Panel className="p-4">
            <h3 className="mb-3 text-sm font-medium text-foreground">Specification</h3>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <section>
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <CheckCircle2 size={13} className={skill.validation.ok ? "text-emerald-300" : "text-rose-300"} />
                  Validation
                  <span className={cn("font-normal", skill.validation.ok ? "text-emerald-300/90" : "text-rose-300/90")}>
                    {skill.validation.ok ? "passed" : "failed"}
                  </span>
                </div>
                <ul className="space-y-1">
                  {skill.validation.checks.map((check) => (
                    <li key={check.check} className="flex items-start gap-2 text-xs">
                      {check.ok ? (
                        <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-emerald-400" />
                      ) : (
                        <XCircle size={12} className="mt-0.5 shrink-0 text-rose-400" />
                      )}
                      <span className="min-w-0 text-muted-foreground">
                        <span className="text-foreground">{check.check}</span> — {check.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <section>
                <div className="mb-1.5 text-xs font-medium text-foreground">Contracts</div>
                <MetaRow label="Required tools">{skill.requiredTools.length ? skill.requiredTools.join(", ") : "none"}</MetaRow>
                {skill.dependencyGraph && skill.dependencyGraph.edges.length > 0 ? (
                  <div className="border-b border-border/10 py-1.5 last:border-0">
                    <p className="mb-1 text-[11px] text-muted-foreground">Dependencies (resolved)</p>
                    <ul className="space-y-0.5">
                      {skill.dependencyGraph.edges.map((edge, i) => (
                        <li key={`${edge.from}-${edge.to}-${i}`} className="flex items-center gap-2 text-xs">
                          <span
                            className={cn(
                              "rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                              edge.status === "ok"
                                ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
                                : edge.status === "optional"
                                  ? "border-white/10 text-muted-foreground"
                                  : "border-rose-400/25 bg-rose-400/10 text-rose-300",
                            )}
                          >
                            {edge.status}
                          </span>
                          <span className="text-foreground">{edge.to}</span>
                          {edge.resolvedVersion && <span className="text-muted-foreground">v{edge.resolvedVersion}</span>}
                          {edge.constraint && <span className="text-muted-foreground">({edge.constraint})</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <MetaRow label="Required skills">
                    {skill.requiredSkills.length ? skill.requiredSkills.map((d) => d.skillId).join(", ") : "none"}
                  </MetaRow>
                )}
                <MetaRow label="Permissions">{skill.permissions.length ? skill.permissions.join(", ") : "none"}</MetaRow>
                <MetaRow label="Limits">
                  {`${skill.limits.maxSteps} steps · ${formatDuration(skill.limits.timeoutMs)} · ${skill.limits.maxToolCalls} tool calls`}
                </MetaRow>
              </section>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-3 md:grid-cols-2">
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none text-foreground hover:text-primary">Input schema</summary>
                <div className="mt-2">
                  <SchemaView schema={skill.inputSchema} />
                </div>
              </details>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none text-foreground hover:text-primary">Output schema</summary>
                <div className="mt-2">
                  {skill.outputSchema ? (
                    <SchemaView schema={skill.outputSchema} />
                  ) : (
                    <p className="text-muted-foreground">No output schema declared.</p>
                  )}
                </div>
              </details>
            </div>
          </Panel>

          <Panel className="p-4">
            <div className="mb-3 flex flex-wrap gap-1 border-b border-white/[0.06] pb-2">
              {tabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setHistoryTab(item.id)}
                  aria-pressed={historyTab === item.id}
                  className={cn(
                    "h-8 cursor-pointer rounded-lg px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                    historyTab === item.id
                      ? "bg-white/[0.07] text-foreground"
                      : "text-muted-foreground hover:bg-white/[0.03] hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {historyTab === "versions" && (
              <>
                <HistoryList versions={skill.versions} onRollback={(v) => onLifecycle(skill.id, "rollback", v)} isOperator={isOperator} />
                <div className="mt-4 border-t border-white/[0.06] pt-3">
                  <h4 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <History size={13} className="text-muted-foreground" /> Patch versions
                  </h4>
                  <PatchVersionPanel skillId={skill.id} isOperator={isOperator} />
                </div>
              </>
            )}

            {historyTab === "quality" && (
              <div className="space-y-4">
                <SkillQualityPanel skillId={skill.id} version={version} />
                <div className="border-t border-white/[0.06] pt-3">
                  <h4 className="mb-2 text-xs font-medium text-foreground">Promotion evidence</h4>
                  <SkillPromotionEvidencePanel skillId={skill.id} version={version} />
                </div>
                <div className="border-t border-white/[0.06] pt-3">
                  <h4 className="mb-2 text-xs font-medium text-foreground">Compare versions</h4>
                  <SkillVersionComparisonPanel
                    skillId={skill.id}
                    versions={skill.versions.map((v) => v.version)}
                    current={version}
                  />
                </div>
              </div>
            )}

            {historyTab === "evaluations" && <EvaluationsList evaluations={skill.evaluations} />}
            {historyTab === "activity" && <ExecutionsList executions={skill.executions} />}
            {historyTab === "reviews" && <ReviewsList reviews={skill.reviews} />}
          </Panel>
        </div>

        <div className="space-y-4">
          {/* Run card */}
          <Panel className="p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">Run</h3>
              <select
                aria-label="Run mode"
                value={runMode}
                onChange={(e) => setRunMode(e.target.value)}
                className="h-8 rounded-lg border border-white/10 bg-white/[0.03] px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                {["interactive", "workflow", "agent", "scheduled", "evaluation"].map((mode) => (
                  <option key={mode} value={mode}>{mode}</option>
                ))}
              </select>
            </div>

            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-muted-foreground">Run input</span>
              {inputFields.length > 0 && (
                <div className="flex items-center gap-1 rounded-lg border border-white/10 p-0.5">
                  <button
                    type="button"
                    onClick={() => setRawMode(false)}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-0.5 text-[11px]",
                      !rawMode ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Form
                  </button>
                  <button
                    type="button"
                    onClick={() => setRawMode(true)}
                    className={cn(
                      "cursor-pointer rounded-md px-2 py-0.5 text-[11px]",
                      rawMode ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    JSON
                  </button>
                </div>
              )}
            </div>

            {rawMode || inputFields.length === 0 ? (
              <textarea
                value={runInput}
                onChange={(e) => setRunInput(e.target.value)}
                rows={3}
                spellCheck={false}
                aria-label="Run input JSON"
                className={cn(inputCls, "font-mono")}
                placeholder='{"symbol": "AAPL", "market": "US"}'
              />
            ) : (
              <div className="space-y-2">
                {inputFields.map(([name, spec]) => {
                  const type = spec.type ?? "string";
                  const required = requiredInputs.has(name);
                  return (
                    <label key={name} className="block">
                      <span className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                        {name}
                        <span className="font-mono font-normal text-muted-foreground">{type}</span>
                        {required && <span className="text-rose-300">required</span>}
                      </span>
                      {spec.description && (
                        <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{spec.description}</span>
                      )}
                      {type === "boolean" ? (
                        <input
                          type="checkbox"
                          checked={boolValues[name] ?? false}
                          onChange={(e) => setBoolValues((v) => ({ ...v, [name]: e.target.checked }))}
                          className="mt-1.5 h-3.5 w-3.5 cursor-pointer accent-[var(--brand)]"
                        />
                      ) : type === "array" || type === "object" ? (
                        <textarea
                          value={fieldValues[name] ?? ""}
                          onChange={(e) => setFieldValues((v) => ({ ...v, [name]: e.target.value }))}
                          rows={2}
                          spellCheck={false}
                          placeholder={type === "array" ? '["a", "b"]' : '{"key": "value"}'}
                          className={cn(inputCls, "mt-1 font-mono")}
                        />
                      ) : (
                        <input
                          type={type === "number" || type === "integer" ? "number" : "text"}
                          value={fieldValues[name] ?? ""}
                          onChange={(e) => setFieldValues((v) => ({ ...v, [name]: e.target.value }))}
                          className={cn(inputCls, "mt-1")}
                        />
                      )}
                    </label>
                  );
                })}
              </div>
            )}
            {inputError && <p className="mt-1.5 text-[11px] text-rose-300">{inputError}</p>}

            <div className="mt-3 flex justify-end">
              <Button size="sm" className="cursor-pointer rounded-lg" onClick={handleRun} disabled={!canRun}>
                <Play size={13} /> Run
              </Button>
            </div>
          </Panel>

          {/* Details + lifecycle */}
          <Panel className="p-4">
            <h3 className="mb-2 text-sm font-medium text-foreground">Details</h3>
            <MetaRow label="Status"><StatusBadge status={skill.status} /></MetaRow>
            <MetaRow label="Risk"><RiskBadge risk={skill.riskLevel} /></MetaRow>
            <MetaRow label="Evaluation"><EvalBadge status={skill.evaluationStatus} /></MetaRow>
            <MetaRow label="Origin">{skill.origin}{skill.sourceRunId ? ` · ${skill.sourceRunId}` : ""}</MetaRow>
            <MetaRow label="Author">{skill.author}</MetaRow>
            <MetaRow label="Runtime">{skill.compatibleRuntime}</MetaRow>
            {skill.deprecation && <MetaRow label="Deprecation">{skill.deprecation.reason}</MetaRow>}

            <div className="mt-3 flex flex-wrap gap-2 border-t border-white/[0.06] pt-3">
              <Button
                variant="outline"
                size="sm"
                className="cursor-pointer rounded-lg"
                onClick={() => onEvaluate(skill.id, version)}
              >
                <FlaskConical size={13} /> Evaluate
              </Button>
              {canEnable && (
                <Button
                  variant="outline"
                  size="sm"
                  className="cursor-pointer rounded-lg"
                  onClick={() => onLifecycle(skill.id, "enable")}
                  disabled={!isOperator}
                >
                  <Power size={13} /> Enable
                </Button>
              )}
              {canDisable && (
                <Button
                  variant="outline"
                  size="sm"
                  className="cursor-pointer rounded-lg"
                  onClick={() => onLifecycle(skill.id, "disable")}
                  disabled={!isOperator}
                >
                  <Power size={13} /> Disable
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                className="cursor-pointer rounded-lg text-rose-300"
                onClick={() => onLifecycle(skill.id, "deprecate")}
                disabled={!isOperator || skill.status === "deprecated"}
              >
                <XCircle size={13} /> Deprecate
              </Button>
              {editable && onDelete && (
                <Button
                  variant="outline"
                  size="sm"
                  className="cursor-pointer rounded-lg text-rose-300"
                  onClick={async () => {
                    if (await confirmDialog({ title: `Delete ${skill.name}?`, description: "This cannot be undone.", tone: "danger" })) {
                      onDelete(skill.id);
                    }
                  }}
                  disabled={!isOperator}
                >
                  <Trash2 size={13} /> Delete
                </Button>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

const PATCH_ACTIONS = [
  { action: "evaluate" as const, label: "Evaluate" },
  { action: "activate" as const, label: "Activate" },
  { action: "promote" as const, label: "Promote" },
  { action: "auto-rollback-check" as const, label: "Rollback check" },
];

function PatchVersionPanel({ skillId, isOperator }: { skillId: string; isOperator: boolean }) {
  const [versions, setVersions] = useState<SkillVersionHistoryEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getSkillVersionHistory(skillId)
      .then((data) => { if (active) setVersions(data.versions ?? []); })
      .catch(() => { if (active) setVersions([]); });
    return () => { active = false; };
  }, [skillId]);

  const run = async (version: string, action: typeof PATCH_ACTIONS[number]["action"]) => {
    setBusy(`${version}:${action}`);
    setMessage(null);
    try {
      const result = await skillVersionAction(skillId, version, action);
      setMessage(result.success === false ? `Error: ${result.error ?? action} failed` : `${action} OK`);
      const refreshed = await getSkillVersionHistory(skillId);
      setVersions(refreshed.versions ?? []);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "action failed");
    } finally {
      setBusy(null);
    }
  };

  const patched = versions.filter((v) => v.patch || v.canaryState || v.status === "rolled_back");
  if (!patched.length) {
    return (
      <p className="text-xs text-muted-foreground">
        No self-improvement patch versions. Background reviews may propose one after a failed skill run.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {message && <p className="text-xs text-foreground">{message}</p>}
      {patched.map((v) => {
        const eligibleActions = v.status === "canary"
          ? PATCH_ACTIONS.filter((a) => a.action === "promote" || a.action === "auto-rollback-check")
          : v.status === "rolled_back" || v.status === "active" || v.status === "enabled"
            ? []
            : PATCH_ACTIONS;
        return (
          <div key={v.version} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono font-medium text-foreground">{v.version}</span>
              <StatusBadge status={v.status} />
              <EvalBadge status={v.evaluationStatus ?? "not_evaluated"} />
              {v.isActive && <span className="rounded-md border border-emerald-400/30 px-1.5 py-0.5 text-[10px] text-emerald-300">active</span>}
              {v.canaryState && <span className="rounded-md border border-cyan-400/30 px-1.5 py-0.5 text-[10px] text-cyan-300">canary: {v.canaryState}</span>}
              {v.baseVersion && <span className="text-muted-foreground">from {v.baseVersion}</span>}
              {v.patchAuthor && <span className="text-muted-foreground">author: {v.patchAuthor}</span>}
              {v.activatedAt && <span className="text-emerald-300">activated {formatWhen(v.activatedAt)}</span>}
              {v.rolledBackAt && <span className="text-rose-300">rolled back {formatWhen(v.rolledBackAt)}</span>}
            </div>
            {v.patchSummary && <p className="mt-1 text-xs text-muted-foreground">{v.patchSummary}</p>}
            {v.patch?.operations?.length ? (
              <div className="mt-2 rounded-lg border border-white/[0.08] bg-white/[0.02] p-2 font-mono text-[11px]">
                {v.patch.operations.map((op, i) => (
                  <p key={i} className={cn(op.op === "add" ? "text-emerald-300" : op.op === "remove" ? "text-rose-300" : "text-sky-300")}>
                    {op.op === "add" ? "+ " : op.op === "remove" ? "- " : "~ "}{op.path}
                    {op.value !== undefined ? ` = ${JSON.stringify(op.value)}` : ""}
                  </p>
                ))}
              </div>
            ) : null}
            {(v.patch?.evidenceRuns?.length || v.patch?.regressionCases?.length) ? (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {(v.patch?.evidenceRuns ?? []).map((run) => (
                  <span key={run} className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">evidence {run.slice(0, 12)}</span>
                ))}
                {(v.patch?.regressionCases ?? []).map((rc) => (
                  <span key={rc} className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">regression {rc.slice(0, 18)}</span>
                ))}
              </div>
            ) : null}
            {isOperator && eligibleActions.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {eligibleActions.map((a) => (
                  <button
                    key={a.action}
                    onClick={() => run(v.version, a.action)}
                    disabled={busy !== null}
                    className="cursor-pointer rounded-lg border border-white/10 px-2.5 py-1 text-[11px] hover:bg-white/[0.04] disabled:cursor-default disabled:opacity-40"
                  >
                    {busy === `${v.version}:${a.action}` ? "…" : a.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function BackButton({ onBack, label = "Back to library" }: { onBack: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="mb-4 flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft size={14} /> {label}
    </button>
  );
}

function SchemaView({ schema }: { schema: Record<string, unknown> }) {
  const props = (schema.properties ?? {}) as Record<string, { type?: string; description?: string }>;
  const required = (schema.required as string[]) ?? [];
  const entries = Object.entries(props);
  if (!entries.length) return <p className="text-xs text-muted-foreground">No fields declared.</p>;
  return (
    <ul className="space-y-1">
      {entries.map(([name, spec]) => (
        <li key={name} className="flex items-start gap-2 text-xs">
          <span className="shrink-0 font-mono text-foreground">{name}{required.includes(name) ? "*" : ""}</span>
          <span className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-muted-foreground">{spec.type ?? "any"}</span>
          {spec.description && <span className="min-w-0 text-muted-foreground">{spec.description}</span>}
        </li>
      ))}
    </ul>
  );
}

function HistoryList({
  versions, onRollback, isOperator,
}: {
  versions: SkillDetailType["versions"];
  onRollback: (version: string) => void;
  isOperator: boolean;
}) {
  const pagination = usePagination(versions, 10);
  if (!versions.length) return <p className="text-xs text-muted-foreground">No versions recorded.</p>;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[11px] text-muted-foreground">
              <th className="py-1.5 pr-3 font-normal">Version</th>
              <th className="py-1.5 pr-3 font-normal">Status</th>
              <th className="py-1.5 pr-3 font-normal">Evaluation</th>
              <th className="py-1.5 pr-3 font-normal">Hash</th>
              <th className="py-1.5 pr-3 font-normal">Created</th>
              <th className="py-1.5" />
            </tr>
          </thead>
          <tbody>
            {pagination.pageItems.map((v) => (
              <tr key={v.version} className="border-t border-white/[0.06]">
                <td className="py-2 pr-3 font-mono text-foreground">{v.version}</td>
                <td className="py-2 pr-3"><StatusBadge status={v.status} /></td>
                <td className="py-2 pr-3"><EvalBadge status={v.evaluationStatus} /></td>
                <td className="py-2 pr-3 font-mono text-muted-foreground">{v.contentHash.slice(0, 10)}</td>
                <td className="py-2 pr-3 text-muted-foreground">{formatWhen(v.createdAt)}</td>
                <td className="py-2 text-right">
                  <button
                    onClick={() => onRollback(v.version)}
                    disabled={!isOperator}
                    className="cursor-pointer text-[11px] text-primary hover:underline disabled:cursor-default disabled:opacity-40 disabled:no-underline"
                  >
                    Set latest
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PaginationFooter pagination={pagination} label="versions" />
    </>
  );
}

function EvaluationsList({ evaluations }: { evaluations: SkillDetailType["evaluations"] }) {
  const pagination = usePagination(evaluations, 10);
  if (!evaluations.length) return <p className="text-xs text-muted-foreground">Not evaluated yet.</p>;
  return (
    <>
      <div className="space-y-2">
        {pagination.pageItems.map((evaluation) => (
          <div key={evaluation.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                v{evaluation.version} · <EvalBadge status={evaluation.status} />
              </span>
              <span className="text-[11px] text-muted-foreground">{formatWhen(evaluation.createdAt)}</span>
            </div>
            {evaluation.summary && <p className="mt-1 text-xs text-muted-foreground">{evaluation.summary}</p>}
            <div className="mt-1.5 flex flex-wrap gap-1">
              {evaluation.dimensions.map((dimension) => (
                <span
                  key={dimension.name}
                  title={dimension.detail}
                  className={cn(
                    "rounded-md px-1.5 py-0.5 text-[10px] font-medium",
                    dimension.status === "passed"
                      ? "bg-emerald-400/10 text-emerald-300"
                      : dimension.status === "failed"
                        ? "bg-rose-400/10 text-rose-300"
                        : "bg-amber-400/10 text-amber-300",
                  )}
                >
                  {dimension.name}{dimension.mandatory ? "*" : ""}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      <PaginationFooter pagination={pagination} label="evaluations" />
    </>
  );
}

function ExecutionsList({ executions }: { executions: SkillDetailType["executions"] }) {
  const pagination = usePagination(executions, 10);
  if (!executions.length) return <p className="text-xs text-muted-foreground">No executions yet.</p>;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[11px] text-muted-foreground">
              <th className="py-1.5 pr-3 font-normal">Run</th>
              <th className="py-1.5 pr-3 font-normal">Mode</th>
              <th className="py-1.5 pr-3 font-normal">Status</th>
              <th className="py-1.5 pr-3 font-normal">Duration</th>
              <th className="py-1.5 pr-3 font-normal">When</th>
            </tr>
          </thead>
          <tbody>
            {pagination.pageItems.map((execution) => (
              <tr key={execution.id} className="border-t border-white/[0.06]">
                <td className="max-w-[160px] truncate py-2 pr-3 font-mono text-muted-foreground">{execution.runId}</td>
                <td className="py-2 pr-3 text-muted-foreground">{execution.executionMode}</td>
                <td className="py-2 pr-3">
                  <span className={cn("text-[11px] font-medium", execution.status === "completed" ? "text-emerald-300" : "text-rose-300")}>
                    {execution.status}
                  </span>
                </td>
                <td className="py-2 pr-3 text-muted-foreground">{formatDuration(execution.durationMs)}</td>
                <td className="py-2 pr-3 text-muted-foreground">{formatWhen(execution.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PaginationFooter pagination={pagination} label="executions" />
    </>
  );
}

function ReviewsList({ reviews }: { reviews: SkillDetailType["reviews"] }) {
  const pagination = usePagination(reviews, 10);
  if (!reviews.length) return <p className="text-xs text-muted-foreground">No reviews yet.</p>;
  return (
    <>
      <ul className="space-y-1.5">
        {pagination.pageItems.map((review) => (
          <li key={review.id} className="flex items-start gap-2 text-xs">
            <span className="shrink-0 font-medium text-foreground">{review.decision}</span>
            <span className="min-w-0 text-muted-foreground">
              v{review.version} · {review.notes || "—"} · {formatWhen(review.createdAt)}
            </span>
          </li>
        ))}
      </ul>
      <PaginationFooter pagination={pagination} label="reviews" />
    </>
  );
}
