'use client';

// Compact native Research Mode strip/activity card. Inactive: a small trigger
// with a bounded goal/budget form (hidden while the feature flag is off).
// Active/paused: status, caps, unknown-cost disclosure, latest reviewer verdict,
// a bounded work/review timeline, report link, grant scope and Pause/Resume/Stop.
// Server state is authoritative; every action calls the front door.

import { useEffect, useRef, useState } from 'react';

import type { ResearchReview, ResearchTurn } from '@/lib/harness/clients/research-browser';
import { useResearchWatch } from '@/lib/harness/use-research-watch';
import { openReportArtifact } from '@/lib/artifacts/report-open';
import { cn } from '@/lib/utils';
import { ResearchExperimentTree } from './research-experiment-tree';

interface ResearchBarProps {
  sessionId?: string | null;
  className?: string;
  /** Test/story seam; the chat mount leaves the start form closed. */
  defaultOpen?: boolean;
}

function fmtTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function fmtNumber(value: unknown, fallback = '—'): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback;
}

function turnLine(turn: ResearchTurn): string {
  const summary = turn.summary as { outputHead?: unknown; error?: unknown } | undefined;
  const detail = turn.error || (typeof summary?.error === 'string' ? summary.error : '')
    || (typeof summary?.outputHead === 'string' ? summary.outputHead : '');
  return `${turn.kind} #${turn.ordinal} · ${turn.status} · ${turn.trigger}${detail ? ` — ${String(detail).slice(0, 140)}` : ''}`;
}

function reviewLine(review: ResearchReview): string {
  const refs = review.evidenceRefs?.length ? ` · evidence ${review.evidenceRefs.join(', ')}` : '';
  return `${review.verdict} / ${review.recommendedMove} — ${review.summary}${refs}`;
}

