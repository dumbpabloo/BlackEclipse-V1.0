'use client';

// ─── Canvas dock panels (W15) ────────────────────────────────────────────────
// Three sibling surfaces beside the Canvas: the bound project's files, the most
// recent runs with their transcript, and automation/watch status. They reuse the
// existing project-workspace, run and automation APIs — no new rail, no second
// store.

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  RefreshCw,
} from '@/lib/icons';
import { cn } from '@/lib/utils';
import type { RunRecord } from '@/lib/harness/types';
import type { AutomationView } from '@/lib/harness/clients/automation-browser';
import { listAutomations } from '@/lib/harness/clients/automation-browser';
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  type WorkspaceFile,
} from '@/lib/harness/clients/workspace-client';
import { getActiveProjectId } from '@/lib/projects/project-client';
import { codeModeBadge } from '@/lib/canvas/run-insights';
import {
  automationStateLabel,
  formatFileSize,
  runStatusLabel,
} from '@/lib/canvas/dock-tabs';
import {
  buildFileTree,
  directoryPaths,
  flattenFileTree,
  toggleCollapsed,
  type FileTreeNode,
} from '@/lib/canvas/file-tree';

export function DockEmpty({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 px-4 text-center">
      <span className="text-muted-foreground/50">{icon}</span>
      <p className="max-w-[38ch] text-[12px] leading-relaxed text-muted-foreground/70">{text}</p>
    </div>
  );
}

function DockError({ message }: { message: string }) {
  return (
    <div className="m-3 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 text-[11px] text-rose-300" role="alert">
      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
      <span className="break-words">{message}</span>
    </div>
  );
}

// ── Files ────────────────────────────────────────────────────────────────────

