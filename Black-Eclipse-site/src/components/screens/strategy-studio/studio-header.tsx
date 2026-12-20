'use client';

// ── Studio header ───────────────────────────────────────────────────────────
// Title, the bound strategy, the share link and refresh. Kept out of the screen
// so the screen stays about the workspace itself. Uses the shared PageHeader so
// Strategy Studio matches the other full-screen pages.

import React from 'react';
import { PageHeader } from '@/components/layout/page-header';
import { DesktopOnlyNotice } from '@/components/ui/desktop-only-notice';
import type { StrategyRecord } from '@/lib/backtest/backtest-client';
import { Activity, Check, FlaskConical, Link2, Loader2 } from '@/lib/icons';

export function StudioHeader({
  saved,
  loading,
  linkCopied,
  onShare,
  onRefresh,
}: {
  saved: StrategyRecord | null;
  loading: boolean;
  linkCopied: boolean;
  onShare: () => void;
  onRefresh: () => void;
}) {
  return (
    <>
      <DesktopOnlyNotice title="Strategy Studio" />

      <PageHeader
        icon={FlaskConical}
        title="Strategy Studio"
        description="Prompt → spec → deterministic backtest → robustness → paper · Python quant runtime"
        size="lg"
        className="mb-0 border-border/20 pb-4"
        actions={
          <>
            {saved ? (
              <span className="rounded-md border border-emerald-500/30 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                {saved.name || saved.id} · v{saved.version ?? saved.latestVersion}
              </span>
            ) : null}
            <button
              type="button"
              onClick={onShare}
              disabled={!saved}
              title="Copy a link that reopens this strategy and experiment"
              className="glass-button flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs disabled:opacity-40"
            >
              {linkCopied ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
              {linkCopied ? 'Copied' : 'Share'}
            </button>
            <button
              type="button"
              onClick={onRefresh}
              className="glass-button flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
              Refresh
            </button>
          </>
        }
      />
    </>
  );
}
