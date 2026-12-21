import { fetchVenueDepth, fetchVenueTrades, resolveVenueTarget, type VenueTrade } from "@/lib/orderflow/venues";
import { persistVenueDepth, persistVenueTrades } from "@/lib/orderflow/stream-persist-runtime";

export const dynamic = "force-dynamic";

// GET /api/orderflow/stream?symbol=BTCUSDT&venue=binance|bybit|okx|mexc
// Server-Sent Events stream of public trades + depth snapshots from the chosen
// venue adapter for the Charts page and Chart Tools. One upstream poll per
// connection, bounded and aborted when the client disconnects. Unsupported
// symbols emit an explicit `unavailable` event and close — never fake prints.

const MAX_TRADES = 500;

function frame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
  const venueParam = (searchParams.get("venue") ?? "").trim().toLowerCase();
  const target = resolveVenueTarget(symbol, venueParam || null);
  if (!target) {
    return new Response(
      frame("unavailable", { symbol, venue: venueParam || null, reason: "no live orderflow stream for this symbol/venue — supported public venues: binance, bybit, okx, mexc" }),
      { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } }
    );
  }
  const encoder = new TextEncoder();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const depthTimer: ReturnType<typeof setTimeout> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(frame(event, data))); } catch { closed = true; }
      };
      const seen = new Set<string>();
      const seenOrder: string[] = [];
      let failures = 0;
      let lastDepth = 0;
      let lastKeepAlive = Date.now();

      const pushTrades = (rows: VenueTrade[], initial: boolean) => {
        const fresh = rows
          .filter((trade) => {
            if (!trade.tradeId) return initial;
            const key = `${trade.tradeId}`;
            if (seen.has(key)) return false;
            seen.add(key);
            seenOrder.push(key);
            if (seenOrder.length > 4000) {
              const old = seenOrder.shift();
              if (old) seen.delete(old);
            }
            return true;
          })
          .sort((a, b) => a.ts - b.ts);
        // Persist every fresh venue print into JDdS (TradeTick) so footprint,
        // profile, TPO and retention work for every supported venue, not just
        // the Binance WebSocket collector.
        try {
          persistVenueTrades(fresh, symbol);
        } catch { /* persistence must never break the live stream */ }
        if (fresh.length || initial) send(initial ? "snapshot" : "trades", { symbol, ticker: target.ticker, venue: target.venue, ts: Date.now(), trades: fresh });
      };

      const fetchTrades = async (limit: number) => fetchVenueTrades(target.venue, target.ticker, limit);
      const fetchDepth = async () => fetchVenueDepth(target.venue, target.ticker, 100);

      const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        if (depthTimer) clearTimeout(depthTimer);
        try { controller.close(); } catch { /* already closed */ }
      };

      request.signal.addEventListener("abort", close);

      const tick = async () => {
        if (closed) return;
        try {
          const raw = await fetchTrades(50);
          pushTrades(raw, false);
          failures = 0;
          if (Date.now() - lastDepth >= 2_000) {
            lastDepth = Date.now();
            const depth = await fetchDepth();
            try {
              persistVenueDepth(depth, symbol);
            } catch { /* persistence must never break the live stream */ }
            send("depth", depth);
          }
          if (Date.now() - lastKeepAlive >= 15_000) {
            lastKeepAlive = Date.now();
            if (!closed) { try { controller.enqueue(encoder.encode(": keep-alive\n\n")); } catch { closed = true; } }
          }
        } catch (err) {
          failures += 1;
          if (failures >= 4) {
            send("error", { symbol, reason: err instanceof Error ? err.message : "stream failed" });
            close();
            return;
          }
        }
        if (!closed) timer = setTimeout(() => { void tick(); }, 1_000);
      };

      void (async () => {
        try {
          const [raw, depth] = await Promise.all([fetchTrades(MAX_TRADES), fetchDepth()]);
          pushTrades(raw, true);
          lastDepth = Date.now();
          try {
            persistVenueDepth(depth, symbol);
          } catch { /* persistence must never break the live stream */ }
          send("depth", depth);
          failures = 0;
        } catch (err) {
          // Still try incremental polling; send one honest status so the page
          // can show why the initial snapshot is empty.
          send("status", { symbol, reason: err instanceof Error ? err.message : "initial snapshot failed" });
        }
        if (!closed) timer = setTimeout(() => { void tick(); }, 1_000);
      })();
    },
    cancel() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (depthTimer) clearTimeout(depthTimer);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