export function ResearchBar({ sessionId, className, defaultOpen = false }: ResearchBarProps) {
  const { state, error, busy, start, pause, resume, stop } = useResearchWatch(sessionId);
  const [open, setOpen] = useState(defaultOpen);
  const [goal, setGoal] = useState('');
  const [maxWorkTurns, setMaxWorkTurns] = useState('12');
  const [maxMinutes, setMaxMinutes] = useState('120');
  const [workspaceId, setWorkspaceId] = useState('');
  const [reviewerModel, setReviewerModel] = useState('');
  const [treeStrategy, setTreeStrategy] = useState<'latest' | 'round_robin' | 'sota_weighted' | 'puct_mcts'>('latest');
  const [maxParallelTraces, setMaxParallelTraces] = useState('1');
  const [quantCoOpt, setQuantCoOpt] = useState(false);
  // A Research Mode report is generated when the session finishes: when its
  // reportArtifactId appears while this chat is open, open it in the right dock.
  // The first polled state is only a baseline (never reopens an old report).
  const seenReportRef = useRef<{ sessionId: string | null | undefined; id: string | null | undefined }>({
    sessionId: undefined,
    id: undefined,
  });
  const reportId = state?.session?.reportArtifactId ?? null;
  useEffect(() => {
    if (!state) return;
    if (seenReportRef.current.sessionId !== sessionId || seenReportRef.current.id === undefined) {
      seenReportRef.current = { sessionId, id: reportId };
      return;
    }
    if (reportId && reportId !== seenReportRef.current.id) {
      openReportArtifact(reportId, 'Research report');
    }
    seenReportRef.current = { sessionId, id: reportId };
  }, [reportId, sessionId, state]);

  if (!sessionId) return null;
  const session = state?.session ?? null;
  const active = session ? session.status === 'active' || session.status === 'paused' : false;
  const mode = state?.mode ?? 'on';

  // Feature flag off and no live session: stay invisible (the `/research`
  // command still explains how to enable it). Before the first poll the strip
  // also stays quiet instead of flashing a dead Start button.
  if (!state || (mode === 'off' && !active)) return null;

  if (!active) {
    return (
      <div className={cn('mb-2 flex flex-wrap items-center gap-2 text-[11px]', className)}>
        <button
          type="button"
          className="rounded-full border border-border/60 px-2.5 py-1 text-muted-foreground hover:text-foreground"
          onClick={() => setOpen((value) => !value)}
        >
          Research Mode
        </button>
        {session && !open ? (
          <span className="truncate text-[10px] text-muted-foreground">
            {session.status} · {session.stopReason || session.goal}
          </span>
        ) : null}
        {session?.reportArtifactId && !open ? (
          <a
            className="text-[10px] text-sky-300 underline-offset-2 hover:underline"
            href={`/api/artifacts/${encodeURIComponent(session.reportArtifactId)}/download`}
            target="_blank"
            rel="noreferrer"
          >
            report
          </a>
        ) : null}
        {open ? (
          <form
            className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-border/60 glass-card px-2.5 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!goal.trim()) return;
              const budget: Record<string, unknown> = {};
              const turns = Number(maxWorkTurns);
              if (Number.isFinite(turns) && turns >= 1) budget.maxWorkTurns = Math.min(100, Math.floor(turns));
              const minutes = Number(maxMinutes);
              if (Number.isFinite(minutes) && minutes >= 1) budget.maxWallMinutes = Math.min(10_080, Math.floor(minutes));
              const traces = Number(maxParallelTraces);
              if (Number.isFinite(traces) && traces >= 1) budget.maxParallelTraces = Math.min(4, Math.floor(traces));
              if (treeStrategy !== 'latest') budget.treeStrategy = treeStrategy;
              if (quantCoOpt) budget.quantCoOpt = true;
              void start({
                goal: goal.trim(),
                budget,
                ...(workspaceId.trim() ? { workspaceId: workspaceId.trim() } : {}),
                ...(reviewerModel.trim() ? { reviewerModel: reviewerModel.trim() } : {}),
              });
              setOpen(false);
            }}
          >
            <input
              aria-label="Research goal"
              className="min-w-[180px] flex-1 bg-transparent px-1 text-[11px] text-foreground outline-none placeholder:text-muted-foreground"
              placeholder="Open-ended goal, e.g. lower validation loss below 1.47"
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
            />
            <input
              aria-label="Max work turns"
              type="number"
              min={1}
              max={100}
              className="w-16 rounded border border-border/60 bg-transparent px-1.5 py-0.5 text-[11px] text-foreground"
              value={maxWorkTurns}
              onChange={(event) => setMaxWorkTurns(event.target.value)}
            />
            <input
              aria-label="Max minutes"
              type="number"
              min={1}
              max={10080}
              className="w-16 rounded border border-border/60 bg-transparent px-1.5 py-0.5 text-[11px] text-foreground"
              value={maxMinutes}
              onChange={(event) => setMaxMinutes(event.target.value)}
            />
            <input
              aria-label="Workspace id"
              className="w-28 rounded border border-border/60 bg-transparent px-1.5 py-0.5 font-mono text-[10px] text-foreground"
              placeholder="workspace (opt)"
              value={workspaceId}
              onChange={(event) => setWorkspaceId(event.target.value)}
            />
            <input
              aria-label="Reviewer model"
              className="w-32 rounded border border-border/60 bg-transparent px-1.5 py-0.5 font-mono text-[10px] text-foreground"
              placeholder="provider/model (opt)"
              value={reviewerModel}
              onChange={(event) => setReviewerModel(event.target.value)}
            />
            <select
              aria-label="Tree strategy"
              className="rounded border border-border/60 bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground"
              value={treeStrategy}
              onChange={(event) =>
                setTreeStrategy(event.target.value as 'latest' | 'round_robin' | 'sota_weighted' | 'puct_mcts')
              }
            >
              <option value="latest">latest</option>
              <option value="round_robin">round_robin</option>
              <option value="sota_weighted">sota_weighted</option>
              <option value="puct_mcts">puct_mcts</option>
            </select>
            <input
              aria-label="Parallel traces"
              type="number"
              min={1}
              max={4}
              title="Parallel traces (1-4)"
              className="w-12 rounded border border-border/60 bg-transparent px-1.5 py-0.5 font-mono text-[10px] text-foreground"
              value={maxParallelTraces}
              onChange={(event) => setMaxParallelTraces(event.target.value)}
            />
            <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-muted-foreground">
              <input
                aria-label="Quant Co-Opt Bandit"
                type="checkbox"
                checked={quantCoOpt}
                onChange={(event) => setQuantCoOpt(event.target.checked)}
              />
              <span>Co-Opt</span>
            </label>
            <button
              type="submit"
              disabled={busy || !goal.trim()}
              className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[11px] text-emerald-300 disabled:opacity-40"
            >
              Start
            </button>
            <span className="w-full text-[10px] text-muted-foreground">
              Billed per model token while active; bounded by turns/minutes and one driver per chat.
              {mode === 'shadow' ? ' Shadow mode records would-be turns without launching them.' : ''}
            </span>
            {error ? <span className="w-full text-[10px] text-amber-300">{error}</span> : null}
          </form>
        ) : null}
      </div>
    );
  }

  if (!session) return null;
  const budget = state?.budgetView ?? {};
  const latest = state?.latestReview ?? state?.reviews?.[state.reviews.length - 1] ?? null;
  const grant = state?.grant;
  const usage = session.usage ?? {};
  const cost = typeof usage.costUsd === 'number'
    ? `$${usage.costUsd.toFixed(4)}${usage.costEstimated === true ? ' (est.)' : ''}`
    : 'UNAVAILABLE';
  const work = fmtNumber(budget.workTurns, fmtNumber(session.workTurns, '0'));
  const reviews = fmtNumber(budget.reviewTurns, fmtNumber(session.reviewTurns, '0'));
  const turns = state?.turns ?? [];
  const reviewHistory = state?.reviews ?? [];

  return (
    <div
      className={cn(
        'mb-2 rounded-2xl border border-border/60 glass-card px-3 py-2 text-[11px]',
        className,
      )}
      data-research-bar
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium text-foreground">Research</span>
        <span
          className={cn(
            'rounded-full px-1.5 py-0.5 text-[10px] uppercase tracking-wide',
            session.status === 'active'
              ? 'bg-emerald-400/15 text-emerald-300'
              : 'bg-amber-400/15 text-amber-300',
          )}
        >
          {session.status} · {session.phase}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={session.goal}>
          {session.goal}
        </span>
        <div className="flex items-center gap-1">
          {session.status === 'active' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void pause()}
              className="rounded-full border border-border/60 px-2 py-0.5 hover:text-foreground disabled:opacity-40"
            >
              Pause
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void resume()}
              className="rounded-full border border-border/60 px-2 py-0.5 hover:text-foreground disabled:opacity-40"
            >
              Resume
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void stop('operator stopped from chat')}
            className="rounded-full border border-rose-400/30 bg-rose-400/10 px-2 py-0.5 text-rose-300 disabled:opacity-40"
          >
            Stop
          </button>
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
        <span>work {work}/{fmtNumber(budget.maxWorkTurns)}</span>
        <span>reviews {reviews}/{fmtNumber(budget.maxReviews)}</span>
        <span>quiet {fmtNumber(session.quietWakes, '0')}/{fmtNumber(budget.maxQuietWakes)}</span>
        <span>tokens {usage.tokens == null ? 'UNAVAILABLE' : String(usage.tokens)}</span>
        <span>cost {cost}</span>
        <span>next {fmtTime(session.nextWakeAt)}</span>
        {grant ? (
          <span
            title={`tools: ${grant.tools.join(', ')} · expires ${grant.expiresAt ?? '—'} · Stop revokes the grant`}
            className="font-mono"
          >
            grant {grant.status} · uses {grant.uses} · {grant.tools.length} tools
          </span>
        ) : null}
      </div>
      <div className="mt-0.5 text-[10px] text-muted-foreground/80">
        Billed per model token while active. Stop revokes the session grant and cancels queued turns.
      </div>
      <ResearchExperimentTree
        refreshKey={turns.length}
        treeStrategy={typeof session.budget?.treeStrategy === 'string' ? session.budget.treeStrategy : undefined}
        quantCoOpt={session.budget?.quantCoOpt === true}
        banditDecision={
          usage.lastBanditDecision && typeof usage.lastBanditDecision === 'object'
            ? (usage.lastBanditDecision as { arm?: string; pulls?: Record<string, number>; eligibleArms?: string[] })
            : null
        }
      />
      {latest ? (
        <div className="mt-1 text-[10px] text-muted-foreground" title={latest.summary}>
          Reviewer: <span className="font-medium text-foreground">{latest.verdict}</span> / {latest.recommendedMove}
          {' — '}
          {latest.summary}
          {latest.nextIdea ? <span className="block">Next idea: {latest.nextIdea}</span> : null}
          {latest.evidenceRefs?.length ? (
            <span className="block font-mono">Evidence: {latest.evidenceRefs.join(', ')}</span>
          ) : null}
        </div>
      ) : null}
      {turns.length || reviewHistory.length || session.reportArtifactId ? (
        <details className="mt-1 text-[10px] text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">
            Activity · {turns.length} turn(s) · {reviewHistory.length} review(s)
          </summary>
          <div className="mt-1 space-y-0.5">
            {turns.slice(-12).map((turn) => (
              <div key={turn.id} className="truncate" title={turnLine(turn)}>
                {turnLine(turn)}
                {turn.runId ? <span className="font-mono"> · {turn.runId}</span> : null}
              </div>
            ))}
            {reviewHistory.slice(-6).map((review) => (
              <div key={review.id} className="truncate" title={reviewLine(review)}>
                review · {reviewLine(review)}
              </div>
            ))}
            {session.reportArtifactId ? (
              <a
                className="inline-block text-sky-300 underline-offset-2 hover:underline"
                href={`/api/artifacts/${encodeURIComponent(session.reportArtifactId)}/download`}
                target="_blank"
                rel="noreferrer"
              >
                Research report artifact
              </a>
            ) : null}
          </div>
        </details>
      ) : null}
      {error ? <div className="mt-1 text-[10px] text-amber-300">{error}</div> : null}
    </div>
  );
}
