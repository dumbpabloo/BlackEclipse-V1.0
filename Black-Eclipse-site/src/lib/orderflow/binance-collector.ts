// ── Orderflow collector: Binance public streams → JDdS ───────────────────────
// Opt-in (BE_ORDERFLOW_COLLECTOR=1). One combined WebSocket per symbol set;
// normalized prints/books are buffered and flushed in small batches so SQLite
// is never hammered per message. A reconnect never duplicates a trade: the
// ingest path dedupes by venue id.
//
// This is the P0 data source the footprint/profile/DOM panes need. It is never
// started implicitly: a user opts in with an env var and a symbol list.

import {
  dedupeTrades,
  type DepthSnapshotInput,
  type TradeTickInput,
} from '@/lib/orderflow/normalize';
import {
  binanceCombinedStreamUrl,
  handleBinanceMessage,
  MAX_STREAM_BUFFER,
  MAX_STREAM_DEPTH,
} from '@/lib/orderflow/binance-stream';
import { writeOrderflowBatch } from '@/lib/orderflow/store';

export const DEFAULT_ORDERFLOW_SYMBOLS = ['BTCUSDT', 'ETHUSDT'];
const FLUSH_MS = 750;
const MAX_BUFFER = MAX_STREAM_BUFFER;

interface CollectorState {
  socket: WebSocket | null;
  timer: ReturnType<typeof setInterval> | null;
  stopped: boolean;
  retry: number;
  trades: TradeTickInput[];
  depth: DepthSnapshotInput[];
  flushing: boolean;
}

const globalForCollector = globalThis as unknown as {
  __beOrderflowCollector?: CollectorState;
};

export interface CollectorOptions {
  symbols?: string[];
  /** Inject for tests; defaults to the global WebSocket. */
  socketFactory?: (url: string) => WebSocket;
  flushMs?: number;
  onError?: (message: string) => void;
}

/** Start (idempotently) the Binance collector for the given symbols. */
export function startBinanceCollector(options: CollectorOptions = {}): void {
  if (globalForCollector.__beOrderflowCollector) return;
  const symbols = options.symbols?.length ? options.symbols : DEFAULT_ORDERFLOW_SYMBOLS;
  const state: CollectorState = {
    socket: null,
    timer: null,
    stopped: false,
    retry: 0,
    trades: [],
    depth: [],
    flushing: false,
  };
  globalForCollector.__beOrderflowCollector = state;

  const flush = async () => {
    if (state.flushing || (state.trades.length === 0 && state.depth.length === 0)) return;
    state.flushing = true;
    const trades = dedupeTrades(state.trades.splice(0, state.trades.length));
    const depth = state.depth.splice(0, state.depth.length);
    try {
      await writeOrderflowBatch({ trades, depth });
    } catch (err) {
      options.onError?.(`orderflow flush failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      state.flushing = false;
    }
  };

  const connect = () => {
    if (state.stopped) return;
    const factory = options.socketFactory ?? ((url: string) => new WebSocket(url));
    let socket: WebSocket;
    try {
      socket = factory(binanceCombinedStreamUrl(symbols));
    } catch (err) {
      options.onError?.(`orderflow connect failed: ${err instanceof Error ? err.message : String(err)}`);
      scheduleReconnect();
      return;
    }
    state.socket = socket;
    socket.onopen = () => {
      state.retry = 0;
    };
    socket.onmessage = (event: MessageEvent) => {
      handleBinanceMessage(String(event.data), state.trades, state.depth);
      if (state.trades.length + state.depth.length > MAX_BUFFER) void flush();
    };
    socket.onerror = () => {
      options.onError?.('orderflow socket error');
    };
    socket.onclose = () => {
      if (state.stopped) return;
      scheduleReconnect();
    };
  };

  const scheduleReconnect = () => {
    if (state.stopped) return;
    state.retry = Math.min(30, state.retry + 1);
    const delay = Math.min(30_000, 1000 * 2 ** state.retry);
    setTimeout(connect, delay + Math.floor(Math.random() * 500));
  };

  state.timer = setInterval(() => void flush(), options.flushMs ?? FLUSH_MS);
  connect();
}

export function stopBinanceCollector(): void {
  const state = globalForCollector.__beOrderflowCollector;
  if (!state) return;
  state.stopped = true;
  if (state.timer) clearInterval(state.timer);
  try {
    state.socket?.close();
  } catch {
    /* already closed */
  }
  globalForCollector.__beOrderflowCollector = undefined;
}

