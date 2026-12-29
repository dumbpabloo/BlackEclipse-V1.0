'use client';

// Compact, lazy-loaded Experiment DAG Tree + Rigor/Arm badges inside ResearchBar.
// Fetches from `/api/experiments` only when expanded; missing metrics always render
// `UNAVAILABLE` (never fabricated). Styled with BlackEclipse IMPRINT tokens.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  listExperimentMetrics,
  listExperiments,
  type ExperimentMetricRow,
  type ExperimentNode,
} from '@/lib/harness/clients/experiments-browser';
import { cn } from '@/lib/utils';

export interface BanditDecisionView {
  arm?: string;
  pulls?: Record<string, number>;
  eligibleArms?: string[];
}

interface ResearchExperimentTreeProps {
  /** Refetch trigger (e.g. turn count) while expanded. */
  refreshKey?: number | string;
  treeStrategy?: string;
  quantCoOpt?: boolean;
  banditDecision?: BanditDecisionView | null;
  className?: string;
}

interface TreeRow {
  node: ExperimentNode;
  depth: number;
}

function buildOrderedRows(nodes: ExperimentNode[]): TreeRow[] {
  const visible = nodes.filter((n) => !n.archived);
  const byParent = new Map<string | null, ExperimentNode[]>();
  const ids = new Set(visible.map((n) => n.id));
  for (const node of visible) {
    const key = node.parentId && ids.has(node.parentId) ? node.parentId : null;
    const bucket = byParent.get(key) ?? [];
    bucket.push(node);
    byParent.set(key, bucket);
  }

  const out: TreeRow[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const child of byParent.get(parentId) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      out.push({ node: child, depth: Math.min(depth, 5) });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function extractArm(node: ExperimentNode): string | null {
  const meta = node.metadata;
  if (!meta || typeof meta !== 'object') return null;
  if (typeof meta.arm === 'string' && meta.arm.trim()) return meta.arm.trim();
  const spec = meta.hypothesisSpec as { arm?: unknown } | undefined;
  if (spec && typeof spec.arm === 'string' && spec.arm.trim()) return spec.arm.trim();
  return null;
}

function extractRigorStatus(node: ExperimentNode): 'pass' | 'fail' | null {
  const meta = node.metadata;
  if (!meta || typeof meta !== 'object') return null;
  if (meta.rigorFailed === true) return 'fail';
  const staged = meta.stagedEval as { passed?: unknown } | undefined;
  if (staged && typeof staged.passed === 'boolean') return staged.passed ? 'pass' : 'fail';
  return null;
}

function statusTone(status: string): string {
  const s = status.toUpperCase();
  if (s === 'COMPLETED') return 'bg-emerald-400/15 text-emerald-300';
  if (s === 'FAILED') return 'bg-rose-400/15 text-rose-300';
  if (s === 'RUNNING') return 'bg-sky-400/15 text-sky-300';
  return 'bg-white/5 text-muted-foreground';
}

const MAX_VISIBLE_NODES = 12;

export function ResearchExperimentTree({
  refreshKey,
  treeStrategy,
  quantCoOpt,
  banditDecision,
  className,
}: ResearchExperimentTreeProps) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metricErrors, setMetricErrors] = useState(0);
  const [totalNodes, setTotalNodes] = useState(0);
  const [nodes, setNodes] = useState<ExperimentNode[]>([]);
  const [metricsByExp, setMetricsByExp] = useState<Record<string, ExperimentMetricRow[]>>({});

  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    setMetricErrors(0);
    try {
      const list = await listExperiments();
      if (seq !== reqSeqRef.current) return;
      setTotalNodes(list.length);
      const recent = list.slice(-MAX_VISIBLE_NODES);
      setNodes(recent);
      let failedMetrics = 0;
      const entries = await Promise.all(
        recent.map(async (exp) => {
          try {
            const ms = await listExperimentMetrics(exp.id, true);
            return [exp.id, ms] as const;
          } catch {
            failedMetrics += 1;
            return [exp.id, [] as ExperimentMetricRow[]] as const;
          }
        }),
      );
      if (seq !== reqSeqRef.current) return;
      setMetricErrors(failedMetrics);
      setMetricsByExp(Object.fromEntries(entries));
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load experiments');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!expanded) return;
    void load();
    return () => {
      reqSeqRef.current += 1;
    };
  }, [expanded, refreshKey, load]);

  const rows = useMemo(() => buildOrderedRows(nodes), [nodes]);
  const maxAbsMetric = useMemo(() => {
    let best = 0;
    for (const list of Object.values(metricsByExp)) {
      const top = list[list.length - 1];
      if (top && typeof top.value === 'number' && Number.isFinite(top.value)) {
        best = Math.max(best, Math.abs(top.value));
      }
    }
    return best;
  }, [metricsByExp]);

  return (
    <details
      className={cn('mt-1 text-[10px] text-muted-foreground', className)}
      open={expanded}
      onToggle={(event) => setExpanded((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer select-none hover:text-foreground">
        Experiment Tree
        {treeStrategy && treeStrategy !== 'latest' ? ` · ${treeStrategy}` : ''}
        {quantCoOpt ? ' · Bandit Co-Opt' : ''}
        {nodes.length ? ` · ${nodes.length} node(s)` : ''}
      </summary>
      <div className="mt-1.5 space-y-1 rounded-xl border border-white/5 bg-black/30 p-2">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="text-muted-foreground">
            Verified metrics only (<span className="font-mono">status=OK</span>); missing metrics show{' '}
            <span className="font-mono">UNAVAILABLE</span>.
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] hover:text-foreground disabled:opacity-40"
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        {error ? <div className="text-amber-300">{error}</div> : null}
        {metricErrors > 0 ? (
          <div className="text-amber-300">
            {metricErrors} metric lookup(s) failed; affected rows show UNAVAILABLE.
          </div>
        ) : null}
        {totalNodes > nodes.length ? (
          <div className="text-[9px] text-muted-foreground/80">
            Showing latest {nodes.length} of {totalNodes} experiments.
          </div>
        ) : null}
        {quantCoOpt && banditDecision?.arm ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/5 bg-white/[0.03] px-2 py-1 text-[9px]">
            <span className="uppercase tracking-wide text-muted-foreground">Bandit Next:</span>
            <span className="rounded-full bg-emerald-400/15 px-1.5 py-0.5 font-mono uppercase text-emerald-300">
              {banditDecision.arm}
            </span>
            {banditDecision.pulls
              ? Object.entries(banditDecision.pulls).map(([arm, count]) => (
                  <span key={arm} className="font-mono text-muted-foreground">
                    {arm}:{count}
                  </span>
                ))
              : null}
          </div>
        ) : null}
        {!loading && !error && rows.length === 0 ? (
          <div className="py-1 text-muted-foreground/80">No experiments recorded yet.</div>
        ) : null}
        <div className="space-y-1">
          {rows.map(({ node, depth }) => {
            const arm = extractArm(node);
            const rigor = extractRigorStatus(node);
            const metrics = metricsByExp[node.id] ?? [];
            const topMetric = metrics[metrics.length - 1];
            return (
              <div
                key={node.id}
                style={{ paddingLeft: `${depth * 12}px` }}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-white/5 pb-1 last:border-b-0 last:pb-0"
              >
                <span className={cn('rounded-full px-1.5 py-0.5 text-[9px] uppercase', statusTone(node.status))}>
                  {node.status}
                </span>
                {arm ? (
                  <span className="rounded-full border border-white/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-foreground/80">
                    {arm}
                  </span>
                ) : null}
                {rigor ? (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 font-mono text-[9px] uppercase',
                      rigor === 'pass' ? 'bg-emerald-400/15 text-emerald-300' : 'bg-rose-400/15 text-rose-300',
                    )}
                  >
                    {rigor === 'pass' ? 'rigor ok' : 'rigor fail'}
                  </span>
                ) : null}
                <span className="font-medium text-foreground" title={node.hypothesis || node.name}>
                  {node.name}
                </span>
                <span className="font-mono text-[9px] text-muted-foreground/80">{node.id}</span>
                <span className="ml-auto flex items-center gap-1.5 font-mono text-[10px] text-foreground">
                  {topMetric && typeof topMetric.value === 'number' && Number.isFinite(topMetric.value) ? (
                    <>
                      {maxAbsMetric > 0 ? (
                        <span className="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-white/10">
                          <span
                            className={cn(
                              'block h-full rounded-full',
                              topMetric.value >= 0 ? 'bg-emerald-400' : 'bg-rose-400',
                            )}
                            style={{ width: `${Math.max(8, Math.min(100, (Math.abs(topMetric.value) / maxAbsMetric) * 100))}%` }}
                          />
                        </span>
                      ) : null}
                      <span>{`${topMetric.name}=${topMetric.value.toFixed(3)}`}</span>
                    </>
                  ) : (
                    'UNAVAILABLE'
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </details>
  );
}
