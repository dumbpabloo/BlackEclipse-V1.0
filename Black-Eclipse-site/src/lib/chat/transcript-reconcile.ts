// Server-side self-heal for conversations whose last turn never got its answer.
//
// The browser writes a transcript in two steps: an EMPTY `status: "queued"`
// assistant placeholder at send time, then the real answer when the run
// resolves in that same tab. If the tab reloads, the app restarts, or the run is
// recovered elsewhere, the placeholder stays empty forever — the answer exists
// in the run store (`HarnessRun.output`) but never reaches the conversation.
//
// This module closes that gap WITHOUT touching the streaming path: when the
// transcript list is read, any stuck last turn is matched to its completed run
// and filled from the stored output. It is read-only against the runtime,
// conservative (completed runs only), throttled, and a no-op when nothing is
// stuck.

import { getRunFromRuntime, listRunsFromRuntime } from "@/lib/harness";
import type { RunRecord } from "@/lib/harness/types";
import type { Message } from "@/types/chat";
import { writeTranscript, type StoredTranscript } from "./session-store";

/** Non-terminal lifecycle states a placeholder can be stuck in. */
const PENDING_STATUSES = new Set([
  "queued",
  "planning",
  "tool_running",
  "streaming",
  "awaiting_approval",
]);

/** One repair pass per five minutes at most; boot reads are frequent. */
const RECONCILE_INTERVAL_MS = 5 * 60_000;
/** A run must start within this window AFTER the prompt to belong to it. */
const RUN_AFTER_PROMPT_SLACK_MS = 60_000;

let lastAttemptMs = 0;

/** Reset the throttle (tests only). */
export function resetReconcileThrottle(): void {
  lastAttemptMs = 0;
}

function textOf(message: Message | undefined): string {
  return typeof message?.content === "string" ? message.content : "";
}

/**
 * The index of the turn that needs an answer, or null.
 *
 * `messages.length` means "append a missing assistant turn" (the user prompt is
 * the last message). A non-empty or honestly-failed turn is never touched.
 */
export function indexOfStuckTurn(messages: Message[]): number | null {
  if (messages.length === 0) return null;
  const last = messages[messages.length - 1];
  if (last.role === "assistant") {
    if (textOf(last).trim()) return null;
    const status = last.status as string | undefined;
    return status === undefined || PENDING_STATUSES.has(status) ? messages.length - 1 : null;
  }
  if (last.role === "user") return messages.length;
  return null;
}

/** Epoch ms of the last user turn, from its client-side id (`Date.now()`). */
export function lastUserEpochMs(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== "user") continue;
    const parsed = Number(message.id);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** True when a completed run plausibly answers the turn that follows it. */
export function runAnswersTurn(run: RunRecord, promptEpochMs: number): boolean {
  if (run.status !== "completed") return false;
  if (!String(run.output ?? "").trim()) return false;
  const createdAt = Date.parse(run.createdAt);
  if (!Number.isFinite(createdAt)) return true;
  return createdAt + RUN_AFTER_PROMPT_SLACK_MS >= promptEpochMs;
}

const FAILED_RUN_STATUSES = new Set(["failed", "cancelled", "interrupted"]);

/**
 * True when any TERMINAL run can settle a stuck turn. A completed run fills the
 * answer; failed/cancelled/interrupted runs become an honest error/stopped turn.
 * Non-terminal runs are still executing and must not be applied.
 */
export function runSettlesTurn(run: RunRecord, promptEpochMs: number): boolean {
  if (run.status === "completed") return runAnswersTurn(run, promptEpochMs);
  if (!FAILED_RUN_STATUSES.has(String(run.status))) return false;
  const createdAt = Date.parse(run.createdAt);
  if (!Number.isFinite(createdAt)) return true;
  return createdAt + RUN_AFTER_PROMPT_SLACK_MS >= promptEpochMs;
}