export function FileTreeRows({
  nodes,
  collapsed,
  selected,
  onToggle,
  onOpen,
}: {
  nodes: FileTreeNode[];
  collapsed: ReadonlySet<string>;
  selected?: string | null;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  if (nodes.length === 0) {
    return <DockEmpty icon={<FolderOpen size={22} />} text="This project has no files yet. Ask Eclipse to write a note or run a task; it lands under notes/ or tasks/." />;
  }
  return (
    <ul role="tree" aria-label="Project files" className="py-1">
      {flattenFileTree(nodes, collapsed).map(({ node, depth }) => {
        const isDirectory = node.kind === 'directory';
        const isCollapsed = isDirectory && collapsed.has(node.path);
        return (
          <li key={node.path} role="treeitem" aria-expanded={isDirectory ? !isCollapsed : undefined}>
            <button
              type="button"
              onClick={() => (isDirectory ? onToggle(node.path) : onOpen(node.path))}
              className={cn(
                'flex w-full items-center gap-1.5 py-1 pr-2 text-left text-[11.5px] transition-colors hover:bg-white/5',
                selected === node.path ? 'bg-primary/10 text-foreground' : 'text-foreground/80',
              )}
              style={{ paddingLeft: `${6 + depth * 12}px` }}
              title={node.path}
            >
              {isDirectory ? (
                isCollapsed ? <ChevronRight size={11} className="shrink-0 text-muted-foreground/60" />
                  : <ChevronDown size={11} className="shrink-0 text-muted-foreground/60" />
              ) : (
                <span className="w-[11px] shrink-0" aria-hidden />
              )}
              {isDirectory ? (
                isCollapsed ? <Folder size={12} className="shrink-0 text-muted-foreground/70" />
                  : <FolderOpen size={12} className="shrink-0 text-muted-foreground/70" />
              ) : (
                <FileText size={12} className="shrink-0 text-muted-foreground/60" />
              )}
              <span className={cn('min-w-0 flex-1 truncate', isDirectory && 'font-medium text-foreground/90')}>
                {node.name}
              </span>
              <span className="shrink-0 tabular-nums text-[10px] text-muted-foreground/50">
                {isDirectory ? node.fileCount : formatFileSize(node.size)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function FileTree({
  files,
  selected,
  onOpen,
}: {
  files: WorkspaceFile[];
  selected?: string | null;
  onOpen?: (path: string) => void;
}) {
  const nodes = buildFileTree(files);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  return (
    <FileTreeRows
      nodes={nodes}
      collapsed={collapsed}
      selected={selected}
      onToggle={(path) => setCollapsed((current) => toggleCollapsed(current, path))}
      onOpen={(path) => onOpen?.(path)}
    />
  );
}

export function FilePreview({
  path,
  text,
  truncated,
  onSave,
}: {
  path: string;
  text: string;
  truncated: boolean;
  /** Save the edited text. Absent -> read-only (e.g. a truncated preview). */
  onSave?: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    setDraft(text);
    setError(null);
    setSavedAt(null);
  }, [text, path]);

  const dirty = draft !== text;
  const editable = Boolean(onSave) && !truncated;

  const save = async () => {
    if (!onSave || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that file');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-y border-border/10 px-3 py-1 text-[10px] text-muted-foreground/60">
        <span className="truncate font-mono">{path}</span>
        {truncated && <span className="ml-auto shrink-0 text-amber-300/80">truncated - read-only</span>}
        {editable && !truncated && (
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {savedAt && !dirty && <span className="text-emerald-300/80">saved</span>}
            {dirty && <span className="text-amber-300/80">unsaved</span>}
            <button
              type="button"
              onClick={() => { setDraft(text); setError(null); }}
              disabled={!dirty || saving}
              className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-white/5 hover:text-foreground disabled:opacity-30"
            >
              Revert
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving}
              className="rounded bg-primary/15 px-1.5 py-0.5 font-medium text-foreground hover:bg-primary/25 disabled:opacity-30"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </span>
        )}
      </div>
      {error && <p className="px-3 py-1 text-[10.5px] text-rose-300" role="alert">{error}</p>}
      {editable ? (
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          spellCheck={false}
          aria-label={`Edit ${path}`}
          className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[11px] leading-relaxed text-foreground/85 outline-none"
        />
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-relaxed text-foreground/85">
          {text}
        </pre>
      )}
    </div>
  );
}

export function FilesPanel() {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [text, setText] = useState<{ path: string; text: string; truncated: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      setFiles(await listWorkspaceFiles(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the project files');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = getActiveProjectId();
    setProjectId(id);
    if (id) void load(id);
  }, [load]);

  const open = async (path: string) => {
    if (!projectId) return;
    setSelected(path);
    setError(null);
    try {
      const result = await readWorkspaceFile(projectId, path);
      setText({ path: result.path, text: result.text, truncated: result.truncated });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that file');
    }
  };

  if (!projectId) {
    return <DockEmpty icon={<FolderOpen size={22} />} text="No project is bound to this chat. Pick a project in the composer to see its working files here." />;
  }
  if (text) {
    return (
      <FilePreview
        path={text.path}
        text={text.text}
        truncated={text.truncated}
        onSave={async (next) => {
          if (!projectId || text.truncated) return;
          await writeWorkspaceFile(projectId, text.path, next);
          setText({ path: text.path, text: next, truncated: false });
          void load(projectId);
        }}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border/10 px-3 py-1.5">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground/60">Project files</span>
        <button
          type="button"
          onClick={() => void load(projectId)}
          aria-label="Refresh project files"
          className="ml-auto rounded p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
      {error && <DockError message={error} />}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && files.length === 0 ? (
          <div className="flex items-center gap-2 p-3 text-[11px] text-muted-foreground/60"><Loader2 size={12} className="animate-spin" /> Loading…</div>
        ) : (
          <FileTree files={files} selected={selected} onOpen={(path) => void open(path)} />
        )}
      </div>
    </div>
  );
}

// ── Runs ─────────────────────────────────────────────────────────────────────

export interface RunEvent {
  id: string;
  type: string;
  seq: number;
  at: string;
  data?: Record<string, unknown>;
}

export function RunList({
  runs,
  selected,
  onOpen,
}: {
  runs: RunRecord[];
  selected?: string | null;
  onOpen?: (runId: string) => void;
}) {
  if (runs.length === 0) {
    return <DockEmpty icon={<Clock size={22} />} text="No runs yet. A run's transcript appears here as soon as the agent starts working." />;
  }
  return (
    <ul className="divide-y divide-border/10">
      {runs.map((run) => (
        <li key={run.id}>
          <button
            type="button"
            onClick={() => onOpen?.(run.id)}
            className={cn(
              'flex w-full flex-col gap-0.5 px-3 py-1.5 text-left text-[11.5px] transition-colors hover:bg-white/5',
              selected === run.id ? 'bg-primary/10 text-foreground' : 'text-foreground/80',
            )}
          >
            <span className="flex w-full items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{run.input?.query || run.agentId || run.id}</span>
              <span className={cn(
                'shrink-0 rounded-full px-1.5 py-0.5 text-[9px] uppercase tracking-wide',
                run.status === 'failed' ? 'bg-rose-500/15 text-rose-300'
                  : run.status === 'running' ? 'bg-amber-500/15 text-amber-300'
                    : 'bg-white/5 text-muted-foreground/70',
              )}>
                {runStatusLabel(run.status)}
              </span>
            </span>
            <span className="text-[10px] text-muted-foreground/50">
              {new Date(run.createdAt).toLocaleString()} · {run.modelSteps} steps · {run.toolCalls} tools
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function EventList({ events }: { events: RunEvent[] }) {
  if (events.length === 0) {
    return <DockEmpty icon={<Clock size={22} />} text="Choose a run to see its transcript." />;
  }
  return (
    <ol className="space-y-1 p-3 font-mono text-[10.5px] leading-relaxed">
      {events.map((event) => (
        <li key={event.id || `${event.seq}-${event.type}`} className="flex gap-2">
          <span className="w-8 shrink-0 text-right tabular-nums text-muted-foreground/40">{event.seq}</span>
          <span className="shrink-0 text-primary/80">{event.type}</span>
          {event.data && Object.keys(event.data).length > 0 && (
            <span className="min-w-0 flex-1 truncate text-muted-foreground/60">{JSON.stringify(event.data)}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

export function RunsPanel() {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/harness/runs', { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `run history failed (${res.status})`);
      setRuns((body.runs ?? []) as RunRecord[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load run history');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (runId: string) => {
    setSelected(runId);
    setError(null);
    try {
      const res = await fetch(`/api/harness/runs/${encodeURIComponent(runId)}/events`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `transcript failed (${res.status})`);
      setEvents((body.events ?? []) as RunEvent[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the transcript');
    }
  };

  if (selected) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-2 border-b border-border/10 px-3 py-1.5">
          <button
            type="button"
            onClick={() => { setSelected(null); setEvents([]); }}
            className="text-[10px] text-muted-foreground hover:text-foreground"
          >
            ← All runs
          </button>
          <span className="truncate font-mono text-[10px] text-muted-foreground/60">{selected}</span>
          {(() => {
            const badge = codeModeBadge(events);
            return badge ? (
              <span
                title={`${badge.programs} code program(s), ${badge.bridgedToolCalls} bridged tool call(s), ${badge.durationMs}ms`}
                className="shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-primary"
              >
                {badge.label}
              </span>
            ) : null;
          })()}
        </div>
        {error && <DockError message={error} />}
        <div className="min-h-0 flex-1 overflow-y-auto"><EventList events={events} /></div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border/10 px-3 py-1.5">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground/60">Recent runs</span>
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh runs"
          className="ml-auto rounded p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
      {error && <DockError message={error} />}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <RunList runs={runs} selected={selected} onOpen={(id) => void open(id)} />
      </div>
    </div>
  );
}

// ── Status ───────────────────────────────────────────────────────────────────

export function AutomationList({ automations }: { automations: AutomationView[] }) {
  if (automations.length === 0) {
    return <DockEmpty icon={<Clock size={22} />} text="No automations yet. Ask Eclipse to schedule a check; its state and next run appear here." />;
  }
  return (
    <ul className="divide-y divide-border/10">
      {automations.map((automation) => (
        <li key={automation.id} className="flex flex-col gap-0.5 px-3 py-1.5 text-[11.5px]">
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-foreground/85">{automation.name}</span>
            <span className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-[9px] uppercase tracking-wide',
              automation.state === 'active' ? 'bg-emerald-500/15 text-emerald-300'
                : automation.state === 'paused' ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-white/5 text-muted-foreground/70',
            )}>
              {automationStateLabel(automation.state)}
            </span>
          </span>
          <span className="text-[10px] text-muted-foreground/50">
            {automation.nextRunAt ? `Next ${new Date(automation.nextRunAt).toLocaleString()}` : 'No next run scheduled'}
            {automation.lastRunAt ? ` · last ${new Date(automation.lastRunAt).toLocaleString()}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function StatusPanel() {
  const [automations, setAutomations] = useState<AutomationView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAutomations(await listAutomations());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load automations');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border/10 px-3 py-1.5">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground/60">Automations & watches</span>
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh automations"
          className="ml-auto rounded p-1 text-muted-foreground hover:bg-white/5 hover:text-foreground"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
      {error && <DockError message={error} />}
      <div className="min-h-0 flex-1 overflow-y-auto"><AutomationList automations={automations} /></div>
    </div>
  );
}
