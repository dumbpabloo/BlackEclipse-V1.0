"use client";

// ── Skill authoring form — create/edit/copy a skill ─────────────────────────
// Validates on the client for fast feedback, but the server is authoritative:
// the manifest, safe permissions, and real tools are all re-checked in Python.
// Built-in skills stay read-only; "Copy & edit" prefills this form so saving
// creates the user's own editable skill.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Eye, Loader2, PencilLine, Save, X } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  getAuthoringMeta, createUserSkill, updateUserSkill,
  type AuthoringMeta, type AuthorSkillInput,
} from "@/lib/harness/clients/skills-browser";
import type { SkillDetail } from "@/lib/harness/skills-types";
import { GuidedLearn } from "./guided-learn";

interface Draft {
  skillId: string;
  name: string;
  description: string;
  category: string;
  instructions: string;
  tags: string;
  requiredTools: string[];
  permissions: string[];
  riskLevel: string;
}

const EMPTY: Draft = {
  skillId: "", name: "", description: "", category: "research",
  instructions: "", tags: "", requiredTools: [], permissions: ["data.read", "analysis.execute"],
  riskLevel: "low",
};

function fromDetail(skill: SkillDetail): Draft {
  return {
    skillId: skill.id,
    name: skill.name,
    description: skill.description,
    category: skill.category,
    instructions: skill.instructions ?? "",
    tags: (skill.tags ?? []).join(", "),
    requiredTools: [...(skill.requiredTools ?? [])],
    permissions: [...(skill.permissions ?? [])],
    riskLevel: skill.riskLevel,
  };
}

const selectCls =
  "w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-foreground outline-none transition-colors focus:border-primary/40 focus-visible:ring-2 focus-visible:ring-primary/40";

interface StarterTemplate {
  id: string;
  label: string;
  draft: Partial<Draft>;
}

const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: "blank",
    label: "Blank",
    draft: {},
  },
  {
    id: "research",
    label: "Research & Cite",
    draft: {
      name: "Research brief with citations",
      description: "Research an instrument or topic and return a concise brief with cited sources.",
      category: "research",
      tags: "research, citations",
      riskLevel: "low",
      permissions: ["data.read", "research.read", "analysis.execute", "report.generate"],
      instructions:
        "1. Restate the objective and the instrument/topic in one line.\n2. Retrieve the latest primary sources (filings, news, market data).\n3. Separate facts from interpretation; mark any missing data as UNAVAILABLE.\n4. Summarize the key takeaways in 5 bullets or fewer.\n5. Cite every source with its name and timestamp.",
    },
  },
  {
    id: "earnings",
    label: "Earnings / Filing Summary",
    draft: {
      name: "Earnings call summary",
      description: "Summarize the latest earnings call or filing with key figures and sources.",
      category: "finance",
      tags: "earnings, filings, summary",
      riskLevel: "low",
      permissions: ["data.read", "research.read", "analysis.execute", "report.generate"],
      instructions:
        "1. Identify the company, period and filing/call source.\n2. Pull headline revenue, margin, guidance and one-off items; never estimate missing figures — mark them UNAVAILABLE.\n3. Note management commentary and risks.\n4. Produce a structured summary: Headline, Key figures, Guidance, Risks, Sources.\n5. Cite the source document and timestamp for every figure.",
    },
  },
  {
    id: "quality",
    label: "Quality Check",
    draft: {
      name: "Output quality check",
      description: "Review an output against a checklist and report concrete defects.",
      category: "quality",
      tags: "quality, review, checklist",
      riskLevel: "low",
      permissions: ["data.read", "analysis.execute", "report.generate"],
      instructions:
        "1. Read the target output and the stated objective.\n2. Check: missing data labelled UNAVAILABLE, every numeric claim sourced, no fabricated figures, units and dates explicit.\n3. List each defect with its location and severity (high/medium/low).\n4. Return PASS only when no high/medium defects remain; otherwise FAIL with the defect list.",
    },
  },
];

/** Render the instruction editor content as a lightweight Markdown preview. */
function InstructionPreview({ text }: { text: string }) {
  if (!text.trim()) {
    return <p className="text-xs text-muted-foreground">Nothing to preview yet.</p>;
  }
  return (
    <div className="space-y-1.5 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2.5 text-xs leading-relaxed text-foreground">
      {text.split("\n").map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={index} className="h-1" />;
        const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
        if (heading) {
          const level = heading[1].length;
          return (
            <p
              key={index}
              className={cn(
                "font-semibold text-foreground",
                level <= 1 ? "text-sm" : level === 2 ? "text-[13px]" : "text-xs",
              )}
            >
              {heading[2]}
            </p>
          );
        }
        const bullet = /^[-*]\s+(.*)$/.exec(trimmed);
        if (bullet) {
          return (
            <p key={index} className="flex gap-2 pl-1 text-muted-foreground">
              <span aria-hidden="true">•</span>
              <span>{bullet[1]}</span>
            </p>
          );
        }
        return <p key={index} className="text-muted-foreground">{line}</p>;
      })}
    </div>
  );
}

