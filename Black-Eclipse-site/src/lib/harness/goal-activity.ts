// ── Goal activity ─────────────────────────────────────────────────────────────
// A goal turn runs as a background TASK, not as a chat run, so it never reaches
// the chat's SSE stream. The chat still has to show what the turn is doing: this
// module turns the persisted tool-execution rows of the turn's run into the SAME
// `ActivityItem` shape the live chat feed renders, so one component displays
// both. Pure + deterministic (no fetching, no React) so it is unit-testable.

import { applyDelegationEvent } from '@/lib/agent/delegation-reducer';
import { normalizeHarnessEvent } from '@/lib/agent/events';
import { toolLabel, type ActivityItem, type DelegationView } from '@/lib/agent/response-model';

/** The minimal goal shape the watch selection needs. */
export interface GoalWatchRow {
  id: string;
  status: string;
  usedTurns?: number | null;
  taskId?: string | null;
}

const OPEN_STATUSES = new Set(['active', 'paused', 'blocked']);

/**
 * Which goals to watch this poll.
 *
 * `open` are worked now. `closing` are goals that WERE open and have since left
 * the open set — the turn that ends a goal (`done`, `blocked`, `cancelled`)
 * records its verdict and flips the status in the same instant, so a watcher
 * that only looks at open goals never sees the verdict that actually finished
 * the goal. They are inspected once more, then dropped by the caller.
 */
export function splitGoalWatchTargets<T extends GoalWatchRow>(
  goals: readonly T[],
  watchedOpen: ReadonlySet<string>,
): { open: T[]; closing: T[] } {
  const open: T[] = [];
  const closing: T[] = [];
  for (const goal of goals) {
    if (OPEN_STATUSES.has(goal.status)) open.push(goal);
    else if (watchedOpen.has(goal.id)) closing.push(goal);
  }
  return { open, closing };
}

/** The task fields that identify its turn's run. */
export interface GoalTaskRunRow {
  assignedRunId?: string | null;
  executionCount?: number | null;
  executions?: Array<{ runId?: string | null }> | null;
}

/**
 * The run ids a goal turn may be using, most specific first.
 *
 * While the turn is running the task exposes neither `assignedRunId` nor its
 * execution rows — both are written when the run finishes — and `executionCount`
 * already counts the in-flight attempt. Task runs are named
 * `taskrun_<taskId>_<attempt>`, so both neighbours are offered and the caller
 * keeps the first that the runtime knows.
 */
export function goalTurnRunIds(
  taskId: string | null | undefined,
  task: GoalTaskRunRow | null | undefined,
): string[] {
  const ids: Array<string | null> = [];
  ids.push(task?.assignedRunId ?? null);
  for (const execution of task?.executions ?? []) ids.push(execution.runId ?? null);
  if (taskId) {
    const count = Math.max(0, Number(task?.executionCount ?? 0));
    if (count > 0) ids.push(`taskrun_${taskId}_${count}`);
    ids.push(`taskrun_${taskId}_${count + 1}`);
  }
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/** One persisted tool-execution row (`GET /api/harness/runs/{id}/events`). */
export interface GoalToolRow {
  toolCallId?: string | null;
  name?: string | null;
  /** `true` finished, `false` failed, absent/null still running. */
  ok?: boolean | null;
  durationMs?: number | null;
}

/** One persisted run event (`GET /api/harness/runs/{id}/events`). */
export interface GoalRunEvent {
  id?: string | null;
  type?: string | null;
  seq?: number | null;
  data?: Record<string, unknown> | null;
}

/** The trace of a goal turn's run: what it did AND why it stopped. */
export interface GoalRunTrace {
  toolExecutions?: GoalToolRow[] | null;
  events?: GoalRunEvent[] | null;
}

function eventData(event: GoalRunEvent): Record<string, unknown> {
  return event && typeof event.data === 'object' && event.data ? event.data : {};
}

/** A bounded, human failure line from `run.failed` (or the task's own error). */
export function goalRunFailure(
  events: readonly GoalRunEvent[] | null | undefined,
  taskError?: string | null,
): string | null {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const event = events![i];
    const type = String(event?.type ?? '');
    if (type !== 'run.failed' && type !== 'run.timed_out' && type !== 'run.cancelled') continue;
    const data = eventData(event);
    const raw = data.error;
    if (raw && typeof raw === 'object') {
      const record = raw as Record<string, unknown>;
      const message = String(record.message ?? record.detail ?? record.code ?? '').trim();
      if (message) return message;
    }
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const message = String(parsed.message ?? parsed.detail ?? parsed.code ?? '').trim();
        if (message) return message;
      } catch {
        return raw.trim();
      }
    }
    const direct = String(data.message ?? '').trim();
    if (direct) return direct;
  }
  const fallback = String(taskError ?? '').trim();
  return fallback || null;
}

/** The run's own terminal phase, when its events prove one. */
export function goalRunTerminalStatus(
  events: readonly GoalRunEvent[] | null | undefined,
): 'completed' | 'failed' | null {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const type = String(events![i]?.type ?? '');
    if (type === 'run.completed') return 'completed';
    if (type === 'run.failed' || type === 'run.timed_out' || type === 'run.cancelled') {
      return 'failed';
    }
  }
  return null;
}

/**
 * A goal turn's parallel fan-out, rebuilt from its persisted events.
 *
 * A goal turn runs as a background task, so its `delegate` call never reaches
 * the chat's SSE stream. The runtime still persists `delegation.started`,
 * `delegation.child.*` and `delegation.aggregated` on the turn's run, and the
 * watcher already polls that trace. Feeding those events through the SAME
 * normalizer + reducer the live chat uses means one card implementation, one
 * set of merge rules, and no duplicated progress math here.
 *
 * `delegation.progress` is live-only (never persisted), so a poll sees each
 * child's started row and its terminal state; the per-second activity ticks
 * belong to the run's stream, not this replay.
 */
