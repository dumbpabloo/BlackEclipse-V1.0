"use client";

// ── Skills Library — search, filters, cards / dense table ───────────────────
// The management view of the Skill Control Room. Discovery metadata only; the
// detailed instructions load on the Skill Detail view (progressive disclosure).
// Inline actions (Enable/Disable, Edit, View in Graph) avoid a drill-down for
// routine management.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  LayoutGrid, Loader2, Network, Pencil, Power, Rocket, Search, ShieldAlert, Table2,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PaginationFooter, usePagination } from "@/components/ui/pagination";
import { cn } from "@/lib/utils";
import type { SkillSummary } from "@/lib/harness/skills-types";
import {
  LIBRARY_ORIGINS,
  libraryHref,
  parseLibraryView,
  skillOriginBucket,
  type LibraryOrigin,
  type LibrarySort,
  type LibraryViewMode,
} from "@/lib/skills/library-view";
import { EmptyState, ErrorState, LoadingState } from "./skill-ui";

const RISKS = ["all", "low", "medium", "high", "critical"] as const;
const SORTS: { id: LibrarySort; label: string }[] = [
  { id: "name", label: "Name" },
  { id: "status", label: "Status" },
  { id: "risk", label: "Risk" },
  { id: "updated", label: "Updated" },
];

const ORIGIN_LABEL: Record<LibraryOrigin, string> = {
  all: "All",
  learned: "Learned by Eclipse",
  yours: "Yours",
  builtin: "Built-in",
  project: "Project",
};

const ORIGIN_TEXT: Record<string, string> = {
  learned: "text-violet-300/90",
  yours: "text-emerald-300/90",
  builtin: "text-muted-foreground",
  project: "text-sky-300/90",
};

const CATEGORY_LABEL: Record<string, string> = {
  all: "All categories",
  research: "Research",
  quality: "Quality",
  finance: "Finance",
  system: "System",
};

const RISK_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

const RISK_TEXT: Record<string, string> = {
  low: "text-emerald-300/90",
  medium: "text-amber-300/90",
  high: "text-orange-300/90",
  critical: "text-rose-300/90",
};

const EVAL_TEXT: Record<string, string> = {
  passed: "text-emerald-300/90",
  failed: "text-rose-300/90",
  blocked: "text-rose-300/90",
  needs_review: "text-amber-300/90",
};

const STATUS_DOT: Record<string, string> = {
  enabled: "bg-emerald-400",
  active: "bg-emerald-400",
  draft: "bg-slate-400",
  evaluating: "bg-sky-400",
  testing: "bg-sky-400",
  canary: "bg-cyan-400",
  review: "bg-amber-400",
  validated: "bg-violet-400",
  approved: "bg-violet-400",
  disabled: "bg-muted-foreground/40",
  deprecated: "bg-orange-400",
  archived: "bg-slate-400",
  superseded: "bg-orange-400",
  rolled_back: "bg-rose-400",
  rejected: "bg-rose-400",
};

const selectCls =
  "h-9 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50";

