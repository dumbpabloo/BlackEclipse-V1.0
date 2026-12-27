'use client';

// ── Sidebar analytics sheet ──────────────────────────────────────────────────
// T3-style "Usage" surface opened from the sidebar footer. Reuses the Model
// Runtime usage view + pane, so numbers come from the runtime's own store and
// unknown cost stays "Not priced" (never a fabricated $0).

import { useCallback, useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { BarChart3, Loader2, RefreshCw } from '@/lib/icons';
import { useT } from '@/lib/i18n';
import { getRuntimeUsage } from '@/lib/harness/clients/model-runtime-browser';
import type { RuntimeUsageView } from '@/lib/harness/clients/model-runtime-browser';
import { UsagePane } from '@/components/screens/model-runtime/usage-pane';

export function SidebarAnalyticsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [days, setDays] = useState(30);
  const [usage, setUsage] = useState<RuntimeUsageView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (windowDays = days) => {
    setLoading(true);
    setError(null);
    try {
      setUsage(await getRuntimeUsage(windowDays));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('sidebar.analyticsUnavailable'));
    } finally {
      setLoading(false);
    }
  }, [days, t]);

  useEffect(() => {
    if (!open) return;
    void load(days);
  }, [open, days, load]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(88dvh,860px)] w-[calc(100vw-2rem)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border border-white/10 glass-card-strong p-0 text-foreground sm:max-w-5xl">
        <DialogHeader className="flex shrink-0 flex-col gap-1 border-b border-border/10 px-5 py-3.5">
          <div className="flex items-center gap-1.5">
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <BarChart3 size={15} className="text-muted-foreground" />
              {t('sidebar.analytics')}
            </DialogTitle>
            <button
              type="button"
              onClick={() => void load(days)}
              disabled={loading}
              className="be-side-icon-btn"
              aria-label={t('sidebar.analyticsRefresh')}
              title={t('sidebar.analyticsRefresh')}
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            </button>
          </div>
          <DialogDescription className="text-[11px] text-muted-foreground">
            {t('sidebar.analyticsDialogHint')}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {error ? (
            <p className="text-[12px] text-amber-300">{error}</p>
          ) : loading && !usage ? (
            <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Loader2 size={14} className="animate-spin" />
              {t('sidebar.analyticsLoading')}
            </div>
          ) : (
            <UsagePane usage={usage} days={days} onDaysChange={setDays} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
