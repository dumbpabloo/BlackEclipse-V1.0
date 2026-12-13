'use client';

// ── Workbench — Plugins ──────────────────────────────────────────────────────
// Compact inventory of installed agent plugins. Read-only here; install,
// enable and secret management stay on the full Plugins surface, which this
// panel links to rather than duplicating.

import { useEffect, useState } from 'react';
import { Boxes, RefreshCw } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { listPlugins, type PluginRecord, type PluginSummary } from '@/lib/harness/clients/plugins-browser';

export function PluginsPanel() {
  const [plugins, setPlugins] = useState<PluginRecord[]>([]);
  const [summary, setSummary] = useState<PluginSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listPlugins();
      setPlugins(data.plugins);
      setSummary(data.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load plugins');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/10 px-3 py-2 text-[11px] text-muted-foreground">
        <span>
          {summary ? `${summary.enabled} of ${summary.installed} enabled` : 'Installed plugins'}
        </span>
        <button
          type="button"
          onClick={() => void refresh()}
          aria-label="Refresh plugins"
          title="Refresh"
          className="ml-auto rounded p-1 hover:bg-white/5 hover:text-foreground"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {error ? (
          <p className="px-2 py-3 text-xs text-rose-300">{error}</p>
        ) : loading && plugins.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground/60">Loading plugins…</p>
        ) : plugins.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <Boxes size={22} className="text-muted-foreground/40" />
            <p className="text-sm font-medium text-foreground">No plugins installed</p>
            <p className="max-w-[30ch] text-xs text-muted-foreground">
              Install an Agent Plugins bundle from the full Plugins surface.
            </p>
          </div>
        ) : (
          <ul className="space-y-1">
            {plugins.map((plugin) => (
              <li key={plugin.pluginId}>
                <div className="flex items-center gap-2 rounded-lg px-2 py-1.5">
                  <span
                    aria-hidden
                    className={cn(
                      'h-1.5 w-1.5 shrink-0 rounded-full',
                      plugin.enabled ? 'bg-emerald-400' : 'bg-muted-foreground/40',
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-medium text-foreground">
                      {plugin.name}
                    </span>
                    <span className="block truncate text-[10.5px] text-muted-foreground">
                      {plugin.publisher} · v{plugin.version}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-md border border-border/30 px-1.5 py-0.5 text-[9.5px] uppercase tracking-wide text-muted-foreground">
                    {plugin.health || plugin.status}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