export function SkillLibrary({
  skills,
  loading,
  error,
  loadErrors,
  duplicates,
  projectNotices = [],
  isOperator = false,
  onOpen,
  onStartHere,
  onBulkLifecycle,
  onLifecycle,
  onEdit,
  onViewInGraph,
  originSeed = null,
  resetSeed = null,
}: {
  skills: SkillSummary[];
  loading: boolean;
  error: string | null;
  loadErrors: string[];
  duplicates: string[];
  projectNotices?: string[];
  isOperator?: boolean;
  onOpen: (id: string) => void;
  onRefresh?: () => void;
  onAdd?: () => void;
  onStartHere?: () => void;
  onBulkLifecycle?: (ids: string[], action: "enable" | "disable") => Promise<void>;
  onLifecycle?: (id: string, action: "enable" | "disable") => void | Promise<void>;
  onEdit?: (skill: SkillSummary) => void;
  onViewInGraph?: (skillId: string) => void;
  /** External origin selection (e.g. clicking a metric in the screen header). */
  originSeed?: { origin: LibraryOrigin; nonce: number } | null;
  /** Increment to clear every library filter (clicking the Manage Skills tab). */
  resetSeed?: number | null;
}) {
  // Hydrate from the URL so a reload / shared link / Cmd-click restores the
  // exact view instead of dropping the user back on an unfiltered grid.
  const initialView = useMemo(
    () => parseLibraryView(typeof window === "undefined" ? "" : window.location.search),
    [],
  );
  const [query, setQuery] = useState(initialView.query);
  const [category, setCategory] = useState<string>(initialView.category);
  const [status, setStatus] = useState<string>(initialView.status);
  const [risk, setRisk] = useState<string>(initialView.risk);
  const [origin, setOrigin] = useState<LibraryOrigin>(initialView.origin);
  const [sort, setSort] = useState<LibrarySort>(initialView.sort);
  const [viewMode, setViewMode] = useState<LibraryViewMode>(initialView.view);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<string | null>(null);

  // An external metric click changes the origin filter without remounting.
  // The ref is seeded with the current nonce so a remount restores the URL's
  // origin (the user's last pill choice) instead of replaying a stale click.
  const appliedOriginNonce = useRef<number | null>(originSeed?.nonce ?? null);
  useEffect(() => {
    if (!originSeed) return;
    if (appliedOriginNonce.current === originSeed.nonce) return;
    appliedOriginNonce.current = originSeed.nonce;
    setOrigin(originSeed.origin);
  }, [originSeed]);

  // Clicking the Manage Skills tab while already on the library resets every
  // filter through this seed (a fresh mount hydrates defaults from the URL).
  const appliedReset = useRef<number | null>(resetSeed ?? null);
  useEffect(() => {
    if (resetSeed == null) return;
    if (appliedReset.current === resetSeed) return;
    appliedReset.current = resetSeed;
    setQuery("");
    setCategory("all");
    setStatus("all");
    setRisk("all");
    setOrigin("all");
    setSelected(new Set());
  }, [resetSeed]);

  const selectedIds = useMemo(
    () => Array.from(selected).filter((id) => skills.some((skill) => skill.id === id)),
    [selected, skills],
  );

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runBulk = async (action: "enable" | "disable") => {
    if (!onBulkLifecycle || selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      await onBulkLifecycle(selectedIds, action);
      setSelected(new Set());
    } finally {
      setBulkBusy(false);
    }
  };

  const runRowLifecycle = async (skill: SkillSummary) => {
    if (!onLifecycle) return;
    setRowBusy(skill.id);
    try {
      await onLifecycle(skill.id, skill.status === "enabled" ? "disable" : "enable");
    } finally {
      setRowBusy(null);
    }
  };

  // Keep the URL in step with the view. `replaceState` avoids a history entry
  // per keystroke; the shell preserves this URL while the Skills tab is active.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const href = libraryHref(
      { query, category, status, risk, origin, sort, view: viewMode },
      {},
      window.location.pathname,
    );
    if (`${window.location.pathname}${window.location.search}` !== href) {
      window.history.replaceState(null, "", href);
    }
  }, [query, category, status, risk, origin, sort, viewMode]);

  // Derive the filter options from the registry itself, so a status the runtime
  // adds (canary, review, superseded…) can never become unreachable by filter.
  const categories = useMemo(
    () => ["all", ...Array.from(new Set(skills.map((s) => s.category))).sort()],
    [skills],
  );
  const statuses = useMemo(
    () => ["all", ...Array.from(new Set(skills.map((s) => s.status))).sort()],
    [skills],
  );

  const originCounts = useMemo(() => {
    const counts: Record<LibraryOrigin, number> = {
      all: skills.length,
      learned: 0,
      yours: 0,
      builtin: 0,
      project: 0,
    };
    for (const skill of skills) counts[skillOriginBucket(skill)] += 1;
    return counts;
  }, [skills]);

  const filtered = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return skills.filter((skill) => {
      if (origin !== "all" && skillOriginBucket(skill) !== origin) return false;
      if (category !== "all" && skill.category !== category) return false;
      if (status !== "all" && skill.status !== status) return false;
      if (risk !== "all" && skill.riskLevel !== risk) return false;
      if (terms.length) {
        const hay = `${skill.id} ${skill.name} ${skill.description} ${skill.tags.join(" ")}`.toLowerCase();
        if (!terms.every((term) => hay.includes(term))) return false;
      }
      return true;
    });
  }, [skills, query, origin, category, status, risk]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    if (sort === "status") {
      list.sort((a, b) => a.status.localeCompare(b.status) || a.name.localeCompare(b.name));
    } else if (sort === "risk") {
      list.sort(
        (a, b) =>
          (RISK_ORDER[a.riskLevel] ?? 9) - (RISK_ORDER[b.riskLevel] ?? 9) ||
          a.name.localeCompare(b.name),
      );
    } else if (sort === "updated") {
      list.sort(
        (a, b) =>
          (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
          a.name.localeCompare(b.name),
      );
    } else {
      list.sort((a, b) => a.name.localeCompare(b.name));
    }
    return list;
  }, [filtered, sort]);

  const pagination = usePagination(sorted, 25);
  const warningCount = loadErrors.length + duplicates.length;

  const renderActions = (skill: SkillSummary, compact = false) => {
    const enabled = skill.status === "enabled";
    const btnCls = compact
      ? "cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:cursor-default disabled:opacity-40"
      : "inline-flex cursor-pointer items-center gap-1 rounded-md border border-white/10 px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:cursor-default disabled:opacity-40";
    return (
      <>
        {onLifecycle && (
          <button
            type="button"
            title={enabled ? `Disable ${skill.name}` : `Enable ${skill.name}`}
            aria-label={enabled ? `Disable ${skill.name}` : `Enable ${skill.name}`}
            disabled={!isOperator || rowBusy === skill.id}
            onClick={() => void runRowLifecycle(skill)}
            className={cn(btnCls, enabled ? "hover:text-amber-300" : "hover:text-emerald-300")}
          >
            {rowBusy === skill.id ? <Loader2 size={12} className="animate-spin" /> : <Power size={12} />}
            {!compact && (enabled ? "Disable" : "Enable")}
          </button>
        )}
        {onEdit && (
          <button
            type="button"
            title={`Edit or copy ${skill.name}`}
            aria-label={`Edit ${skill.name}`}
            disabled={!isOperator}
            onClick={() => onEdit(skill)}
            className={btnCls}
          >
            <Pencil size={12} />
            {!compact && "Edit"}
          </button>
        )}
        {onViewInGraph && (
          <button
            type="button"
            title={`View ${skill.name} in graph`}
            aria-label={`View ${skill.name} in graph`}
            onClick={() => onViewInGraph(skill.id)}
            className={btnCls}
          >
            <Network size={12} />
            {!compact && "Graph"}
          </button>
        )}
      </>
    );
  };

  const renderSelect = (skill: SkillSummary) => (
    <input
      type="checkbox"
      checked={selected.has(skill.id)}
      onChange={() => toggleSelected(skill.id)}
      aria-label={`Select ${skill.name}`}
      className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--brand)]"
    />
  );

  return (
    <div className="animate-fade-in-up">
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {LIBRARY_ORIGINS.map((option) => {
          const on = origin === option;
          return (
            <button
              key={option}
              type="button"
              aria-pressed={on}
              onClick={() => setOrigin(option)}
              className={cn(
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
                on
                  ? "border-white/[0.14] bg-white/[0.06] text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-white/[0.03] hover:text-foreground",
              )}
            >
              {ORIGIN_LABEL[option]}
              <span className="font-mono text-[10px] text-muted-foreground">{originCounts[option]}</span>
            </button>
          );
        })}
        <div
          className="ml-auto inline-flex rounded-lg border border-white/10 bg-white/[0.02] p-0.5"
          role="group"
          aria-label="Library view"
        >
          {([
            { id: "grid" as const, label: "Grid view", icon: LayoutGrid },
            { id: "table" as const, label: "Table view", icon: Table2 },
          ]).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                aria-pressed={viewMode === item.id}
                title={item.label}
                onClick={() => setViewMode(item.id)}
                className={cn(
                  "cursor-pointer rounded-md p-1.5 transition-colors",
                  viewMode === item.id
                    ? "bg-white/[0.08] text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon size={13} />
              </button>
            );
          })}
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1 sm:max-w-sm">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search skills by name, id or tag"
            aria-label="Search skills"
            className="h-9 rounded-lg border-white/10 bg-white/[0.03] pl-9 text-xs"
          />
        </div>
        <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className={cn(selectCls, "capitalize")}>
          {categories.map((option) => (
            <option key={option} value={option}>
              {option === "all" ? "All categories" : (CATEGORY_LABEL[option] ?? option.replace(/_/g, " "))}
            </option>
          ))}
        </select>
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={cn(selectCls, "capitalize")}>
          {statuses.map((option) => (
            <option key={option} value={option}>
              {option === "all" ? "All statuses" : option.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <select aria-label="Risk" value={risk} onChange={(e) => setRisk(e.target.value)} className={cn(selectCls, "capitalize")}>
          {RISKS.map((option) => (
            <option key={option} value={option}>
              {option === "all" ? "All risks" : `${option} risk`}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort"
          value={sort}
          onChange={(e) => setSort(e.target.value as LibrarySort)}
          className={selectCls}
        >
          {SORTS.map((option) => (
            <option key={option.id} value={option.id}>
              Sort: {option.label}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <LoadingGrid />
      ) : error ? (
        <ErrorState title="Could not load skills" message={error} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Search}
          title={skills.length === 0 ? "No skills installed" : "No skills match your filters"}
          hint={skills.length === 0 ? "The runtime library is empty or the Python runtime is not ready. New here? Start with a short tour of what skills are." : `None of the ${skills.length} installed skill(s) match the current filters.`}
          action={
            skills.length === 0 && onStartHere ? (
              <Button variant="outline" size="sm" className="mt-3 cursor-pointer rounded-lg" onClick={onStartHere}>
                <Rocket size={13} className="mr-1" /> Start here
              </Button>
            ) : skills.length > 0 ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-3 cursor-pointer rounded-lg"
                onClick={() => {
                  setQuery("");
                  setCategory("all");
                  setStatus("all");
                  setRisk("all");
                  setOrigin("all");
                }}
              >
                Show all skills
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {selectedIds.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2">
              <span className="text-xs font-medium text-foreground">
                {selectedIds.length} selected
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="cursor-pointer rounded-lg"
                  disabled={bulkBusy || !isOperator || !onBulkLifecycle}
                  onClick={() => void runBulk("enable")}
                >
                  Enable
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="cursor-pointer rounded-lg text-amber-300"
                  disabled={bulkBusy || !isOperator || !onBulkLifecycle}
                  onClick={() => void runBulk("disable")}
                >
                  Disable
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="cursor-pointer rounded-lg"
                  disabled={bulkBusy}
                  onClick={() => setSelected(new Set())}
                >
                  Clear
                </Button>
              </div>
            </div>
          )}

          {viewMode === "table" ? (
            <div className="overflow-x-auto rounded-2xl border border-white/[0.08] glass-card">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[10px] uppercase tracking-wide text-muted-foreground">
                    <th className="w-8 px-3 py-2" aria-label="Select" />
                    <th className="px-3 py-2 font-medium">Skill</th>
                    <th className="px-3 py-2 font-medium">Origin</th>
                    <th className="px-3 py-2 font-medium">Category</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Risk</th>
                    <th className="px-3 py-2 font-medium">Version</th>
                    <th className="px-3 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagination.pageItems.map((skill) => {
                    const bucket = skillOriginBucket(skill);
                    return (
                      <tr key={skill.id} className="border-b border-white/[0.04] text-xs last:border-0 hover:bg-white/[0.02]">
                        <td className="px-3 py-2">{renderSelect(skill)}</td>
                        <td className="max-w-[260px] px-3 py-2">
                          <button
                            type="button"
                            onClick={() => onOpen(skill.id)}
                            className="block max-w-full cursor-pointer truncate text-left font-medium text-foreground hover:text-primary"
                          >
                            {skill.name}
                          </button>
                          <span className="block truncate font-mono text-[10px] text-muted-foreground">{skill.id}</span>
                        </td>
                        <td className={cn("px-3 py-2 text-[11px]", ORIGIN_TEXT[bucket])}>{ORIGIN_LABEL[bucket]}</td>
                        <td className="px-3 py-2 text-[11px] capitalize text-muted-foreground">{skill.category}</td>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1.5 text-[11px] capitalize text-muted-foreground">
                            <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[skill.status] ?? "bg-muted-foreground/40")} aria-hidden="true" />
                            {skill.status.replace(/_/g, " ")}
                          </span>
                        </td>
                        <td className={cn("px-3 py-2 font-mono text-[11px]", RISK_TEXT[skill.riskLevel] ?? "text-muted-foreground")}>
                          {skill.riskLevel}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">v{skill.latestVersion ?? skill.version}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-center justify-end gap-1">{renderActions(skill, true)}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {pagination.pageItems.map((skill) => {
                const bucket = skillOriginBucket(skill);
                const provenance = {
                  label: ORIGIN_LABEL[bucket],
                  cls: ORIGIN_TEXT[bucket],
                };
                const meta = [
                  { key: "version", label: `v${skill.latestVersion ?? skill.version}`, cls: "font-mono" },
                  { key: "provenance", label: provenance.label, cls: provenance.cls },
                  {
                    key: "risk",
                    label: `${skill.riskLevel} risk`,
                    cls: RISK_TEXT[skill.riskLevel] ?? "text-muted-foreground",
                  },
                  ...(skill.evaluationStatus && skill.evaluationStatus !== "not_evaluated"
                    ? [{
                        key: "evaluation",
                        label: skill.evaluationStatus.replace(/_/g, " "),
                        cls: EVAL_TEXT[skill.evaluationStatus] ?? "text-muted-foreground",
                      }]
                    : []),
                ];
                return (
                  <div
                    key={skill.id}
                    className="group glass-card flex h-full flex-col rounded-2xl border border-white/[0.08] transition-colors hover:border-white/[0.16] focus-within:border-white/[0.16]"
                  >
                    <button
                      onClick={() => onOpen(skill.id)}
                      className="flex flex-1 cursor-pointer flex-col p-4 pb-2 text-left focus-visible:outline-none"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-foreground">{skill.name}</p>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{skill.id}</p>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1.5 pt-0.5 text-[11px] capitalize text-muted-foreground">
                          <span
                            className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[skill.status] ?? "bg-muted-foreground/40")}
                            aria-hidden="true"
                          />
                          {skill.status.replace(/_/g, " ")}
                        </span>
                      </div>
                      <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {skill.description}
                      </p>
                      <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-3 text-[11px] text-muted-foreground">
                        {meta.map((item, index) => (
                          <span key={item.key} className="inline-flex items-center gap-2">
                            {index > 0 && <span aria-hidden="true">·</span>}
                            <span className={item.cls}>{item.label}</span>
                          </span>
                        ))}
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 border-t border-white/[0.05] px-3 py-2">
                      {renderActions(skill)}
                      <span className="ml-auto">{renderSelect(skill)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <PaginationFooter pagination={pagination} label="skills" />
        </>
      )}

      {/* Diagnostics stay available but out of the way of the library itself. */}
      {warningCount > 0 && (
        <details className="mt-5 text-[11px] text-muted-foreground">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 hover:text-foreground">
            <ShieldAlert size={12} className="shrink-0 text-amber-300/80" />
            {warningCount} registry warning{warningCount === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1.5 list-inside list-disc space-y-0.5 pl-1">
            {loadErrors.map((message) => <li key={message}>{message}</li>)}
            {duplicates.map((dup) => <li key={dup}>Duplicate skill id: {dup}</li>)}
          </ul>
        </details>
      )}

      {projectNotices.length > 0 && (
        <details className="mt-2 text-[11px] text-muted-foreground">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 hover:text-foreground">
            <ShieldAlert size={12} className="shrink-0 text-sky-300/80" />
            {projectNotices.length} project skill notice{projectNotices.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1.5 list-inside list-disc space-y-0.5 pl-1">
            {projectNotices.map((message) => <li key={message}>{message}</li>)}
          </ul>
          <p className="mt-1">Trust the project from the Project Skills tab to enable them.</p>
        </details>
      )}
    </div>
  );
}

function LoadingGrid() {
  // A labelled, centred spinner, not empty card shells: empty pulsing boxes
  // read as a broken/blank page while the (slow) Python runtime answers.
  return <LoadingState label="Loading the skill library…" hint="First load starts the Python runtime, which can take a few seconds." />;
}