function runErrorParts(run: RunRecord): { code: string; message: string } {
  const err = run.error as { code?: unknown; message?: unknown } | string | null | undefined;
  const status = String(run.status);
  const code =
    err && typeof err === "object" && typeof err.code === "string" && err.code.trim()
      ? err.code.trim()
      : status === "cancelled"
        ? "RUN_CANCELLED"
        : status === "interrupted"
          ? "RUN_INTERRUPTED"
          : "RUN_FAILED";
  const message =
    typeof err === "string" && err.trim()
      ? err.trim()
      : err && typeof err === "object" && typeof err.message === "string" && err.message.trim()
        ? err.message.trim()
        : status === "interrupted"
          ? "The runtime restarted while this run was in flight."
          : `The run was ${status} before an answer was produced.`;
  return { code, message };
}

/** Apply a terminal failed/cancelled/interrupted run to a stuck turn. */
export function withTerminalRunApplied(
  messages: Message[],
  turnIndex: number,
  run: RunRecord,
): Message[] {
  if (run.status === "completed") return withRunApplied(messages, turnIndex, run);
  const existing = turnIndex >= 0 && turnIndex < messages.length ? messages[turnIndex] : undefined;
  const patch: Partial<Message> = {
    content: "",
    runId: run.id,
    ...(run.status === "cancelled"
      ? { status: "cancelled" as const, error: undefined }
      : { status: "error" as const, error: runErrorParts(run) }),
  };
  if (!existing) {
    const base: Message = {
      id: String(Date.parse(run.createdAt) + 1 || Date.now()),
      role: "assistant",
      content: "",
      status: patch.status,
      runId: run.id,
      ...(patch.error ? { error: patch.error } : {}),
    };
    return [...messages, base];
  }
  const filled: Message = { ...existing, ...patch };
  if (run.status === "cancelled") delete filled.error;
  const next = [...messages];
  next[turnIndex] = filled;
  return next;
}

