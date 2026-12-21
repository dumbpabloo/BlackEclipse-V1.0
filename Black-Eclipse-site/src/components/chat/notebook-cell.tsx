'use client';

import { useState, type ComponentType } from 'react';
import dynamic from '@/lib/compat/next-dynamic';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Code,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  MessageSquareText,
  Play,
  Plus,
  Trash2,
} from '@/lib/icons';
import { PlotlyChart, type PlotlyFigure } from '@/components/charts/plotly-chart';
import { cn } from '@/lib/utils';
import { useT } from '@/lib/i18n/use-t';
import type { NotebookCell as NotebookCellModel } from '@/lib/chat/notebook-types';

interface MonacoApi {
  KeyMod: { Shift: number };
  KeyCode: { Enter: number };
  editor: {
    defineTheme: (name: string, data: Record<string, unknown>) => void;
    setTheme: (name: string) => void;
  };
}

interface MonacoProps {
  value: string;
  language?: string;
  theme?: string;
  height?: string | number;
  onChange?: (value: string | undefined) => void;
  onMount?: (
    editor: { addCommand: (keybinding: number, handler: () => void) => void },
    monaco: MonacoApi,
  ) => void;
  options?: Record<string, unknown>;
}

const MonacoEditor = dynamic(
  () => import('@monaco-editor/react').then((mod) => mod.Editor),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[150px] items-center justify-center text-xs text-muted-foreground">
        Loading editor…
      </div>
    ),
  },
) as unknown as ComponentType<MonacoProps>;

const STATUS_STYLE: Record<string, string> = {
  idle: 'border-white/10 text-muted-foreground',
  running: 'border-primary/40 bg-primary/10 text-primary',
  ok: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300',
  failed: 'border-rose-400/35 bg-rose-500/10 text-rose-300',
  refused: 'border-amber-400/35 bg-amber-500/10 text-amber-300',
  timed_out: 'border-amber-400/35 bg-amber-500/10 text-amber-300',
};

function valueText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isRecordArray(value: unknown): value is Array<Record<string, unknown>> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
  );
}

function isFlatMetricDict(value: unknown): value is Record<string, string | number | boolean | null> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 12) return false;
  return entries.every(
    ([, v]) => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
  );
}

