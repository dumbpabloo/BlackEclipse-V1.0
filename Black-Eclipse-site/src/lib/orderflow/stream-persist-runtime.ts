// Runtime wiring for live venue stream persistence: one shared buffer + timer
// across all SSE connections, writing through the JDdS orderflow batch writer.
// Failures are swallowed (logged once per burst) so a database issue can never
// break the live SSE stream.

import { writeOrderflowBatch } from '@/lib/orderflow/store';
import {
  bufferVenueDepth,
  bufferVenueTrades,
  createStreamPersistBuffer,
  drainStreamPersistBuffer,
  streamPersistenceEnabled,
  type StreamPersistBuffer,
} from '@/lib/orderflow/stream-persist';
import type { VenueDepth, VenueTrade } from '@/lib/orderflow/venues';

interface PersistRuntime {
  buffer: StreamPersistBuffer;
  timer: ReturnType<typeof setInterval> | null;
  flushing: boolean;
  lastError: string | null;
}

const globalForPersist = globalThis as unknown as { __beStreamPersist?: PersistRuntime };
const FLUSH_MS = 1_000;

function runtime(): PersistRuntime {
  if (!globalForPersist.__beStreamPersist) {
    globalForPersist.__beStreamPersist = {
      buffer: createStreamPersistBuffer(),
      timer: null,
      flushing: false,
      lastError: null,
    };
  }
  return globalForPersist.__beStreamPersist;
}

async function flush(): Promise<void> {
  const rt = runtime();
  if (rt.flushing) return;
  if (rt.buffer.trades.length === 0 && rt.buffer.depth.length === 0) return;
  rt.flushing = true;
  const batch = drainStreamPersistBuffer(rt.buffer);
  try {
    if (batch.trades.length > 0 || batch.depth.length > 0) {
      await writeOrderflowBatch(batch);
    }
    rt.lastError = null;
  } catch (err) {
    rt.lastError = err instanceof Error ? err.message : String(err);
  } finally {
    rt.flushing = false;
  }
}

function ensureTimer(): void {
  const rt = runtime();
  if (rt.timer) return;
  rt.timer = setInterval(() => void flush(), FLUSH_MS);
  // Never keep a Node process alive solely for this timer.
  (rt.timer as { unref?: () => void }).unref?.();
}

/** Queue live trades for persistence. Returns the number newly accepted. */
export function persistVenueTrades(trades: readonly VenueTrade[], symbol: string): number {
  if (!streamPersistenceEnabled() || trades.length === 0) return 0;
  const rt = runtime();
  ensureTimer();
  return bufferVenueTrades(rt.buffer, trades, symbol);
}

/** Queue a live depth snapshot for persistence. */
export function persistVenueDepth(depth: VenueDepth | null | undefined, symbol: string): boolean {
  if (!streamPersistenceEnabled() || !depth) return false;
  const rt = runtime();
  ensureTimer();
  return bufferVenueDepth(rt.buffer, depth, symbol);
}

/** Test/diagnostic flush hook. */
export async function flushVenuePersistence(): Promise<void> {
  await flush();
}

export function streamPersistStatus(): { enabled: boolean; error: string | null } {
  return { enabled: streamPersistenceEnabled(), error: runtime().lastError };
}
