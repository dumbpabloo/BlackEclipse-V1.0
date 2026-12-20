'use client';

// Frosted-glass modal/drawer to inspect, edit, save, and see diagnostics for
// a Python Quantitative Chart Model (or declarative/sandbox tool).

import React, { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { saveChartToolVersion } from '@/lib/chart/tools/store';
import type { ChartToolRecord, ModelBundleOutput } from '@/lib/chart/tools/types';

export interface ChartModelInspectorProps {
  tool: ChartToolRecord | null;
  bundle?: ModelBundleOutput | null;
  error?: string | null;
  onSaved: (updated: ChartToolRecord) => void;
  onClose: () => void;
}

function sourceTextOf(tool: ChartToolRecord): string {
  if (typeof tool.source === 'string') return tool.source;
  if (tool.source && typeof tool.source === 'object' && 'source' in tool.source && typeof tool.source.source === 'string') {
    return tool.source.source;
  }
  return JSON.stringify(tool.source ?? {}, null, 2);
}

function bumpPatch(version: string): string {
  const parts = version.split('.').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '1.0.1';
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

export function ChartModelInspector({
  tool,
  bundle,
  error,
  onSaved,
  onClose,
}: ChartModelInspectorProps) {
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState<string | null>(null);

  useEffect(() => {
    if (!tool) return;
    setCode(sourceTextOf(tool));
    setSaveErr(null);
    setSaveOk(null);
  }, [tool]);

  if (!tool) return null;

  const isPython = tool.manifest.render.mode === 'python';
  const handleSave = async () => {
    setSaving(true);
    setSaveErr(null);
    setSaveOk(null);
    const nextVersion = bumpPatch(tool.version);
    const nextManifest = { ...tool.manifest, version: nextVersion };
    let nextSource: { source: string } | Record<string, unknown>;
    if (isPython || tool.manifest.render.mode === 'sandbox') {
      nextSource = { source: code };
    } else {
      try {
        nextSource = JSON.parse(code) as Record<string, unknown>;
      } catch {
        setSaving(false);
        setSaveErr('Invalid JSON source.');
        return;
      }
    }
    const res = await saveChartToolVersion(tool.slug, { manifest: nextManifest, source: nextSource });
    setSaving(false);
    if (!res.ok || !res.tool) {
      setSaveErr(res.error ?? 'Failed to save version.');
      return;
    }
    setSaveOk(`Saved ${res.tool.slug}@${res.tool.version}`);
    onSaved(res.tool);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect ${tool.manifest.name}`}
    >
      <div className="glass-card flex h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/15 bg-zinc-950/90 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--ct-line)] px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate font-mono text-sm font-semibold text-foreground">
              {tool.manifest.name}{' '}
              <span className="text-[11px] font-normal text-muted-foreground">v{tool.version} · {tool.manifest.render.mode}</span>
            </h2>
            <p className="truncate text-[11px] text-muted-foreground/80">{tool.manifest.description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-white/10 hover:text-foreground cursor-pointer"
          >
            Close
          </button>
        </div>

        {(bundle?.diagnostics || error) && (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--ct-line)] bg-white/[0.02] px-4 py-2 font-mono text-[10px]">
            {bundle?.diagnostics && (
              <>
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                  {bundle.diagnostics.computeMs}ms{bundle.cached ? ' · cached' : ''}
                </span>
                <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-muted-foreground">
                  {bundle.diagnostics.barCount} bars · {bundle.diagnostics.provenance.symbol} {bundle.diagnostics.provenance.timeframe}
                </span>
                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                  Simulated (isEvidence: false)
                </span>
              </>
            )}
            {bundle?.diagnostics?.warnings?.map((w) => (
              <span key={w} className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-200">
                ⚠ {w}
              </span>
            ))}
            {error && (
              <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-rose-300">
                Error: {error}
              </span>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 p-3">
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            spellCheck={false}
            aria-label="Model source code"
            className="h-full w-full resize-none rounded-lg border border-white/10 bg-black/60 p-3 font-mono text-[11px] leading-relaxed text-zinc-100 outline-none focus:border-sky-400/50"
          />
        </div>

        <div className="flex items-center justify-between border-t border-[var(--ct-line)] px-4 py-2.5">
          <div className="font-mono text-[10px]">
            {saveErr && <span className="text-rose-400">{saveErr}</span>}
            {saveOk && <span className="text-emerald-400">{saveOk}</span>}
            {!saveErr && !saveOk && (
              <span className="text-muted-foreground/70">
                {isPython ? 'Runs inside the isolated Python sandbox (no network/writes).' : 'Validated before save.'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-white/10 px-3 py-1 text-[11px] text-muted-foreground hover:bg-white/5 hover:text-foreground cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className={cn(
                'rounded-md border border-sky-400/40 bg-sky-500/20 px-3 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/30 cursor-pointer',
                saving && 'opacity-50',
              )}
            >
              {saving ? 'Saving…' : `Run & Save v${bumpPatch(tool.version)}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