function RichOutputValue({ value }: { value: unknown }) {
  if (isRecordArray(value)) {
    const cols = Array.from(new Set(value.flatMap((row) => Object.keys(row)))).slice(0, 12);
    const preview = value.slice(0, 50);
    return (
      <div className="glass-card-subtle mt-1.5 overflow-x-auto rounded-xl">
        <table className="w-full border-collapse text-left font-mono text-[11px]">
          <thead>
            <tr className="border-b border-white/10 text-muted-foreground">
              {cols.map((col) => (
                <th key={col} className="px-2.5 py-1.5 font-medium">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.map((row, rIdx) => (
              <tr key={rIdx} className="border-b border-white/[0.05] last:border-b-0">
                {cols.map((col) => (
                  <td key={col} className="px-2.5 py-1.5 text-foreground/90">
                    {row[col] == null ? '—' : String(row[col])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {value.length > preview.length && (
          <p className="border-t border-white/10 px-2.5 py-1 text-[10px] text-muted-foreground">
            Showing {preview.length} of {value.length} rows
          </p>
        )}
      </div>
    );
  }

  if (isFlatMetricDict(value)) {
    return (
      <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {Object.entries(value).map(([k, v]) => (
          <div key={k} className="glass-card-subtle rounded-xl px-3 py-2">
            <div className="truncate text-[10px] text-muted-foreground">{k}</div>
            <div className="mt-0.5 truncate font-mono text-xs font-semibold text-foreground">
              {v == null ? '—' : String(v)}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <pre className="glass-card-subtle mt-1 max-h-56 overflow-auto rounded-xl p-2.5 font-mono text-[11px] text-foreground/90">
      {valueText(value)}
    </pre>
  );
}

export function NotebookCellView({
  cell,
  index,
  total,
  busy,
  forceCodeHidden = false,
  onChange,
  onRun,
  onMove,
  onDelete,
  onDuplicate,
  onInsertBelow,
  onAskAgent,
}: {
  cell: NotebookCellModel;
  index: number;
  total: number;
  busy: boolean;
  forceCodeHidden?: boolean;
  onChange: (id: string, source: string) => void;
  onRun: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onDelete: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onInsertBelow?: (afterId: string, cellType?: 'code' | 'markdown') => void;
  onAskAgent?: (prompt: string) => void;
}) {
  const t = useT();
  const isMarkdown = (cell.cellType ?? 'code') === 'markdown';
  const [editingNote, setEditingNote] = useState(true);
  const [codeHidden, setCodeHidden] = useState(false);
  const [copied, setCopied] = useState(false);
  const isCodeHidden = forceCodeHidden || codeHidden;

  const rawPlotly = cell.outputs?.__plotly_figures__;
  const plotlyFigures: PlotlyFigure[] = Array.isArray(rawPlotly)
    ? (rawPlotly.filter(
        (item): item is PlotlyFigure =>
          Boolean(item) && typeof item === 'object' && Array.isArray((item as PlotlyFigure).data),
      ) as PlotlyFigure[])
    : [];
  const rows = Object.entries(cell.outputs ?? {}).filter(([key]) => !key.startsWith('_'));
  const images = cell.artifacts.filter(
    (artifact) => artifact.downloadUrl && artifact.mimeType.toLowerCase().startsWith('image/'),
  );
  const files = cell.artifacts.filter(
    (artifact) => artifact.downloadUrl && !artifact.mimeType.toLowerCase().startsWith('image/'),
  );
  const running = busy || cell.status === 'running';

  const handleAsk = () => {
    if (!onAskAgent) return;
    const summary = cell.error
      ? `Error:\n${cell.error}`
      : rows.length > 0
        ? `Outputs:\n${JSON.stringify(cell.outputs, null, 2).slice(0, 1200)}`
        : 'Not run yet.';
    onAskAgent(
      `Help me with Notebook Cell ${index + 1}:\n\`\`\`python\n${cell.source}\n\`\`\`\n${summary}`,
    );
  };

  return (
    <article
      className={cn(
        'min-w-0 overflow-hidden rounded-xl border border-white/[0.08] bg-[#111113] transition-colors',
        running && 'border-l-2 border-l-zinc-200',
      )}
    >
      <header className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.06] bg-[#161618] px-2.5 py-1.5">
        {isMarkdown ? (
          <FileText size={12} className="shrink-0 text-zinc-400" />
        ) : (
          <Code size={12} className="shrink-0 text-zinc-300" />
        )}
        <span className="font-mono text-[11px] font-medium text-foreground">
          {isMarkdown ? `Note ${index + 1}` : `In [${cell.executionCount ?? ' '}]`}
        </span>
        {cell.chartBlockId && (
          <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {t('notebook.fromChart')}
          </span>
        )}
        {!isMarkdown && (
          <span
            className={cn(
              'rounded-full border px-2 py-0.5 text-[10px]',
              STATUS_STYLE[cell.status] ?? STATUS_STYLE.idle,
            )}
          >
            {t(`notebook.status.${cell.status}` as 'notebook.status.idle')}
          </span>
        )}
        {!isMarkdown && typeof cell.durationMs === 'number' && cell.durationMs > 0 && (
          <span className="font-mono text-[10px] text-muted-foreground/70">{cell.durationMs} ms</span>
        )}

        <span className="ml-auto flex items-center gap-1">
          {index > 0 && (
            <button
              type="button"
              onClick={() => onMove(cell.id, 'up')}
              aria-label="Move cell up"
              title="Move cell up"
              className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              <ArrowUp size={11} />
            </button>
          )}
          {index < total - 1 && (
            <button
              type="button"
              onClick={() => onMove(cell.id, 'down')}
              aria-label="Move cell down"
              title="Move cell down"
              className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              <ArrowDown size={11} />
            </button>
          )}
          {!isMarkdown && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(cell.source);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              title="Copy code"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-white/10 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
            </button>
          )}
          {onDuplicate && (
            <button
              type="button"
              onClick={() => onDuplicate(cell.id)}
              title="Duplicate cell"
              className="rounded-md border border-white/10 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              Dup
            </button>
          )}
          {onInsertBelow && (
            <button
              type="button"
              onClick={() => onInsertBelow(cell.id, 'code')}
              title="Insert code cell below"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-white/10 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              <Plus size={11} />
            </button>
          )}
          {!isMarkdown && (
            <button
              type="button"
              onClick={() => setCodeHidden((prev) => !prev)}
              title={isCodeHidden ? 'Show code' : 'Hide code'}
              className="flex items-center gap-1 rounded-md border border-white/10 px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              {isCodeHidden ? <Eye size={11} /> : <EyeOff size={11} />}
              {isCodeHidden ? 'Show' : 'Hide'}
            </button>
          )}
          {!isMarkdown && onAskAgent && (
            <button
              type="button"
              onClick={handleAsk}
              title="Ask Eclipse about this cell"
              className="flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              <MessageSquareText size={11} />
              Ask
            </button>
          )}
          {isMarkdown ? (
            <button
              type="button"
              onClick={() => setEditingNote((v) => !v)}
              className="rounded-lg border border-white/10 px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
            >
              {editingNote ? 'Done' : 'Edit'}
            </button>
          ) : (
            <button
              type="button"
              disabled={running}
              onClick={() => onRun(cell.id)}
              title="Run cell (Shift+Enter)"
              className="flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1 text-[10px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-40 cursor-pointer"
            >
              {running ? <Loader2 size={11} className="animate-spin" /> : <Play size={11} />}
              {running ? t('notebook.running') : t('notebook.run')}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDelete(cell.id)}
            aria-label={t('notebook.delete')}
            className="flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground cursor-pointer"
          >
            <Trash2 size={11} />
          </button>
        </span>
      </header>

      {isMarkdown ? (
        editingNote ? (
          <textarea
            value={cell.source}
            onChange={(e) => onChange(cell.id, e.target.value)}
            rows={Math.min(10, Math.max(3, cell.source.split('\n').length + 1))}
            className="glass-card-subtle w-full resize-y rounded-xl p-2.5 text-xs leading-relaxed text-foreground focus:border-primary/40 focus:outline-none"
            placeholder="Write research notes, hypotheses, or conclusions..."
          />
        ) : (
          <div
            onDoubleClick={() => setEditingNote(true)}
            className="glass-card-subtle whitespace-pre-wrap rounded-xl p-2.5 text-xs leading-relaxed text-foreground/90"
          >
            {cell.source}
          </div>
        )
      ) : !isCodeHidden ? (
        <div className="glass-card-subtle overflow-hidden">
          <MonacoEditor
            value={cell.source}
            language="python"
            theme="vs-dark"
            height={Math.min(320, Math.max(130, cell.source.split('\n').length * 18 + 24))}
            onChange={(value) => onChange(cell.id, value ?? '')}
            onMount={(editor, monaco) => {
              try {
                monaco.editor.defineTheme('eclipse-glass', {
                  base: 'vs-dark',
                  inherit: true,
                  rules: [],
                  colors: {
                    'editor.background': '#00000000',
                    'editorGutter.background': '#00000000',
                    'editor.lineHighlightBackground': '#ffffff0a',
                    'editorLineNumber.foreground': '#ffffff40',
                  },
                });
                monaco.editor.setTheme('eclipse-glass');
              } catch {
                /* keep default theme if Monaco theme API differs */
              }
              editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => {
                onRun(cell.id);
              });
            }}
            options={{
              minimap: { enabled: false },
              lineNumbers: 'on',
              scrollBeyondLastLine: false,
              fontSize: 12,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              padding: { top: 10, bottom: 10 },
              automaticLayout: true,
              wordWrap: 'on',
              tabSize: 4,
              scrollbar: {
                alwaysConsumeMouseWheel: false,
                verticalScrollbarSize: 8,
                horizontalScrollbarSize: 8,
              },
            }}
          />
        </div>
      ) : null}

      {cell.error ? (
        <p className="mt-2 whitespace-pre-wrap rounded-xl border border-rose-400/25 bg-rose-500/10 p-2.5 font-mono text-[10px] text-rose-200">
          {cell.error}
        </p>
      ) : null}

      {plotlyFigures.length > 0 && (
        <div className="mt-2.5 space-y-2.5">
          {plotlyFigures.map((fig, figIdx) => (
            <div
              key={`${cell.id}-plotly-${figIdx}`}
              className="overflow-hidden rounded-xl border border-white/10 bg-[#111113] p-2"
            >
              <PlotlyChart figure={fig} preserveColors height={380} />
            </div>
          ))}
        </div>
      )}

      {plotlyFigures.length === 0 && images.length > 0 && (
        <div className="mt-2.5 space-y-2">
          {images.map((artifact) => (
            <figure key={artifact.id ?? artifact.name} className="glass-card-subtle rounded-xl p-2">
              <img
                src={artifact.downloadUrl ?? ''}
                alt={artifact.name}
                className="max-h-72 w-auto rounded-lg"
              />
              <figcaption className="mt-1 text-[10px] text-muted-foreground/70">{artifact.name}</figcaption>
            </figure>
          ))}
        </div>
      )}

      {cell.figure && (
        <p className="mt-1.5 text-[10px] text-muted-foreground/70">{cell.figure.label}</p>
      )}

      {rows.length > 0 && (
        <div className="mt-2.5 space-y-2.5">
          {rows.map(([key, value]) => (
            <div key={key}>
              <div className="font-mono text-[10px] text-muted-foreground">{key}</div>
              <RichOutputValue value={value} />
            </div>
          ))}
        </div>
      )}

      {files.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {files.map((artifact) => (
            <a
              key={artifact.id ?? artifact.name}
              href={artifact.downloadUrl ?? '#'}
              download={artifact.name}
              className="glass-card-subtle inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] text-muted-foreground hover:text-foreground"
            >
              <Download size={10} />
              {artifact.name}
            </a>
          ))}
        </div>
      )}
    </article>
  );
}
