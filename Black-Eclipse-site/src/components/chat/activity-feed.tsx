'use client';

// ── ActivityFeed — the tools/retrieval a turn used, as a collapsible group ───
// Sits above the assistant prose. Expanded by default: EVERY step is visible —
// the feed never traps steps behind its own scrollbar. Collapsing is the
// user's choice via the header. The header names the latest running step, so
// the current operation is readable even after the user collapses the list.
//
// Two presentation modes share this one component:
//   compact  — the floating dock (tight rows)
//   detailed — full-page chat (roomier rows)
// Both render the same `ActivityItemRow`; only density differs.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, ChevronRight } from '@/lib/icons';
import { DotGrid } from '@/components/ui/ascii-loader';
import { cn } from '@/lib/utils';
import type { ActivityItem, ResponseStatus, TurnChange } from '@/lib/agent/response-model';
import { activityCategory, changedFiles, groupActivities, type ActivityCategory } from '@/lib/agent/activity-groups';
import { useChatAppearanceStore } from '@/lib/chat/appearance';
import { ActivityItemRow } from './activity-item';
import { TRANSCRIPT_ROW } from './chat-layout';

export interface ActivityFeedProps {
  activities: ActivityItem[];
  /** The turn's changes, so each edit row can own its diff. */
  changes?: TurnChange[];
  /** The live turn status — drives auto-expand and the header state. */
  status?: ResponseStatus;
  /** Tighter styling for the floating dock. */
  compact?: boolean;
  /**
   * `true` (default) auto-expands while the run is live and collapses when it
   * ends. `false` keeps it collapsed unless the user opens it.
   */
  autoExpand?: boolean;
}

/** Distinct sources/providers consulted, for the collapsed summary. */
function sourceCount(items: ActivityItem[]): number {
  const set = new Set(items.filter((a) => a.kind === 'retrieval').map((a) => a.name));
  return set.size;
}

