'use client';

// ── Graph Studio home ────────────────────────────────────────────────────────
// The n8n-style "workflows" landing surface: a searchable gallery of saved
// workflows plus the template starter set and the prompt-to-graph entry point.
// Opening a workflow switches the workspace into the full-bleed editor.

import { useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog } from '@/lib/ui/confirm-dialog';
import {
  ArrowRight, Bot, ChevronDown, Clock, GitBranch, MessageSquareText, Plus, Search, Trash2,
} from '@/lib/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useWorkflowCatalog } from '@/lib/graph-studio/catalog-store';
import { useGraphEditor } from '@/lib/graph-studio/editor-store';
import { BOT_WORKFLOW_EXAMPLES, WORKFLOW_TEMPLATES } from '@/lib/graph-studio/templates';
import { planGraph } from '@/lib/graph-studio/plan-client';

function relativeDate(value: string): string {
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return '';
  const delta = Date.now() - then;
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(value).toLocaleDateString();
}

export function GraphHome({
  onOpen,
  eyebrow = 'Graph Studio',
  title = 'Workflows',
  subtitle = 'Build, validate and run typed workflows. Every graph compiles to the same workflow model.',
}: {
  onOpen: () => void;
  eyebrow?: string;
  title?: string;
  subtitle?: string;
}) {
  const summaries = useWorkflowCatalog((s) => s.summaries);
  const loading = useWorkflowCatalog((s) => s.loading);
  const busy = useWorkflowCatalog((s) => s.busy);
  const error = useWorkflowCatalog((s) => s.error);
  const refresh = useWorkflowCatalog((s) => s.refresh);
  const open = useWorkflowCatalog((s) => s.open);
  const createFromTemplate = useWorkflowCatalog((s) => s.createFromTemplate);
  const createFromIr = useWorkflowCatalog((s) => s.createFromIr);
  const remove = useWorkflowCatalog((s) => s.remove);
  const activeId = useGraphEditor((s) => s.workflowId);
  const activeName = useGraphEditor((s) => s.ir?.name);
  const activeDirty = useGraphEditor((s) => s.dirty);

  const [query, setQuery] = useState('');
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [objective, setObjective] = useState('');
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The gallery lives in a keep-alive tab, so a workflow created elsewhere (the
  // chat's `create_workflow` tool writes through the front door, not this store)
  // would otherwise never show up. Refresh whenever this surface becomes
  // visible again; the first observation is skipped because the mount effect
  // above already loaded it.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const wasHidden = useRef(false);
  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.some((entry) => entry.isIntersecting);
      if (!visible) {
        wasHidden.current = true;
        return;
      }
      if (wasHidden.current) {
        wasHidden.current = false;
        void refresh();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [refresh]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return summaries;
    return summaries.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.tags.some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [summaries, query]);

  const confirmDiscard = async () => !useGraphEditor.getState().dirty || confirmDialog({ title: 'Discard the unsaved changes in the current workflow?', tone: 'danger' });

  const beginFromTemplate = async (templateId: string) => {
    if (!(await confirmDiscard())) return;
    setTemplatesOpen(false);
    await createFromTemplate(templateId);
    if (!useWorkflowCatalog.getState().error) onOpen();
  };

  const plan = async () => {
    if (!(await confirmDiscard())) return;
    setPlanning(true);
    setPlanError(null);
    try {
      const result = await planGraph(objective.trim());
      if (!result.ok || !result.ir) {
        setPlanError(result.errors.map((item) => item.message).join('; ') || 'The model did not return a usable graph.');
        return;
      }
      await createFromIr(
        result.ir.name || 'Generated workflow',
        result.ir.description || `Generated from: ${objective.trim()}`,
        result.ir,
      );
      setGenerateOpen(false);
      setObjective('');
      onOpen();
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : 'Graph planning failed');
    } finally {
      setPlanning(false);
    }
  };

  return (
    <div ref={rootRef} className="h-full overflow-y-auto">
      <div className="w-full px-4 py-6 md:px-6 lg:px-8">
        <header className="glass-card-subtle flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 px-5 py-4">
          <div className="min-w-0">
            {eyebrow && (
              <div className="flex items-center gap-1.5 text-[11px] font-medium tracking-normal text-primary">
                <GitBranch size={13} /> {eyebrow}
              </div>
            )}
            <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
              <h1 className="text-[22px] font-semibold tracking-tight text-foreground">{title}</h1>
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium tabular-nums text-muted-foreground">
                {summaries.length} saved
              </span>
            </div>
            <p className="mt-1 max-w-xl text-[12px] text-muted-foreground">{subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || planning}
              onClick={() => {
                setGenerateOpen((value) => !value);
                setPlanError(null);
              }}
              className={cn(
                'h-8 gap-1.5 rounded-xl border-white/12 bg-white/[0.03] px-3 text-[12px] hover:bg-white/[0.07]',
                generateOpen && 'border-primary/40 bg-primary/10 text-primary',
              )}
            >
              <Bot size={13} /> Generate from prompt
            </Button>
            <DropdownMenu open={templatesOpen} onOpenChange={setTemplatesOpen}>
              <DropdownMenuTrigger
                render={
                  <Button type="button" size="sm" disabled={busy} className="h-8 gap-1.5 rounded-xl px-3.5 text-[12px] shadow-sm" />
                }
              >
                <Plus size={13} /> New workflow <ChevronDown size={11} className="opacity-70" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72 p-1.5">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="px-2 pb-1 pt-0.5">Start from a template</DropdownMenuLabel>
                  {WORKFLOW_TEMPLATES.map((template) => (
                    <DropdownMenuItem
                      key={template.id}
                      onClick={() => void beginFromTemplate(template.id)}
                      className="flex-col items-start gap-0.5 rounded-lg px-2 py-2"
                    >
                      <span className="text-[12px] font-medium text-foreground">{template.name}</span>
                      <span className="text-[10.5px] leading-snug text-muted-foreground">{template.description}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {generateOpen && (
          <div className="glass-card mt-4 rounded-xl border border-white/10 p-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground">
              <MessageSquareText size={13} className="text-primary" /> Describe the workflow
            </div>
            <textarea
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              rows={3}
              placeholder="Fetch AAPL daily bars, compute an SMA z-score, branch on the signal and report the result."
              className="w-full resize-none rounded-lg border border-white/10 bg-background/60 px-2.5 py-2 text-[12px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-primary/50"
            />
            <div className="mt-2 flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={planning || objective.trim().length < 8}
                onClick={() => void plan()}
              >
                {planning ? 'Generating…' : 'Generate graph'}
              </Button>
              <span className="text-[10px] text-muted-foreground">Nothing is saved until the plan validates.</span>
            </div>
            {planError && <p className="mt-2 rounded bg-rose-500/10 px-2 py-1.5 text-[10.5px] text-rose-200">{planError}</p>}
          </div>
        )}

        <div className="mt-6 flex items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:max-w-sm">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search workflows…"
              className="w-full rounded-lg border border-white/10 bg-background/60 py-1.5 pl-8 pr-2 text-[12px] outline-none focus:border-primary/50"
            />
          </div>
          <span className="ml-auto text-[10.5px] text-muted-foreground">{filtered.length} workflow{filtered.length === 1 ? '' : 's'}</span>
        </div>

        {error && <p className="mt-3 rounded-md bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">{error}</p>}

        {activeId && activeName && (
          <button
            type="button"
            onClick={onOpen}
            className="mt-4 flex w-full items-center gap-3 rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-primary/10"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
              <GitBranch size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-medium text-foreground">Continue editing {activeName}</span>
              <span className="block text-[10.5px] text-muted-foreground">
                {activeDirty ? 'Unsaved changes are still in the editor.' : 'Reopen the editor where you left off.'}
              </span>
            </span>
            <ArrowRight size={13} className="shrink-0 text-primary" />
          </button>
        )}

        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {loading && summaries.length === 0 && (
            <p className="col-span-full py-10 text-center text-[12px] text-muted-foreground">Loading workflows…</p>
          )}
          {!loading && filtered.length === 0 && (
            <div className="glass-card col-span-full flex flex-col items-center gap-2 rounded-xl border border-dashed border-white/15 px-6 py-12 text-center">
              <GitBranch size={24} className="text-primary/80" />
              <p className="text-[13px] font-medium text-foreground">
                {summaries.length === 0 ? 'No workflows yet' : 'No workflows match that search'}
              </p>
              <p className="max-w-sm text-[11.5px] text-muted-foreground">
                {summaries.length === 0
                  ? 'Start from a template or describe the workflow you want.'
                  : 'Try a different name, description or tag.'}
              </p>
              {summaries.length === 0 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setTemplatesOpen(true)}
                  className="mt-1"
                >
                  <Plus size={13} /> New workflow
                </Button>
              )}
            </div>
          )}
          {filtered.map((summary, index) => (
            <article
              key={summary.id}
              className={cn(
                'glass-card group relative flex flex-col overflow-hidden rounded-2xl border border-white/10 p-4 transition-colors duration-200 hover:border-primary/35',
                index === 0 && 'sm:col-span-2',
              )}
            >
              {/* One full-card hit target, so any click opens the workflow. */}
              <button
                type="button"
                aria-label={`Open ${summary.name}`}
                onClick={async () => {
                  if (!(await confirmDiscard())) return;
                  void open(summary.id).then(() => {
                    if (!useWorkflowCatalog.getState().error) onOpen();
                  });
                }}
                className="absolute inset-0 z-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
              />
              <div className="pointer-events-none relative z-[1] flex min-w-0 flex-1 flex-col">
                <div className="flex items-start justify-between gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-foreground/70 transition-colors group-hover:text-foreground">
                    <GitBranch size={16} />
                  </span>
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-white/10 text-muted-foreground opacity-0 transition-[color,background-color,border-color,opacity,transform] duration-200 group-hover:border-primary/40 group-hover:text-primary group-hover:opacity-100">
                    <ArrowRight size={12} />
                  </span>
                </div>
                <span className="mt-3 block truncate text-[13.5px] font-medium tracking-tight text-foreground">{summary.name}</span>
                <span className="mt-1 line-clamp-2 min-h-[28px] block text-[10.5px] leading-snug text-muted-foreground">
                  {summary.description || 'No description.'}
                </span>
                <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3 text-[10px] text-muted-foreground">
                  <span className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-medium">v{summary.currentVersion}</span>
                  <span className="flex items-center gap-1 rounded-md bg-white/[0.03] px-1.5 py-0.5"><Clock size={9} /> {relativeDate(summary.updatedAt)}</span>
                  {summary.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="max-w-[96px] truncate rounded-md bg-white/5 px-1.5 py-0.5 text-primary/80">{tag}</span>
                  ))}
                </div>
              </div>
              <div className="pointer-events-none relative z-[1] mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2">
                <span className="flex items-center gap-1 text-[10px] font-medium text-primary/70 transition-colors group-hover:text-primary">
                  Open editor <ArrowRight size={10} />
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title="Delete workflow"
                  onClick={async () => {
                    if (await confirmDialog({ title: `Delete “${summary.name}”?`, description: 'This removes its saved versions.', tone: 'danger' })) void remove(summary.id);
                  }}
                  className="pointer-events-auto relative z-[2] text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-rose-400"
                >
                  <Trash2 size={11} />
                </Button>
              </div>
            </article>
          ))}
        </div>

        <section className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-normal text-primary">
                <Bot size={13} /> Bots in Workflows — Examples
              </div>
              <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                Drop any saved Bot into a graph with <kbd className="rounded border border-white/15 bg-white/[0.05] px-1 py-0.5 text-[10px] font-medium text-foreground">Tab</kbd> or <kbd className="rounded border border-white/15 bg-white/[0.05] px-1 py-0.5 text-[10px] font-medium text-foreground">Ctrl+Tab</kbd>, wire data or gates into it, then pick your Bot in the node inspector.
              </p>
            </div>
          </div>
          <div className="mt-3 grid gap-2.5 md:grid-cols-3">
            {BOT_WORKFLOW_EXAMPLES.map((example) => (
              <button
                key={example.templateId}
                type="button"
                disabled={busy}
                onClick={() => void beginFromTemplate(example.templateId)}
                className="glass-card-subtle group flex cursor-pointer flex-col rounded-2xl border border-white/10 p-4 text-left transition-[color,background-color,border-color,transform] duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                    <Bot size={10} /> {example.badge}
                  </span>
                  <span className="flex items-center gap-1 text-[10.5px] font-medium text-muted-foreground transition-colors group-hover:text-primary">
                    Try example <ArrowRight size={11} />
                  </span>
                </div>
                <span className="mt-2.5 text-[13px] font-semibold tracking-tight text-foreground">
                  {example.title}
                </span>
                <span className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  {example.summary}
                </span>
                <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-white/[0.06] pt-2.5">
                  {example.steps.map((step, i) => (
                    <span key={step} className="inline-flex items-center gap-1 text-[10px] text-foreground/80">
                      <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-medium">
                        {step}
                      </span>
                      {i < example.steps.length - 1 && (
                        <ArrowRight size={9} className="text-muted-foreground/60" />
                      )}
                    </span>
                  ))}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="mt-8">
          <h2 className="text-[11px] font-semibold tracking-normal text-muted-foreground">Start from a template</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {WORKFLOW_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                disabled={busy}
                onClick={() => void beginFromTemplate(template.id)}
                className="glass-card-subtle group flex cursor-pointer items-start gap-3 rounded-2xl border border-white/10 p-3.5 text-left transition-[color,background-color,border-color,opacity,transform] duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-inset ring-primary/20 transition-colors group-hover:bg-primary/20 group-hover:text-primary">
                  <GitBranch size={13} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-medium text-foreground">{template.name}</span>
                    <ArrowRight size={11} className="shrink-0 text-muted-foreground opacity-0 transition-[color,background-color,border-color,opacity,transform] duration-200 group-hover:translate-x-0 group-hover:text-primary group-hover:opacity-100" />
                  </span>
                  <span className="mt-0.5 block text-[10.5px] leading-snug text-muted-foreground">{template.description}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
