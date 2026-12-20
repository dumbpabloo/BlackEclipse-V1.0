'use client';

// Charts › Tools panel: built-in examples + AI-created Chart Tools. Creating a
// tool is a chat request; the harness calls chart_tool_* and the tool appears
// here. Attaching/detaching is a Chart Tool runtime call.

import React, { useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import type { ChartToolLayoutItem } from '@/lib/charts/layout';
import type { ChartToolRecord, ModelBundleOutput } from '@/lib/chart/tools/types';
import { ChartModelControls } from './chart-model-controls';

export interface ChartToolsPanelProps {
  tools: ChartToolRecord[];
  attachments: ChartToolLayoutItem[];
  capability: { trades?: boolean; depth?: boolean; reason?: string | null } | null;
  loading?: boolean;
  error?: string | null;
  modelBundles?: Map<string, ModelBundleOutput>;
  modelErrors?: Map<string, string>;
  modelLoading?: Set<string>;
  onAttach: (slug: string, placement: 'overlay' | 'pane' | 'dock') => void;
  onDetach: (instanceId: string) => void;
  onUpdateParams?: (instanceId: string, params: Record<string, unknown>) => void;
  onInspectTool?: (tool: ChartToolRecord, instanceId?: string) => void;
  onFocusAi?: (draft?: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

const KIND_LABEL: Record<string, string> = {
  overlay: 'Overlay',
  pane: 'Pane',
  dock: 'Dock',
  study: 'Study',
  model: 'Model',
};

function defaultPlacement(tool: ChartToolRecord): 'overlay' | 'pane' | 'dock' {
  const kind = tool.manifest.kind;
  return kind === 'overlay' || kind === 'model' ? 'overlay' : kind === 'dock' ? 'dock' : 'pane';
}

export function ChartToolsPanel({
  tools, attachments, capability, loading = false, error = null,
  modelBundles, modelErrors, modelLoading,
  onAttach, onDetach, onUpdateParams, onInspectTool, onFocusAi, onRefresh, onClose,
}: ChartToolsPanelProps) {
  const [query, setQuery] = useState('');
  const attachedSlugs = useMemo(() => new Set(attachments.map((a) => a.slug)), [attachments]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter((tool) =>
      tool.manifest.name.toLowerCase().includes(q)
      || tool.manifest.description.toLowerCase().includes(q)
      || tool.slug.toLowerCase().includes(q));
  }, [query, tools]);

  const createWithAi = () => {
    const prompt = 'Build a full Python quantitative model for this chart: ';
    if (onFocusAi) {
      onFocusAi(prompt);
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('be:chat-draft', { detail: { text: prompt } }));
      window.dispatchEvent(new CustomEvent('be:navigate', { detail: { tab: 'chat' } }));
    }
  };

  return (
    <aside className="glass-card flex h-full min-h-0 flex-col border border-[var(--ct-line)]" data-chart-tools-panel>
      <div className="flex items-center justify-between border-b border-[var(--ct-line)] px-2.5 py-2">
        <div className="min-w-0">
          <h2 className="font-mono text-[11px] font-semibold text-foreground">Chart Tools</h2>
          <p className="text-[10px] text-muted-foreground/70">
            {attachedSlugs.size} attached · {tools.length} available
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            title="Refresh tools"
            className="rounded px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close tools panel"
            className="rounded px-1.5 py-1 text-[10px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          >
            ×
          </button>
        </div>
      </div>

      <div className="border-b border-[var(--ct-line)] px-2.5 py-2">
        <button
          type="button"
          onClick={createWithAi}
          className="w-full rounded-lg border border-white/15 bg-white/[0.04] px-2.5 py-2 text-left text-[11px] font-medium text-foreground transition-colors hover:bg-white/[0.08]"
        >
          + Create a tool with AI
          <span className="mt-0.5 block text-[10px] font-normal text-muted-foreground/70">
            Describe an overlay, orderflow pane or study in chat; it is contract-tested and attached here.
          </span>
        </button>
        <div className="mt-2 flex items-center gap-1 rounded-lg border border-white/10 bg-background/50 px-2 py-1">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tools"
            aria-label="Search chart tools"
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] outline-none placeholder:text-muted-foreground/50"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {error && (
          <div className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-300">
            Chart Tool runtime: {error}. Built-in declarative examples still work on the chart.
          </div>
        )}
        {loading && filtered.length === 0 && (
          <p className="px-1 py-3 text-[10px] text-muted-foreground/70">Loading chart tools…</p>
        )}
        {!loading && filtered.length === 0 && (
          <p className="px-1 py-3 text-[10px] text-muted-foreground/70">
            No chart tools match. Ask the assistant to create one.
          </p>
        )}
        <div className="space-y-1.5">
          {filtered.map((tool) => {
            const manifest = tool.manifest;
            const placement = defaultPlacement(tool);
            const instances = attachments.filter((a) => a.slug === tool.slug);
            const attached = instances.length > 0;
            const needsTrades = manifest.capabilities.includes('trades');
            const needsDepth = manifest.capabilities.includes('depth') || manifest.capabilities.includes('depthHistory');
            const capabilityBlocked = (needsTrades && capability && capability.trades === false)
              || (needsDepth && capability && capability.depth === false);
            const reason = capabilityBlocked && capability?.reason ? capability.reason : null;
            return (
              <div
                key={`${tool.slug}@${tool.version}`}
                className={cn(
                  'rounded-xl border p-2 transition-colors',
                  attached ? 'border-white/20 bg-white/[0.05]' : 'border-white/10 bg-white/[0.02]',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[11px] font-semibold text-foreground">{manifest.name}</span>
                      <span className={cn(
                        'rounded border px-1 py-0.5 font-mono text-[9px] uppercase',
                        manifest.render.mode === 'python'
                          ? 'border-sky-400/30 bg-sky-500/10 text-sky-300'
                          : 'border-white/10 text-muted-foreground/70',
                      )}>
                        {manifest.render.mode === 'python' ? 'PY MODEL' : (KIND_LABEL[manifest.kind] ?? manifest.kind)}
                      </span>
                      {tool.scope === 'builtin' || tool.scope === 'example' ? (
                        <span className="font-mono text-[9px] text-muted-foreground/50">builtin</span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground/75">
                      {manifest.description || 'No description.'}
                    </p>
                    <p className="mt-1 font-mono text-[9px] text-muted-foreground/50">
                      {manifest.dataNeeds.join(' + ')} · {manifest.render.mode}
                      {tool.status ? ` · ${tool.status}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {attached ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onDetach(instances[0].instanceId)}
                          className="rounded-md border border-white/15 px-2 py-1 text-[10px] font-medium text-foreground hover:bg-accent/60"
                        >
                          Detach
                        </button>
                        {instances.length > 1 && (
                          <span className="font-mono text-[9px] text-muted-foreground/60">×{instances.length}</span>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(capabilityBlocked)}
                        title={reason ? `Unavailable: ${reason}` : `Attach ${manifest.name} as a ${placement}`}
                        onClick={() => onAttach(tool.slug, placement)}
                        className={cn(
                          'rounded-md border px-2 py-1 text-[10px] font-medium transition-colors',
                          capabilityBlocked
                            ? 'cursor-not-allowed border-white/5 text-muted-foreground/35'
                            : 'border-white/15 text-foreground hover:bg-accent/60',
                        )}
                      >
                        Attach
                      </button>
                    )}
                  </div>
                </div>
                {attached && instances[0] && (
                  <div className="mt-1.5">
                    {modelLoading?.has(instances[0].instanceId) && (
                      <p className="font-mono text-[9px] text-sky-300/80">Computing Python model…</p>
                    )}
                    {modelErrors?.get(instances[0].instanceId) && (
                      <p className="font-mono text-[9px] text-rose-300/90">
                        Error: {modelErrors.get(instances[0].instanceId)}
                      </p>
                    )}
                    {modelBundles?.get(instances[0].instanceId)?.diagnostics && (
                      <p className="font-mono text-[9px] text-emerald-300/75">
                        {modelBundles.get(instances[0].instanceId)?.diagnostics.computeMs}ms
                        {modelBundles.get(instances[0].instanceId)?.cached ? ' · cached' : ''}
                        {' · '}
                        {modelBundles.get(instances[0].instanceId)?.diagnostics.barCount} bars
                      </p>
                    )}
                    {onUpdateParams && Object.keys(manifest.params ?? {}).length > 0 && (
                      <ChartModelControls
                        paramsSpec={manifest.params}
                        values={instances[0].params ?? {}}
                        onChange={(nextParams) => onUpdateParams(instances[0].instanceId, nextParams)}
                      />
                    )}
                    {onInspectTool && (
                      <button
                        type="button"
                        onClick={() => onInspectTool(tool, instances[0].instanceId)}
                        className="mt-1.5 rounded border border-white/10 px-2 py-0.5 font-mono text-[9px] text-muted-foreground hover:bg-white/10 hover:text-foreground cursor-pointer"
                      >
                        Inspect / Edit Code
                      </button>
                    )}
                  </div>
                )}
                {reason && (
                  <p className="mt-1 text-[10px] text-amber-300/80">Unavailable here: {reason}</p>
                )}
                {attached && instances.map((instance) => (
                  <div key={instance.instanceId} className="mt-1 flex items-center justify-between rounded-md bg-black/20 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground/60">
                    <span>{instance.placement} · {instance.instanceId}</span>
                    <span>{Object.entries(instance.params).map(([k, v]) => `${k}=${String(v)}`).join(' ') || 'defaults'}</span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
