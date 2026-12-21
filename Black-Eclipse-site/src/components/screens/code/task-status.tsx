'use client';

// Derived, bounded progress status for one task. The runtime computes the report
// from existing durable rows; this panel only renders plain-language flags. It
// never offers a stop/approve decision from a flag.

import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n/use-t';
import { cn } from '@/lib/utils';
import { getCodeTaskStatus, type CodeTaskStatus } from '@/lib/harness/clients/code-browser';
import { statusActionKey, statusFlagKey } from '@/lib/harness/code-runtime';

export interface TaskStatusCardProps {
  taskId: string;
  /** Change this when the task row/progress updates to refetch the report. */
  refreshKey?: string | number | null;
}

export function TaskStatusCard({ taskId, refreshKey }: TaskStatusCardProps) {
  const t = useT();
  const [status, setStatus] = useState<CodeTaskStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let alive = true;
    void getCodeTaskStatus(taskId)
      .then((next) => {
        if (!alive) return;
        setStatus(next);
        setUnavailable(false);
      })
      .catch(() => {
        if (alive) setUnavailable(true);
      });
    return () => { alive = false; };
  }, [taskId, refreshKey]);

  if (unavailable && !status) {
    return (
      <div className="glass-card-subtle rounded-xl border border-border/40 p-3 text-[12px] text-muted-foreground">
        {t('code.status.unavailable')}
      </div>
    );
  }
  if (!status?.evaluation || !status.report) return null;

  const flags = status.evaluation.flags ?? [];
  const action = status.evaluation.action || 'report';
  return (
    <div className={cn(
      'glass-card-subtle rounded-xl border p-3 text-[12px]',
      action === 'stop' ? 'border-rose-500/40' : action === 'ask' ? 'border-amber-500/40' : 'border-border/40',
    )}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">{t('code.status.title')}</span>
        <span className="text-muted-foreground">{t(statusActionKey(action))}</span>
      </div>
      {flags.length === 0 ? (
        <div className="mt-1 text-muted-foreground">{t('code.status.steady')}</div>
      ) : (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-foreground/90">
          {flags.map((flag, index) => (
            <li key={`${flag.kind}:${index}`}>{t(statusFlagKey(flag.kind))}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
