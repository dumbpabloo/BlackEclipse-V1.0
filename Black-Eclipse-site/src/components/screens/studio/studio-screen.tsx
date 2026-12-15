'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { KernelSlotRenderer } from '@/components/workbench/kernel-slot-renderer';

type StudioTab = 'composition' | 'evolution' | 'self-edits';

export interface StudioCandidate {
  id: string;
  assetKind: string;
  summary: string;
  evidenceStatus: 'MEASURED_OK' | 'MEASURED_BAD' | 'UNMEASURED';
  applied: boolean;
}

export interface StudioScreenProps {
  initialCandidates?: StudioCandidate[];
  onKillSwitch?: () => void;
}

/**
 * Unified Self-Development & Evolution Studio (Kernel Plan Phase 7).
 * Brings Composition Inspector, Evolution & Prompt Lab (`MEASURED` vs
 * `UNMEASURED`), and Self-Edit Ledger into one frosted-glass surface.
 */
export function StudioScreen({ initialCandidates = [], onKillSwitch }: StudioScreenProps) {
  const [tab, setTab] = useState<StudioTab>('composition');
  const [killSwitchActive, setKillSwitchActive] = useState(false);

  const handleKillSwitch = () => {
    setKillSwitchActive(true);
    onKillSwitch?.();
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-4 p-4">
      <header className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/40 px-4 py-3">
        <div>
          <h1 className="text-sm font-semibold text-foreground">Eclipse Self-Development Studio</h1>
          <p className="text-xs text-muted-foreground">
            Inspect live kernel composition, review measured evolution candidates, and manage self-edits.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleKillSwitch}
            className={cn(
              'rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors',
              killSwitchActive
                ? 'border-destructive bg-destructive/20 text-destructive'
                : 'border-border/40 text-muted-foreground hover:border-destructive/60 hover:text-destructive',
            )}
          >
            {killSwitchActive ? 'Evolution Paused (Kill Switch)' : 'Evolution Kill Switch'}
          </button>
        </div>
      </header>

      <nav className="flex gap-2" aria-label="Studio sections">
        {(
          [
            ['composition', 'Composition & Plugins'],
            ['evolution', 'Evolution & Prompt Lab'],
            ['self-edits', 'Self-Edit Ledger'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              'rounded-lg border px-3 py-1.5 text-xs transition-colors',
              tab === id
                ? 'glass-card border-primary/50 text-foreground'
                : 'border-border/30 text-muted-foreground hover:bg-accent/40',
            )}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'composition' && (
          <div className="space-y-3">
            <div className="glass-card rounded-2xl border border-border/40 p-4 text-xs">
              <div className="font-medium text-foreground">Live Kernel Composition</div>
              <p className="mt-1 text-muted-foreground">
                Use <code className="font-mono">/create</code> in chat to inspect live services, prototype
                ephemeral packages, or author declarative UI panels.
              </p>
            </div>
            <KernelSlotRenderer slot="plugins.panel" />
          </div>
        )}

        {tab === 'evolution' && (
          <div className="space-y-2">
            {initialCandidates.length === 0 ? (
              <div className="glass-card rounded-2xl border border-border/40 p-4 text-xs text-muted-foreground">
                No evolution candidates queued. Only <span className="font-mono text-primary">MEASURED_OK</span>{' '}
                candidates may apply; <span className="font-mono text-amber-400">UNMEASURED</span> candidates are
                blocked from auto-apply.
              </div>
            ) : (
              initialCandidates.map((c) => (
                <div
                  key={c.id}
                  className="glass-card flex items-center justify-between gap-3 rounded-xl border border-border/40 p-3 text-xs"
                >
                  <div>
                    <div className="font-medium text-foreground">{c.summary}</div>
                    <div className="font-mono text-[10px] text-muted-foreground">
                      {c.assetKind} · {c.id}
                    </div>
                  </div>
                  <span
                    className={cn(
                      'rounded px-2 py-0.5 font-mono text-[10px]',
                      c.evidenceStatus === 'MEASURED_OK'
                        ? 'bg-primary/15 text-primary'
                        : c.evidenceStatus === 'MEASURED_BAD'
                          ? 'bg-destructive/15 text-destructive'
                          : 'bg-amber-500/15 text-amber-400',
                    )}
                  >
                    {c.evidenceStatus}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'self-edits' && (
          <div className="glass-card rounded-2xl border border-border/40 p-4 text-xs text-muted-foreground">
            Recent <code className="font-mono">/eclipsesdk</code> and <code className="font-mono">/create</code>{' '}
            promotions appear in-thread with one-click Dev Preview, Rebuild, and Rollback controls.
          </div>
        )}
      </main>
    </div>
  );
}