export function goalDelegationsFromEvents(
  events: readonly GoalRunEvent[] | null | undefined,
): DelegationView[] {
  let delegations: DelegationView[] = [];
  for (const event of events ?? []) {
    const type = String(event?.type ?? '');
    if (!type.startsWith('delegation.')) continue;
    const normalized = normalizeHarnessEvent(type, eventData(event));
    if (
      !normalized ||
      (normalized.kind !== 'delegation_start' &&
        normalized.kind !== 'delegation_progress' &&
        normalized.kind !== 'delegation_child' &&
        normalized.kind !== 'delegation_done')
    ) {
      continue;
    }
    delegations = applyDelegationEvent(delegations, normalized);
  }
  return delegations;
}

/**
 * Map a whole run trace to activity rows, oldest first.
 *
 * Tool rows alone were the reason a turn that failed BEFORE any tool call showed
 * a blank card. The run still records the context it assembled and, crucially,
 * `run.failed` with the real reason — surface both so the chat never says
 * "nothing happened".
 */
export function goalActivitiesFromRunTrace(
  trace: GoalRunTrace | null | undefined,
): ActivityItem[] {
  const context: ActivityItem[] = [];
  const events = trace?.events ?? [];
  for (const event of events) {
    const type = String(event?.type ?? '');
    const data = eventData(event);
    if (type === 'memory.retrieved') {
      const selected = Number(data.selected ?? 0);
      if (selected <= 0) continue;
      const usedChars = Number(data.usedChars ?? 0);
      context.push({
        id: 'memory_retrieved',
        kind: 'recall',
        name: 'memory.retrieved',
        label: `Recalled ${selected} memor${selected === 1 ? 'y' : 'ies'} from long-term memory`,
        status: 'completed',
        ...(usedChars > 0 ? { summary: `${usedChars.toLocaleString()} chars recalled` } : {}),
      });
    } else if (type === 'memory.profile_built') {
      const entries = Number(data.entries ?? 0);
      if (entries <= 0) continue;
      context.push({
        id: 'memory_profile',
        kind: 'recall',
        name: 'memory.profile_built',
        label: `Built the memory profile (${entries} entries)`,
        status: 'completed',
      });
    } else if (type === 'response.plan') {
      const mode = String(data.mode ?? '').trim();
      if (!mode) continue;
      context.push({
        id: 'response_plan',
        kind: 'bounded',
        name: 'response.plan',
        label: `Chose the ${mode} presentation`,
        status: 'completed',
      });
    } else if (type === 'quant.plan') {
      const kind = String(data.kind ?? 'quant').trim();
      const tier = String(data.tier ?? '').trim();
      context.push({
        id: 'quant_plan',
        kind: 'bounded',
        name: 'quant.plan',
        label: tier ? `Planned ${kind} analysis (${tier})` : `Planned ${kind} analysis`,
        status: 'completed',
      });
    } else if (type === 'code.repo_map_built') {
      const files = Number(data.files ?? 0);
      if (files <= 0) continue;
      context.push({
        id: 'repo_map',
        kind: 'bounded',
        name: 'code.repo_map_built',
        label: `Indexed ${files.toLocaleString()} project files`,
        status: 'completed',
      });
    }
  }

  const tools = goalActivitiesFromToolRows(trace?.toolExecutions);
  const failure = goalRunFailure(events);
  const failureEvent = [...events].reverse().find((event) => {
    const type = String(event?.type ?? '');
    return type === 'run.failed' || type === 'run.timed_out' || type === 'run.cancelled';
  });
  const failureCode =
    failureEvent && typeof eventData(failureEvent).error === 'object'
      ? String((eventData(failureEvent).error as Record<string, unknown>).code ?? '')
      : '';
  const failed: ActivityItem[] =
    failure
      ? [{
          id: 'run_failed',
          kind: 'tool',
          name: 'run.failed',
          label: 'Run failed',
          status: 'failed',
          detail: failure,
          ...(failureCode ? { code: failureCode } : {}),
        }]
      : [];

  return [...context, ...tools, ...failed];
}

/**
 * Map tool rows to activity items, oldest first.
 *
 * A retried step repeats the tool name; the index keeps ids unique so two calls
 * read as two steps instead of one row hiding the other. A row with no name is
 * skipped — nothing honest can be labelled for it.
 */
export function goalActivitiesFromToolRows(
  rows: readonly GoalToolRow[] | null | undefined,
): ActivityItem[] {
  const out: ActivityItem[] = [];
  const seen = new Map<string, number>();
  (rows ?? []).forEach((row, index) => {
    const name = String(row?.name ?? '').trim();
    if (!name) return;
    const base = String(row?.toolCallId ?? `${name}-${index}`);
    const repeat = (seen.get(base) ?? 0) + 1;
    seen.set(base, repeat);
    const failed = row.ok === false;
    out.push({
      id: repeat === 1 ? base : `${base}#${repeat}`,
      kind: 'tool',
      name,
      label: toolLabel(name),
      status: row.ok === true ? 'completed' : failed ? 'failed' : 'running',
      ...(typeof row.durationMs === 'number' ? { durationMs: row.durationMs } : {}),
      ...(failed ? { code: 'TOOL_ERROR' } : {}),
    });
  });
  return out;
}
