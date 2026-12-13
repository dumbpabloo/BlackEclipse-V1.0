'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

export interface KernelSlotEntry {
  slot: string;
  id: string;
  title: string;
  pluginId: string;
}

export interface KernelSlotSpec {
  type: 'markdown' | 'keyvalue' | 'list' | 'status' | 'table';
  text?: string;
  items?: Array<{ label: string; value: string } | string>;
  status?: string;
}

export interface KernelSlotRendererProps {
  slot: string;
  className?: string;
}

/**
 * Renders declarative kernel UI slots (`workbench.panel`, `plugins.panel`,
 * `dashboard.widget`, etc.) using frosted-glass primitives. Strictly no raw HTML.
 */
export function KernelSlotRenderer({ slot, className }: KernelSlotRendererProps) {
  const [entries, setEntries] = useState<KernelSlotEntry[]>([]);
  const [specs, setSpecs] = useState<Record<string, KernelSlotSpec>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/kernel/ui/slots?slot=${encodeURIComponent(slot)}`);
        if (!res.ok) return;
        const body = (await res.json()) as { entries?: KernelSlotEntry[] };
        const list = body.entries ?? [];
        if (cancelled) return;
        setEntries(list);
        const rendered: Record<string, KernelSlotSpec> = {};
        for (const entry of list) {
          const r = await fetch(
            `/api/kernel/ui/slots/${encodeURIComponent(entry.slot)}/${encodeURIComponent(entry.id)}`,
          );
          if (r.ok) {
            rendered[entry.id] = (await r.json()) as KernelSlotSpec;
          }
        }
        if (!cancelled) setSpecs(rendered);
      } catch {
        // Non-fatal: empty slot state
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [slot]);

  if (loading || entries.length === 0) return null;

  return (
    <div className={cn('space-y-2', className)}>
      {entries.map((entry) => {
        const spec = specs[entry.id];
        return (
          <section
            key={`${entry.slot}:${entry.id}`}
            className="glass-card rounded-xl border border-border/40 p-3 text-xs"
          >
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-medium text-foreground">{entry.title || entry.id}</span>
              <span className="rounded bg-accent/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {entry.pluginId || 'kernel'}
              </span>
            </div>
            {spec?.type === 'keyvalue' && Array.isArray(spec.items) && (
              <dl className="grid grid-cols-2 gap-1 text-[11px]">
                {spec.items.map((item, idx) =>
                  typeof item === 'string' ? (
                    <div key={idx} className="col-span-2 text-muted-foreground">{item}</div>
                  ) : (
                    <div key={idx} className="flex justify-between gap-2">
                      <dt className="text-muted-foreground">{item.label}</dt>
                      <dd className="font-mono text-foreground">{item.value}</dd>
                    </div>
                  ),
                )}
              </dl>
            )}
            {spec?.type === 'list' && Array.isArray(spec.items) && (
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
                {spec.items.map((item, idx) => (
                  <li key={idx}>{typeof item === 'string' ? item : `${item.label}: ${item.value}`}</li>
                ))}
              </ul>
            )}
            {spec?.type === 'status' && (
              <div className="text-[11px] text-primary">{spec.status ?? spec.text ?? 'OK'}</div>
            )}
            {(!spec || spec.type === 'markdown') && (
              <div className="whitespace-pre-wrap text-[11px] text-muted-foreground">
                {spec?.text ?? ''}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