/** Apply a completed run's answer to the stuck turn (replace or append). */
export function withRunApplied(messages: Message[], turnIndex: number, run: RunRecord): Message[] {
  const answer = String(run.output ?? "").trim();
  const started = Date.parse(run.startedAt ?? "");
  const finished = Date.parse(run.finishedAt ?? "");
  const durationMs =
    Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : undefined;
  const base: Message = {
    id: String(Date.parse(run.createdAt) + 1 || Date.now()),
    role: "assistant",
    content: answer,
    status: "completed",
    runId: run.id,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
  if (turnIndex < 0 || turnIndex >= messages.length) return [...messages, base];
  const existing = messages[turnIndex];
  const filled: Message = {
    ...existing,
    content: answer,
    status: "completed",
    runId: run.id,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
  delete filled.error;
  const next = [...messages];
  next[turnIndex] = filled;
  return next;
}

/**
 * Rebuild a conversation that lost its message bodies from the runs recorded
 * for its session. The run store keeps each turn's input query and output /
 * error, so an empty transcript is recoverable — not a dead row.
 *
 * Runs arrive oldest-first for a session query. Terminal failed/cancelled runs
 * become an error turn so the user still sees the prompt and what went wrong.
 */
export function messagesFromRuns(runs: RunRecord[]): Message[] {
  const ordered = [...runs]
    .filter((run) => {
      const q = (run.input as { query?: unknown } | undefined)?.query;
      return typeof q === "string" && q.trim().length > 0;
    })
    .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  const seen = new Set<string>();
  const idFor = (base: number, suffix: string) => {
    let id = `${base}${suffix}`;
    let n = 0;
    while (seen.has(id)) id = `${base}${suffix}-${++n}`;
    seen.add(id);
    return id;
  };
  const messages: Message[] = [];
  for (const run of ordered) {
    const query = String((run.input as { query?: unknown }).query).trim();
    const at = Date.parse(run.createdAt) || 0;
    const started = Date.parse(run.startedAt ?? "");
    const finished = Date.parse(run.finishedAt ?? "");
    const durationMs = Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : undefined;
    messages.push({ id: idFor(at, "-u"), role: "user", content: query });
    const output = String(run.output ?? "").trim();
    if (run.status === "completed" && output) {
      messages.push({
        id: idFor(at, "-a"),
        role: "assistant",
        content: output,
        status: "completed",
        runId: run.id,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      continue;
    }
    const runStatus = String(run.status);
    if (runStatus === "failed" || runStatus === "cancelled" || runStatus === "interrupted") {
      const err = run.error as { message?: unknown } | null;
      const reason =
        typeof err === "object" && err && typeof err.message === "string" && err.message.trim()
          ? err.message.trim()
          : `The run was ${runStatus} before an answer was produced.`;
      messages.push({
        id: idFor(at, "-a"),
        role: "assistant",
        content: "",
        status: "error",
        runId: run.id,
        error: { code: runStatus === "failed" ? "RUN_FAILED" : "RUN_INTERRUPTED", message: reason },
      });
    }
  }
  return messages.slice(-MAX_REBUILT_MESSAGES);
}

const MAX_REBUILT_MESSAGES = 400;

/**
 * Fill every stuck or empty conversation from the run store. Returns the
 * (possibly updated) list. Never throws: a dead runtime or an unwritable file
 * leaves the conversation exactly as it was.
 */
export async function reconcileStuckTranscripts(
  transcripts: StoredTranscript[],
): Promise<StoredTranscript[]> {
  const stuck = transcripts.filter(
    (entry) => entry.messages.length === 0 || indexOfStuckTurn(entry.messages) !== null,
  );
  if (stuck.length === 0) return transcripts;
  const now = Date.now();
  if (now - lastAttemptMs < RECONCILE_INTERVAL_MS) return transcripts;
  lastAttemptMs = now;

  let runs: RunRecord[];
  try {
    runs = await listRunsFromRuntime(50);
  } catch {
    return transcripts; // runtime down / too slow: try again on a later read
  }

  const byId = new Map<string, RunRecord>();
  const bySession = new Map<string, RunRecord>();
  for (const run of runs) {
    byId.set(run.id, run);
    const sessionId = run.sessionId ?? "";
    // Newest-first: only a terminal run that can settle the turn may claim a
    // session. A still-running run is followed live by the client instead.
    if (sessionId && !bySession.has(sessionId) && runSettlesTurn(run, 0)) {
      bySession.set(sessionId, run);
    }
  }

  const updated: StoredTranscript[] = [];
  for (const entry of transcripts) {
    if (entry.messages.length === 0) {
      // The transcript lost its bodies (or was never written) while the run
      // store kept the turns. Rebuild from this session's own runs only.
      let sessionRuns: RunRecord[] = [];
      try {
        sessionRuns = await listRunsFromRuntime(200, entry.id);
      } catch {
        sessionRuns = [];
      }
      const rebuilt = messagesFromRuns(sessionRuns);
      if (rebuilt.length === 0) {
        updated.push(entry);
        continue;
      }
      try {
        await writeTranscript(entry.id, { ...entry, messages: rebuilt });
      } catch {
        updated.push(entry);
        continue;
      }
      updated.push({ ...entry, messages: rebuilt });
      continue;
    }
    const turnIndex = indexOfStuckTurn(entry.messages);
    if (turnIndex === null) {
      updated.push(entry);
      continue;
    }
    const stuckTurn = entry.messages[turnIndex];
    let run = stuckTurn?.runId ? byId.get(stuckTurn.runId) : undefined;
    if (!run && stuckTurn?.runId) {
      try {
        run = (await getRunFromRuntime(stuckTurn.runId)) ?? undefined;
      } catch {
        run = undefined;
      }
    }
    if (!run) run = bySession.get(entry.id);
    if (!run) {
      // Old conversations fall outside the newest-50 runtime window. Ask for
      // this session's own runs (chronological) and take the newest completed
      // answer that belongs to the pending turn.
      try {
        const sessionRuns = await listRunsFromRuntime(200, entry.id);
        const promptAt = lastUserEpochMs(entry.messages);
        run = [...sessionRuns]
          .reverse()
          .find((candidate) => runSettlesTurn(candidate, promptAt));
      } catch {
        run = undefined;
      }
    }
    if (!run || !runSettlesTurn(run, lastUserEpochMs(entry.messages))) {
      updated.push(entry);
      continue;
    }
    const messages = withTerminalRunApplied(entry.messages, turnIndex, run);
    try {
      await writeTranscript(entry.id, { ...entry, messages });
    } catch {
      updated.push(entry);
      continue;
    }
    updated.push({ ...entry, messages });
  }
  return updated;
}
