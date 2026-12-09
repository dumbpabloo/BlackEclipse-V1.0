import { NextResponse } from "next/server";
import { registerBuiltinConnectors } from "@/lib/connectors";
import { getConnector } from "@/lib/connectors/registry";
import { resolvePrimary } from "@/lib/connectors/resolver";
import { loadConnectorsIntoRegistry } from "@/lib/connectors/store";
import { normaliseOhlcv, OhlcvShapeError } from "@/lib/connectors/ohlcv";

export const dynamic = "force-dynamic";

const DEFAULT_MARKET = "us_stocks";
const DEFAULT_TIMEFRAME = "5m";

/**
 * GET /api/data-sources/candles?symbol=AAPL[&market=us_stocks&timeframe=5m&id=<connectorId>]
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
      params: { symbol, market, timeframe },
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
