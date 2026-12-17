'use client';

// Minimal host for dock-placement Chart Tools: renders table, text, readout
// and unavailable display-list commands as plain DOM rows.

import React from 'react';
import type { ToolRenderOutput } from '@/lib/chart/tools/types';

export function ChartToolDock({ outputs }: { outputs: ToolRenderOutput[] }) {
  const docks = outputs.filter((o) => o.placement === 'dock');
  if (docks.length === 0) return null;
  return (
    <div className="shrink-0 space-y-1 border-t border-[var(--ct-line)] bg-[var(--ct-panel)] p-1.5" data-chart-tool-dock>
      {docks.map((output) => (
        <section key={output.instanceId} className="rounded-lg border border-[var(--ct-line)] bg-black/20 p-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="truncate font-mono text-[10px] font-semibold text-foreground">{output.title}</h3>
            {output.readout.length > 0 && (
              <span className="shrink-0 font-mono text-[9px] text-muted-foreground/70">
                {output.readout.map((r) => `${r.label} ${r.value}`).join(' · ')}
              </span>
            )}
          </div>
          {output.display.map((cmd, index) => {
            if (cmd.t === 'table') {
              const rows = cmd.rows.slice(0, 12);
              return (
                <div key={index} className="mt-1 overflow-x-auto">
                  {cmd.title && <p className="text-[9px] text-muted-foreground/60">{cmd.title}</p>}
                  <table className="w-full border-collapse font-mono text-[9px] tabular-nums">
                    <thead>
                      <tr className="text-muted-foreground/60">
                        {cmd.columns.map((col, i) => (
                          <th key={i} className="px-1 py-0.5 text-left font-medium">{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, r) => (
                        <tr key={r} className="border-t border-white/5 text-foreground/85">
                          {row.map((cell, c) => (
                            <td key={c} className="px-1 py-0.5 text-left">{String(cell)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }
            if (cmd.t === 'text') {
              return (
                <p key={index} className="mt-1 text-[10px] leading-snug" style={cmd.color ? { color: cmd.color } : undefined}>
                  {cmd.text}
                </p>
              );
            }
            if (cmd.t === 'unavailable') {
              return (
                <p key={index} className="mt-1 text-[10px] text-amber-300/80">{cmd.message}</p>
              );
            }
            return null;
          })}
        </section>
      ))}
    </div>
  );
}
