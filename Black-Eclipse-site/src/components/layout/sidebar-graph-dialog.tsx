'use client';

// ── Sidebar graph browser ───────────────────────────────────────────────────
// One pop-up that shows the learning-journey provenance graph (memory ↔ skill ↔
// correction ↔ promotion …) from `GET /api/learning/journey`.
//
// The Investor Eye relationship graph is deliberately NOT duplicated here. It
// is a live view of the ingested-event graph and lives in its own Investor Eye
// panel; this pop-up answers a different question — what Eclipse has learned.
// A second copy in the sidebar added no capability and risked the two views
// drifting apart.

import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Network, Loader2 } from '@/lib/icons';
import { useT } from '@/lib/i18n';
import { learningJourney } from '@/lib/harness/clients/skills-browser';
import type { LearningJourney } from '@/lib/harness/skills-types';
import { LearningGraphChart } from '@/components/screens/skills/learning-graph';
import {
  LearningGraphFilters,
  useLearningGraphFilters,
} from '@/components/screens/skills/learning-graph-filters';

export function SidebarGraphDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(88dvh,860px)] w-[calc(100vw-2rem)] max-w-none flex-col gap-0 overflow-hidden rounded-3xl border border-white/10 glass-card-strong p-0 text-foreground sm:max-w-7xl">
        <DialogHeader className="shrink-0 border-b border-border/10 px-5 py-3.5">
          <DialogTitle className="flex items-center gap-1.5 text-sm font-semibold">
            <Network size={14} className="text-primary" />
            {t('sidebar.graph')}
          </DialogTitle>
          <DialogDescription className="text-[11px] text-muted-foreground">
            {t('sidebar.graphDialogHint')}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 p-3 sm:p-4">
          <SkillsGraph open={open} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Learning-journey provenance graph — fetched imperatively (no global store). */
function SkillsGraph({ open }: { open: boolean }) {
  const t = useT();
  const [graph, setGraph] = useState<LearningJourney | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);
    learningJourney()
      .then((g) => { if (alive) setGraph(g); })
      .catch((err) => { if (alive) setError(err instanceof Error ? err.message : t('sidebar.graphUnavailable')); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, t]);

  const { filter, setFilter, filteredGraph, kindCounts } = useLearningGraphFilters(graph);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 size={14} className="animate-spin" /> {t('common.loading')}
      </div>
    );
  }
  if (error) {
    return <div className="flex h-full items-center justify-center text-xs text-muted-foreground/70">{error}</div>;
  }
  if (!graph || graph.nodes.length === 0) {
    return <div className="flex h-full items-center justify-center text-xs text-muted-foreground/70">{t('sidebar.graphEmpty')}</div>;
  }

  const visibleGraph = filteredGraph ?? graph;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <LearningGraphFilters
        graph={graph}
        filter={filter}
        onChange={setFilter}
        filteredGraph={visibleGraph}
        kindCounts={kindCounts}
      />
      <div className="min-h-0 flex-1 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.015]">
        {visibleGraph.nodes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">No nodes match these filters</span>
            <span>Try a wider date range or clear a kind.</span>
          </div>
        ) : (
          <LearningGraphChart graph={visibleGraph} className="h-full w-full" />
        )}
      </div>
    </div>
  );
}