export function SkillAuthorForm({
  editing,
  template,
  initialMode = "write",
  isOperator = false,
  onClose,
  onSaved,
  onOpenDraft,
}: {
  editing?: SkillDetail | null;
  template?: SkillDetail | null;
  initialMode?: "write" | "learn";
  isOperator?: boolean;
  onClose: () => void;
  onSaved: (skillId: string) => void;
  onOpenDraft?: (skillId: string) => void;
}) {
  const [meta, setMeta] = useState<AuthoringMeta | null>(null);
  const [draft, setDraft] = useState<Draft>(() => {
    if (editing) return fromDetail(editing);
    if (template) return { ...fromDetail(template), skillId: "", name: `${template.name} copy` };
    return { ...EMPTY };
  });
  const [mode, setMode] = useState<"write" | "learn">(
    editing || template ? "write" : initialMode,
  );
  const [templateId, setTemplateId] = useState("blank");
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Portal to <body> only after mount (SSR-safe).
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    getAuthoringMeta().then(setMeta).catch(() => setMeta(null));
  }, []);

  // If the screen requests a different create mode while the drawer is already
  // open (e.g. a `skills.learn` deep link), follow it. User toggles are not
  // affected because `initialMode` stays stable across re-renders.
  useEffect(() => {
    if (!editing && !template && initialMode) setMode(initialMode);
  }, [initialMode, editing, template]);

  // Escape closes the drawer, matching every other modal in the app.
  useEffect(() => {
    if (!mounted) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mounted, onClose]);

  const isEdit = Boolean(editing);
  const isClone = Boolean(template);
  const isNew = !isEdit && !isClone;
  const title = isEdit ? "Edit skill" : isClone ? "Copy & edit skill" : "Create skill";
  const description = isEdit
    ? "Saving creates a new version; the current version stays in history."
    : isClone
      ? "Built-in skills stay unchanged. Saving creates your own editable copy."
      : "Write a reusable procedure, start from a template, or learn one from a run or document.";

  const applyTemplate = (id: string) => {
    const tpl = STARTER_TEMPLATES.find((t) => t.id === id) ?? STARTER_TEMPLATES[0];
    setTemplateId(tpl.id);
    setDraft({ ...EMPTY, ...tpl.draft, skillId: "" });
    setPreview(false);
    setError(null);
  };

  const submit = async () => {
    setError(null);
    if (!draft.name.trim()) { setError("Name is required."); return; }
    if (!draft.instructions.trim()) { setError("Instructions are required — they are the procedure."); return; }
    if (draft.requiredTools.length > 0 && !meta) {
      setError("Tool list unavailable; retry once the runtime is ready."); return;
    }
    setSaving(true);
    const payload: AuthorSkillInput = {
      name: draft.name.trim(),
      description: draft.description.trim(),
      instructions: draft.instructions,
      category: draft.category,
      tags: draft.tags.split(",").map((t) => t.trim()).filter(Boolean),
      requiredTools: draft.requiredTools,
      permissions: draft.permissions,
      riskLevel: draft.riskLevel,
      skillId: isEdit ? draft.skillId : undefined,
    };
    try {
      const result = isEdit
        ? await updateUserSkill(draft.skillId, payload)
        : await createUserSkill(payload);
      onSaved(result.skillId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the skill.");
    } finally {
      setSaving(false);
    }
  };

  const toggleTool = (tool: string) => {
    setDraft((d) => ({
      ...d,
      requiredTools: d.requiredTools.includes(tool)
        ? d.requiredTools.filter((t) => t !== tool)
        : [...d.requiredTools, tool],
    }));
  };
  const togglePermission = (permission: string) => {
    setDraft((d) => ({
      ...d,
      permissions: d.permissions.includes(permission)
        ? d.permissions.filter((p) => p !== permission)
        : [...d.permissions, permission],
    }));
  };

  // The drawer must render at <body>, not inside the main glass container: that
  // container is a backdrop root (blur/transform), which would scope the fixed
  // positioning and trap the panel under the app header.
  const overlay = (
    <div
      className="fixed inset-0 z-[100] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? "Edit skill" : isClone ? "Copy and edit skill" : "Create skill"}
    >
      <div className="fixed inset-0 bg-black/40" onClick={onClose} />
      <div className="relative h-full w-full max-w-2xl overflow-y-auto border-l border-white/10 bg-[#0A0B0B]">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0A0B0B]/95 px-5 py-3 backdrop-blur">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p>
          </div>
          <button
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {isNew && (
            <div
              className="inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
              role="group"
              aria-label="Create mode"
            >
              {([
                { id: "write" as const, label: "Write / Template", icon: PencilLine },
                { id: "learn" as const, label: "Learn from Source", icon: Eye },
              ]).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={mode === item.id}
                    onClick={() => { setMode(item.id); setError(null); }}
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                      mode === item.id
                        ? "bg-white/[0.07] text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon size={13} /> {item.label}
                  </button>
                );
              })}
            </div>
          )}

          {mode === "learn" && isNew ? (
            <GuidedLearn
              embedded
              isOperator={isOperator}
              onOpenDraft={(id) => onOpenDraft?.(id)}
            />
          ) : (
          <>
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-400/25 bg-rose-400/5 p-3 text-xs text-rose-200">
              <AlertCircle size={14} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {isNew && (
            <section className="space-y-2">
              <h4 className="text-[11px] font-medium text-muted-foreground">Starter templates</h4>
              <div className="flex flex-wrap gap-1.5">
                {STARTER_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    aria-pressed={templateId === tpl.id}
                    onClick={() => applyTemplate(tpl.id)}
                    className={cn(
                      "cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] transition-colors",
                      templateId === tpl.id
                        ? "border-primary/40 bg-primary/15 text-primary"
                        : "border-white/10 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-3">
            <h4 className="text-[11px] font-medium text-muted-foreground">Basics</h4>
            <Field label="Name" hint="What the skill does, e.g. “Earnings call summary”.">
              <Input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Earnings call summary"
                className="h-9 rounded-lg border-white/10 bg-white/[0.03] text-xs"
                disabled={isEdit}
              />
            </Field>
            <Field label="Description" hint="One line the agent sees when discovering skills.">
              <Input
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="Summarize the latest earnings call with sources."
                className="h-9 rounded-lg border-white/10 bg-white/[0.03] text-xs"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Category">
                <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} className={cn(selectCls, "capitalize")}>
                  {(meta?.categories ?? ["research", "quality", "finance", "system"]).map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Risk level">
                <select value={draft.riskLevel} onChange={(e) => setDraft({ ...draft, riskLevel: e.target.value })} className={cn(selectCls, "capitalize")}>
                  {(meta?.riskLevels ?? ["low", "medium"]).map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Tags" hint="Comma-separated, optional.">
              <Input
                value={draft.tags}
                onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
                placeholder="earnings, summary"
                className="h-9 rounded-lg border-white/10 bg-white/[0.03] text-xs"
              />
            </Field>
          </section>

          <section className="space-y-3 border-t border-white/[0.06] pt-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[11px] font-medium text-muted-foreground">Procedure</h4>
              <div
                className="inline-flex rounded-md border border-white/10 bg-white/[0.02] p-0.5"
                role="group"
                aria-label="Instructions editor mode"
              >
                {([
                  { id: false, label: "Write" },
                  { id: true, label: "Preview" },
                ] as const).map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    aria-pressed={preview === item.id}
                    onClick={() => setPreview(item.id)}
                    className={cn(
                      "h-7 cursor-pointer rounded px-2 text-[11px] transition-colors",
                      preview === item.id
                        ? "bg-white/[0.07] text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <Field label="Instructions" hint="The step-by-step procedure the agent follows (SKILL.md).">
              {preview ? (
                <InstructionPreview text={draft.instructions} />
              ) : (
                <textarea
                  value={draft.instructions}
                  onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
                  rows={12}
                  placeholder={"1. Retrieve the latest news for the instrument.\n2. Summarize the key facts.\n3. Cite every source."}
                  className="w-full rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none transition-colors focus:border-primary/40 focus-visible:ring-2 focus-visible:ring-primary/40"
                />
              )}
            </Field>
          </section>

          <section className="space-y-3 border-t border-white/[0.06] pt-4">
            <h4 className="text-[11px] font-medium text-muted-foreground">Access</h4>
            <Field label="Tools this skill may use" hint="Only these tools are available while the skill runs.">
              {meta ? (
                <div className="flex flex-wrap gap-1.5">
                  {meta.tools.map((tool) => (
                    <button
                      key={tool}
                      type="button"
                      onClick={() => toggleTool(tool)}
                      className={cn(
                        "cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors",
                        draft.requiredTools.includes(tool)
                          ? "border-primary/40 bg-primary/15 text-primary"
                          : "border-white/10 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {tool}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Loading tools…</p>
              )}
            </Field>
            <Field label="Permissions" hint="Limited to the safe, read-only set. Financial-execution permissions are never allowed.">
              <div className="flex flex-wrap gap-1.5">
                {(meta?.permissions ?? ["data.read", "research.read", "analysis.execute", "report.generate"]).map((permission) => (
                  <button
                    key={permission}
                    type="button"
                    onClick={() => togglePermission(permission)}
                    className={cn(
                      "cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors",
                      draft.permissions.includes(permission)
                        ? "border-primary/40 bg-primary/15 text-primary"
                        : "border-white/10 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {permission}
                  </button>
                ))}
              </div>
            </Field>
          </section>

          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-4">
            <Button size="sm" className="cursor-pointer rounded-lg" disabled={saving} onClick={submit}>
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {isEdit ? "Save new version" : isClone ? "Create copy" : "Create skill"}
            </Button>
            <Button size="sm" variant="outline" className="cursor-pointer rounded-lg" onClick={onClose}>
              Cancel
            </Button>
          </div>
          </>
          )}
        </div>
      </div>
    </div>
  );

  if (!mounted) return null;
  return createPortal(overlay, document.body);
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {hint && <span className="mb-1.5 mt-0.5 block text-[11px] text-muted-foreground">{hint}</span>}
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}
