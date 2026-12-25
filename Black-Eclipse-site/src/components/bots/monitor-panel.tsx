'use client';

// ── Proactive monitors (right-rail Monitors tab) ─────────────────────────────
// First the monitors the operator actually armed (real automations tagged
// `monitor`), with pause/resume. The closed catalogue stays behind an
// "+ Add monitor" picker so the rail is not a wall of templates.
// Creating one uses the real `/automations/monitors` route (saved off).

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Loader2, Plus, ShieldCheck } from '@/lib/icons';
import { cn } from '@/lib/utils';
import { useBotsStore } from '@/lib/bots/bots-store';
import { lifecycleLabel } from '@/lib/bots/state';
import type { AutomationView } from '@/lib/harness/clients/automation-browser';
import {
  createMonitor,
  listMonitors,
  pauseAutomation,
  resumeAutomation,
  type AdvisoryMonitorView,
} from '@/lib/harness/clients/automation-browser';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const PARAM_LABEL: Record<string, string> = {
  portfolio_id: 'Portfolio id',
  symbol: 'Symbol',
  threshold: 'Threshold',
};

export interface MonitorPanelProps {
  /** Real automation definitions tagged `monitor`. */
  monitors: AutomationView[];
  onSelectBot: (id: string) => void;
  onArmed?: () => void;
}

export function MonitorPanel({ monitors, onSelectBot, onArmed }: MonitorPanelProps) {
  const hydrate = useBotsStore((s) => s.hydrate);
  const [catalogue, setCatalogue] = useState<AdvisoryMonitorView[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [params, setParams] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadCatalogue = useCallback(async () => {
    try {
      setCatalogue(await listMonitors());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load monitors');
    }
  }, []);

  useEffect(() => {
    void loadCatalogue();
  }, [loadCatalogue]);

  const toggleMonitor = async (monitor: AutomationView) => {
    setBusyId(monitor.id);
    setError(null);
    try {
      if (monitor.state === 'active') await pauseAutomation(monitor.id);
      else await resumeAutomation(monitor.id);
      await hydrate();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update monitor');
    } finally {
      setBusyId(null);
    }
  };

  const arm = async (monitor: AdvisoryMonitorView) => {
    setBusyId(monitor.id);
    setError(null);
    setMessage(null);
    try {
      const numeric = (value: string) => (value.trim() !== '' && !Number.isNaN(Number(value)) ? Number(value) : value);
      const payload: Record<string, string | number> = {};
      for (const key of monitor.requiredParams) payload[key] = numeric(params[key] ?? '');
      const automation = await createMonitor({ monitorId: monitor.id, params: payload });
      setMessage(`Armed "${automation.name}" (saved off — enable it above).`);
      setOpenId(null);
      setParams({});
      onArmed?.();
      await hydrate();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to arm the monitor');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      {error && (
        <p className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-2 py-1.5 text-[10px] text-rose-300">
          {error}
        </p>
      )}
      {message && (
        <p className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5 text-[10px] text-muted-foreground">
          {message}
        </p>
      )}

      <section className="glass-card-subtle rounded-xl p-3">
        <header className="mb-1.5 flex items-baseline justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
            <ShieldCheck size={13} className="text-muted-foreground" />
            Armed monitors
          </h3>
          <span className="font-mono text-[10px] text-muted-foreground/70">{monitors.length}</span>
        </header>

        {monitors.length === 0 ? (
          <p className="text-[10.5px] text-muted-foreground/70">
            No monitors armed yet. Add one below — it starts saved off.
          </p>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            {monitors.map((monitor) => {
              const active = monitor.state === 'active';
              const expression = monitor.condition?.expression ?? monitor.trigger.condition?.expression ?? '';
              return (
                <div key={monitor.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                  <span
                    className={cn(
                      'h-1.5 w-1.5 shrink-0 rounded-full',
                      active ? 'bg-primary' : 'bg-muted-foreground/40',
                    )}
                    aria-label={active ? 'Active' : lifecycleLabel(monitor.state)}
                  />
                  <button
                    type="button"
                    onClick={() => onSelectBot(monitor.id)}
                    className="min-w-0 flex-1 text-left"
                    title={monitor.name}
                  >
                    <span className="block truncate text-[11.5px] font-medium text-foreground">{monitor.name}</span>
                    <span className="block truncate text-[9.5px] text-muted-foreground">
                      {lifecycleLabel(monitor.state)}
                      {expression ? ` · ${expression}` : ''}
                    </span>
                  </button>
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-[22px] shrink-0 px-2 text-[10px]"
                    disabled={busyId === monitor.id}
                    onClick={() => void toggleMonitor(monitor)}
                  >
                    {busyId === monitor.id && <Loader2 size={11} className="animate-spin" />}
                    {active ? 'Pause' : 'Enable'}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="glass-card-subtle rounded-xl p-3">
        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          className="flex w-full items-center gap-1.5 text-left text-[11px] font-medium text-muted-foreground hover:text-foreground"
          aria-expanded={pickerOpen}
        >
          <Plus size={13} className="shrink-0" />
          <span className="flex-1">Add monitor</span>
          <ChevronDown
            size={13}
            className={cn('shrink-0 transition-transform', pickerOpen && 'rotate-180')}
          />
        </button>

        {pickerOpen && (
          <div className="mt-2 divide-y divide-white/[0.05]">
            {catalogue.length === 0 ? (
              <p className="text-[10.5px] text-muted-foreground/70">No monitors available.</p>
            ) : catalogue.map((m) => (
              <div key={m.id} className="py-2 first:pt-0 last:pb-0">
                <button
                  type="button"
                  onClick={() => { setOpenId(openId === m.id ? null : m.id); setParams({}); setMessage(null); }}
                  className="flex w-full items-center gap-2 text-left"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-medium text-foreground">{m.label}</span>
                    <span className="block truncate text-[9.5px] text-muted-foreground">{m.description}</span>
                  </span>
                  <Plus size={12} className={cn('shrink-0 text-muted-foreground transition-transform', openId === m.id && 'rotate-45')} />
                </button>
                {openId === m.id && (
                  <div className="mt-2 space-y-1.5">
                    <code className="block break-all rounded bg-black/30 px-1.5 py-1 text-[10px] text-muted-foreground">
                      {m.condition}
                    </code>
                    {m.requiredParams.map((key) => (
                      <Input
                        key={key}
                        value={params[key] ?? ''}
                        onChange={(e) => setParams((p) => ({ ...p, [key]: e.target.value }))}
                        placeholder={PARAM_LABEL[key] ?? key}
                        className="h-7 text-[11px]"
                        aria-label={PARAM_LABEL[key] ?? key}
                      />
                    ))}
                    <Button
                      size="xs"
                      className="h-[24px] px-2.5 text-[10px]"
                      disabled={busyId === m.id}
                      onClick={() => void arm(m)}
                    >
                      {busyId === m.id ? <Loader2 size={12} className="animate-spin" /> : null}
                      Arm monitor
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
