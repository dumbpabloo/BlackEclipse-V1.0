import { NextResponse } from "next/server";
import { registerBuiltinConnectors } from "@/lib/connectors";
import { getConnector } from "@/lib/connectors/registry";
import { resolvePrimary } from "@/lib/connectors/resolver";
import { loadConnectorsIntoRegistry } from "@/lib/connectors/store";
import { normaliseOhlcv, OhlcvShapeError } from "@/lib/connectors/ohlcv";

export const dynamic = "force-dynamic";

const DEFAULT_MARKET = "us_stocks";
const DEFAULT_TIMEFRAME = "5m";

/** Timeframes whose `/v3/preview` needs a date window on the live LSE server. */
const INTRADAY_TIMEFRAMES = new Set(["tick", "1s", "5s", "15s", "30s", "1m", "3m", "5m", "15m", "30m", "1h", "4h"]);

/**
 * A recent UTC date window for an intraday request.
 *
 * LSE's `/v3/preview` returns `rows: []` for an intraday time frame when neither
 * `from` nor `to` is supplied (the "newest ten buckets" window is only reliable
 * for daily bars). A short explicit window makes the request deterministic.
 * Connectors that do not declare `{{from}}`/`{{to}}` simply ignore these values.
 */
function intradayWindow(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  return { from: day(from), to: day(to) };
}

/**
 * GET /api/data-sources/candles?symbol=AAPL[&market=us_stocks&timeframe=5m&from=YYYY-MM-DD&to=YYYY-MM-DD&id=<connectorId>]
 *
 * Reads OHLCV through an installed connector and returns the ONE canonical bar
 * shape: `{ timestamp, open, high, low, close, volume }`. A provider payload
 * that is not candle-shaped is refused (422), never passed through as bars.
 *
 * The key is decrypted server-side inside the connector and never appears in
 * this response.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const symbol = (url.searchParams.get("symbol") ?? "").trim();
  const market = (url.searchParams.get("market") ?? "").trim() || DEFAULT_MARKET;
  const timeframe = (url.searchParams.get("timeframe") ?? "").trim() || DEFAULT_TIMEFRAME;
  const connectorId = (url.searchParams.get("id") ?? "").trim() || undefined;
  const requestedFrom = (url.searchParams.get("from") ?? "").trim();
  const requestedTo = (url.searchParams.get("to") ?? "").trim();

  // Only intraday requests get a default window; daily and longer bars are
  // served by the provider's newest-rows preview without one.
  const window = requestedFrom || requestedTo
    ? { from: requestedFrom, to: requestedTo }
    : INTRADAY_TIMEFRAMES.has(timeframe)
      ? intradayWindow()
      : { from: "", to: "" };

  if (!symbol) {
    return NextResponse.json({ error: "symbol is required" }, { status: 400 });
  }

  try {
    registerBuiltinConnectors();
    await loadConnectorsIntoRegistry();

    const connector = connectorId ? getConnector(connectorId) : resolvePrimary({ capability: "OHLCV" });
    if (!connector) {
      return NextResponse.json(
        {
          ok: false,
          error: connectorId
            ? `Unknown connector: ${connectorId}`
            : "No OHLCV connector is installed",
          install: "/api/data-sources/presets",
        },
        { status: connectorId ? 404 : 409 }
      );
    }

    const result = await connector.fetch({
      capability: "OHLCV",
      params: {
        symbol,
        market,
        timeframe,
        ...(window.from ? { from: window.from } : {}),
        ...(window.to ? { to: window.to } : {}),
      },
    });

    if (!result.ok || result.data === undefined) {
      return NextResponse.json(
        {
          ok: false,
          source: result.source,
          provenance: result.provenance,
          httpStatus: result.httpStatus ?? null,
          error: result.error ?? { code: "network", message: "No data returned" },
        },
        { status: 502 }
      );
    }

    try {
      const { bars, extraColumns } = normaliseOhlcv(result.data);
      return NextResponse.json(
        {
          ok: true,
          source: result.source,
          provenance: result.provenance,
          httpStatus: result.httpStatus ?? null,
          retrievedAt: result.retrievedAt,
          market,
          symbol,
          timeframe,
          bars,
          extraColumns,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    } catch (err) {
      if (err instanceof OhlcvShapeError) {
        return NextResponse.json(
          { ok: false, source: result.source, error: { code: err.code, message: err.message } },
          { status: 422 }
        );
      }
      throw err;
    }
  } catch (err) {
    console.error("[api/data-sources/candles] failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json(
      { ok: false, error: { code: "network", message: "Candle request failed" } },
      { status: 500 }
    );
  }
}
