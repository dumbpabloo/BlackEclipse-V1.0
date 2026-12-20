// Terminal-status tracking for the chat stream relay.
//
// The relay finishes as soon as the runtime emits `run.failed` / `run.completed`
// / `run.cancelled`, then fetches the run record for `client.final`. That fetch
// can race the runtime's run-status write: the record still says `running` while
// the stream already delivered a terminal frame. Sending that stale `running`
// status makes the client think the turn never settled. This scanner reads the
// terminal frame from the relayed bytes so the relay can wait/fall back instead
// of trusting a non-terminal record after a terminal event.

export type TerminalRunStatus = "completed" | "failed" | "cancelled";

export const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

export interface TerminalFrame {
  status: TerminalRunStatus;
  error?: unknown;
}

const EVENT_TO_STATUS: Record<string, TerminalRunStatus> = {
  "run.completed": "completed",
  "run.failed": "failed",
  "run.cancelled": "cancelled",
};

function errorFromFrame(data: unknown): unknown {
  if (!data || typeof data !== "object") return undefined;
  const raw = data as Record<string, unknown>;
  // Python emitter frames wrap the payload under `.data`; some paths flatten.
  const inner = raw.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : raw;
  if (inner.error !== undefined) return inner.error;
  return undefined;
}

/**
 * `client.final` payload when the post-stream run-record fetch FAILED (timeout /
 * runtime busy) but the relayed stream already carried a terminal frame.
 *
 * `output` is deliberately omitted: the client path in `registry.ts` replaces
 * its assembled answer only when `payload.output` is a string, so omitting it
 * keeps the streamed `model.delta` text while still settling the turn with the
 * real terminal status. (Before this fallback the relay sent only
 * `client.error`, so a timed-out summary fetch looked like an unsettled stream.)
 */
export function finalFromTerminalFrame(
  runId: string,
  frame: TerminalFrame,
): { runId: string; status: TerminalRunStatus; error?: unknown } {
  return {
    runId,
    status: frame.status,
    ...(frame.error !== undefined ? { error: frame.error } : {}),
  };
}

export interface SseTerminalScanner {
  /** Feed a decoded chunk; returns the terminal frame if this chunk completed one. */
  push(chunk: string): TerminalFrame | null;
  /** Flush any trailing frame (e.g. a stream that ends without a final blank line). */
  flush(): TerminalFrame | null;
  /** Last terminal frame seen so far. */
  readonly last: TerminalFrame | null;
}

export function createSseTerminalScanner(): SseTerminalScanner {
  let carry = "";
  let last: TerminalFrame | null = null;

  const parseBlock = (block: string): TerminalFrame | null => {
    let event = "";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    const status = EVENT_TO_STATUS[event];
    if (!status) return null;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(dataLines.join("\n"));
    } catch {
      parsed = null;
    }
    return { status, ...(errorFromFrame(parsed) !== undefined ? { error: errorFromFrame(parsed) } : {}) };
  };

  const scan = (text: string, final: boolean): TerminalFrame | null => {
    let found: TerminalFrame | null = null;
    const blocks = text.split(/\r?\n\r?\n/);
    if (!final) carry = blocks.pop() ?? "";
    else carry = "";
    for (const block of blocks) {
      const frame = parseBlock(block);
      if (frame) {
        last = frame;
        found = frame;
      }
    }
    return found;
  };

  return {
    push(chunk: string) {
      return scan(carry + chunk, false);
    },
    flush() {
      if (!carry.trim()) return null;
      return scan(carry, true);
    },
    get last() {
      return last;
    },
  };
}
