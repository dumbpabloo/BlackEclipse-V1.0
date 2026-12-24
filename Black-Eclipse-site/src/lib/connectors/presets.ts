// ── Installable connector presets ───────────────────────────────────────────
// A preset is a REVIEWED connector contract that ships with the app — the
// in-code equivalent of a draft. Installing one is a single operator action;
// it is never an agent-side mutation.
//
// Every field below is verified against the provider's published contract
// (fixture: `fixtures/lse-api-contract.json`). Do not add a path, parameter or
// auth header here that has not been read from the provider's own docs.

import type { AuthScheme, Capability } from "./types";
import type { ConnectorInput } from "./store";
import type { CustomParam } from "./custom-rest";

export interface ConnectorPreset {
  /** Stable draft id (also the id an adapter draft uses on disk). */
  id: string;
  name: string;
  description: string;
  baseUrl: string;
  path: string;
  capabilities: Capability[];
  params: CustomParam[];
  auth: { scheme: AuthScheme; header?: string };
  docsUrl: string;
  /** Operational facts the operator must see before relying on it. */
  notes: string[];
  /** Parameter values used for a one-click "test connection". */
  testParams: Record<string, string>;
}

export const LSE_PRESET_ID = "lse-data";

/**
 * London Strategic Edge (LSE Data 3.0).
 *
 * Verified contract (2026-12-09):
 *   - host  https://download.londonstrategicedge.com, every call GET /v3/<call>
 *   - key   `X-API-Key` header (query `?key=` is accepted but must not be used)
 *   - JSON candle rows come from `/v3/preview` (`{columns, rows}`); `/v3/candles`
 *     is an alias of `/v3/export` and returns a CSV/Parquet FILE, not JSON.
 *
 * This is a PREVIEW feed, not a history feed: the free plan allows 60 calls a
 * minute, one download at a time and 10 years of history. Bulk candle history
 * belongs to the export/Parquet path.
 */
export const LSE_PRESET: ConnectorPreset = {
  id: LSE_PRESET_ID,
  name: "London Strategic Edge Data",
  description:
    "LSE Data 3.0 OHLCV candles (14 resolutions) and catalogue lookups over HTTPS.",
  baseUrl: "https://download.londonstrategicedge.com",
  path: "/v3/preview",
  capabilities: ["OHLCV", "CUSTOM_DATASET"],
  params: [
    { name: "market", value: "{{market}}", required: false },
    { name: "symbol", value: "{{symbol}}", required: true },
    { name: "timeframe", value: "{{timeframe}}", required: false },
    { name: "data", value: "candles" },
    // Optional date window. The live server returns an empty `rows` array for
    // an intraday time frame when neither `from` nor `to` is supplied, so the
    // candle route fills a recent window for intraday requests.
    { name: "from", value: "{{from}}", required: false },
    { name: "to", value: "{{to}}", required: false },
  ],
  auth: { scheme: "api_key", header: "X-API-Key" },
  docsUrl: "https://github.com/londonstrategicedge/lse-data/blob/main/docs/api.md",
  notes: [
    "60 calls/minute on the free plan, one download at a time.",
    "History comes from `/v3/export` (CSV candles); cron/backtests use that. `/v3/preview` is only the one-click test connection and shows the newest 10 rows — not a chart/backtest history feed.",
    "Intraday previews ask for a recent date window automatically.",
    "Bulk history uses the export endpoint (CSV/Parquet); live data is the WebSocket feed (wss://data-ws.londonstrategicedge.com).",
    "Free key is personal-use only; company/fund use requires an LSE licence.",
  ],
  // A daily bar is served by `/v3/preview` without a date window, so the
  // one-click connection probe is deterministic (intraday needs dates).
  testParams: { market: "us_stocks", symbol: "AAPL", timeframe: "1d" },
};

export const CONNECTOR_PRESETS: ConnectorPreset[] = [LSE_PRESET];

export function getPreset(id: string): ConnectorPreset | undefined {
  return CONNECTOR_PRESETS.find((p) => p.id === id);
}

/** Preset → connector input. A secret is passed through, never persisted here. */
export function presetToInput(
  preset: ConnectorPreset,
  secret?: string,
  enabled = true
): ConnectorInput {
  return {
    name: preset.name,
    description: preset.description,
    baseUrl: preset.baseUrl,
    path: preset.path,
    capabilities: [...preset.capabilities],
    params: preset.params.map((p) => ({ ...p })),
    headers: {},
    auth: { scheme: preset.auth.scheme, header: preset.auth.header },
    secret,
    enabled,
  };
}

/** The browser-safe view: no secret, and no field that could carry one. */
export function toPublicPreset(preset: ConnectorPreset) {
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    baseUrl: preset.baseUrl,
    path: preset.path,
    capabilities: [...preset.capabilities],
    auth: { scheme: preset.auth.scheme, header: preset.auth.header ?? null },
    docsUrl: preset.docsUrl,
    notes: [...preset.notes],
    requiresSecret: preset.auth.scheme !== "none",
  };
}