export function ActivityFeed({ activities, changes = [], status, compact = false, autoExpand = true }: ActivityFeedProps) {
  const [open, setOpen] = useState(true);
  const userToggled = useRef(false);
  const feedId = useId();
  const showDiffs = useChatAppearanceStore((s) => s.appearance.showDiffs);

  const working = status === 'queued' || status === 'planning' || status === 'tool_running' || status === 'streaming';
  const failures = useMemo(() => activities.filter((a) => a.status === 'failed').length, [activities]);
  const sources = useMemo(() => sourceCount(activities), [activities]);
  // The step the agent is on right now (or the last one it finished). Named in
  // the header so the newest step stays visible even when the list is collapsed.
  const latest = useMemo(() => {
    for (let i = activities.length - 1; i >= 0; i -= 1) {
      if (activities[i].status === 'running') return activities[i];
    }
    return activities[activities.length - 1];
  }, [activities]);
  const groups = useMemo(() => groupActivities(activities), [activities]);
  // Every action stays visible while the run works. Folding all but the newest
  // three rows behind an "N earlier actions" line made a live turn look frozen
  // on "3 steps": the eye could not tell a slow tool from a dead run. The log is
  // the proof of work, so it is never truncated mid-run.
  const changeByToolCall = useMemo(() => {
    const map = new Map<string, TurnChange>();
    for (const change of changes) {
      for (const id of change.toolCallIds ?? []) map.set(id, change);
    }
    return map;
  }, [changes]);
  const resolveChange = (item: ActivityItem): TurnChange | undefined => {
    const byId = changeByToolCall.get(item.id);
    if (byId) return byId;
    // Path fallback is only for a file-edit row from a turn persisted before
    // change correlation existed. A change that names its tool call belongs to
    // that call alone — showing it on every row that touched the path would
    // duplicate the same diff.
    if (activityCategory(item) !== 'file') return undefined;
    const detail = item.detail?.trim();
    if (!detail) return undefined;
    const legacy = changes.filter((change) => !(change.toolCallIds?.length));
    const normalize = (value: string) => value.replace(/\\/g, '/').replace(/^\.\//, '');
    const exact = legacy.find((change) => normalize(change.path) === normalize(detail));
    if (exact) return exact;
    const pieces = detail.split(/[,\n]/).map((piece) => piece.trim()).filter(Boolean);
    for (const piece of pieces) {
      const match = legacy.find((change) => normalize(change.path) === normalize(piece));
      if (match) return match;
    }
    for (const change of legacy) {
      const target = normalize(change.path);
      if (pieces.some((piece) => {
        const candidate = normalize(piece);
        return candidate.endsWith(`/${target}`) || target.endsWith(`/${candidate}`);
      })) {
        return change;
      }
    }
    return undefined;
  };
  // The runtime's change records are authoritative; the activity detail is the
  // legacy fallback for turns persisted before change correlation existed.
  const filesChanged = useMemo(
    () => (changes.length > 0 ? changes.map((change) => change.path) : changedFiles(activities)),
    [activities, changes],
  );

  // Expanded by default while working (every step stays visible). Once a live
  // run transitions to `completed` with no failures or inline diffs to review,
  // auto-collapse so long past tool logs do not crowd the transcript — unless
  // the user manually toggled it.
  const wasWorkingRef = useRef(working);
  useEffect(() => {
    const prevWorking = wasWorkingRef.current;
    wasWorkingRef.current = working;
    if (!autoExpand || userToggled.current) return;
    if (working && activities.length > 0) {
      setOpen(true);
    } else if (prevWorking && !working && status === 'completed' && failures === 0 && changes.length === 0) {
      setOpen(false);
    }
  }, [working, status, activities.length, failures, changes.length, autoExpand]);

  // No tool activity means there is nothing to show; the capability card that
  // used to fill this branch was removed from the transcript as noise.
  if (activities.length === 0) return null;

  const toggle = () => {
    userToggled.current = true;
    setOpen((v) => !v);
  };

  const summary = (() => {
    // These are tool/retrieval actions, not the runtime's model steps: one
    // model step can issue several actions. Calling them "steps" made the feed
    // disagree with the run's step counter.
    const parts: string[] = [`${activities.length} action${activities.length === 1 ? '' : 's'}`];
    if (sources > 0) parts.push(`${sources} source${sources === 1 ? '' : 's'}`);
    if (filesChanged.length > 0) parts.push(`${filesChanged.length} file${filesChanged.length === 1 ? '' : 's'}`);
    if (failures > 0) parts.push(`${failures} failed`);
    return parts.join(' · ');
  })();

  const CATEGORY_LABEL: Record<ActivityCategory, string> = {
    context: 'Context',
    read: 'Reading',
    file: 'Changes',
    events: 'Running',
    subagent: 'Delegated',
    other: 'Actions',
  };

  return (
    // The activity list is a LOG, not prose: it spans the full transcript
    // column so the label and its timing/duration sit on one row instead of
    // being flung to the edges of a narrow measure.
    <div className={cn(TRANSCRIPT_ROW, compact ? 'mb-2 text-[11px]' : 'mb-3')}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={feedId}
        className="flex w-full items-center gap-2 px-0.5 py-1 text-left transition-colors cursor-pointer"
      >
        <span className={cn('shrink-0', working ? 'text-primary' : failures > 0 ? 'text-amber-400' : 'text-muted-foreground/70')}>
          {working ? <DotGrid size={compact ? 11 : 13} className="text-primary" />
            : failures > 0 ? <AlertCircle size={compact ? 11 : 13} />
            : <Check size={compact ? 11 : 13} />}
        </span>
        <span className={cn('min-w-0 flex-1 truncate', compact ? 'text-[11px]' : 'text-[12px]')}>
          <span className="font-medium text-foreground">{working ? 'Working' : 'Activity'}</span>
          {working && latest && (
            <span className="ml-1.5 text-foreground/80">
              {latest.label}{latest.detail ? ` · ${latest.detail}` : ''}
            </span>
          )}
          <span className="ml-1.5 text-muted-foreground">{summary}</span>
        </span>
        <ChevronRight
          size={compact ? 12 : 14}
          className={cn('shrink-0 text-muted-foreground/50 transition-transform', open && 'rotate-90')}
        />
      </button>

      {open && (
        <div
          id={feedId}
          className={cn(compact ? 'space-y-0.5' : 'space-y-1')}
        >
          {filesChanged.length > 0 && (
            <div className="mb-1 flex flex-wrap items-center gap-1 rounded-md border border-border/30 bg-background/30 px-1.5 py-1">
              <span className="text-[10px] tracking-wide text-muted-foreground/60">
                Changed this turn
              </span>
              {filesChanged.slice(0, 8).map((path) => (
                <span
                  key={path}
                  title={path}
                  className="max-w-[13rem] truncate rounded border border-border/30 px-1 py-0.5 font-mono text-[10px] text-foreground/80"
                >
                  {path.slice(path.lastIndexOf('/') + 1)}
                </span>
              ))}
              {filesChanged.length > 8 && (
                <span className="text-[10px] text-muted-foreground/60">+{filesChanged.length - 8} more</span>
              )}
            </div>
          )}
          {groups.map((group, groupIndex) => {
            const items = group.items;
            if (items.length === 0) return null;
            return (
              <div key={`${group.category}:${groupIndex}`} className={cn(groupIndex > 0 && 'pt-0.5')}>
                {groups.length > 1 && (
                  <div className="flex items-center gap-1.5 px-0.5 pb-0.5 text-[10px] tracking-wide text-muted-foreground/50">
                    <span>{CATEGORY_LABEL[group.category]}</span>
                    <span className="text-muted-foreground/35">{items.length}</span>
                  </div>
                )}
                {items.map((item) => (
                  <ActivityItemRow
                    key={item.id}
                    item={item}
                    change={resolveChange(item)}
                    showDiffs={showDiffs}
                    compact={compact}
                    latest={working && latest?.id === item.id}
                  />
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
