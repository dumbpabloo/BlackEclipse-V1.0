'use client';

/**
 * Dev-only UI Runtime Inspector (inspired by `@copilotkit/web-inspector`).
 *
 * Displays live `ContextStore` items, registered frontend tools, and registered
 * tool renderers for debugging Intelligent Chat UI v2.
 */

import React, { useState } from 'react';
import {
  eclipseContextStore,
  eclipseFrontendTools,
  eclipseToolRenderers,
} from './registry';

export function UiRuntimeInspector() {
  const [open, setOpen] = useState(false);

  const contextItems = eclipseContextStore.getSnapshot();
  const frontendTools = eclipseFrontendTools.listAdvertisedTools();
  const renderers = eclipseToolRenderers.listNames();

  return (
    <div className="fixed bottom-4 right-4 z-50 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="glass-card rounded-full border border-white/15 px-3 py-1.5 font-mono text-[11px] text-foreground/80 shadow-lg hover:text-foreground cursor-pointer"
      >
        UI Inspector ({contextItems.length} ctx · {renderers.length} renderers)
      </button>

      {open && (
        <div className="glass-card mt-2 max-h-96 w-80 overflow-auto rounded-2xl border border-white/15 p-3 shadow-2xl">
          <div className="mb-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Live Context ({contextItems.length})
          </div>
          <pre className="mb-3 max-h-28 overflow-auto rounded-lg bg-black/40 p-2 font-mono text-[10px] text-foreground/85">
            {JSON.stringify(contextItems, null, 2)}
          </pre>

          <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Frontend Tools ({frontendTools.length})
          </div>
          <div className="mb-3 flex flex-wrap gap-1">
            {frontendTools.map((t) => (
              <span key={t.name} className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px]">
                {t.name}
              </span>
            ))}
          </div>

          <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Registered Renderers ({renderers.length})
          </div>
          <div className="flex flex-wrap gap-1">
            {renderers.map((name) => (
              <span key={name} className="rounded bg-primary/20 px-1.5 py-0.5 font-mono text-[10px] text-primary">
                {name}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
