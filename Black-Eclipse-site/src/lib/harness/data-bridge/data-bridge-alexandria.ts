// ─── Firecrawl Alexandria capability (PAID, credit-based) ────────────────────
// Unified structured financial data gateway over Firecrawl API v2:
//   - `alexandria_discover`: POST /v2/search with sources: ["alexandria"] (0 credits)
//   - `alexandria_execute`:  POST /v2/scrape with { alexandria: { provider, capability, options } }
//
// Strictly separated from self-hosted Firecrawl (`data-bridge-firecrawl.ts`).
// API key stays ONLY in Node (`process.env.FIRECRAWL_API_KEY` hydrated from the
// encrypted vault) — never crosses into Python. Never combines `alexandria` with
// `url` or `formats` (Firecrawl API v2 returns 400 when combined).

import { unavailableClass } from "./data-bridge-result";
import type { DataBridgeResult } from "./data-bridge-types";

export const FIRECRAWL_CLOUD_BASE_URL = "https://api.firecrawl.dev";
export const DEFAULT_MAX_CREDITS_PER_RUN = 25;
const REQUEST_TIMEOUT_MS = 30_000;
const PROVIDER_CAP_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const CAPABILITY_RE = /^[a-z0-9][a-z0-9._/-]{0,127}$/i;

export type AlexandriaFetchFn = typeof fetch;

export interface AlexandriaDeps {
  /** Injectable for deterministic offline tests. */
  fetchFn?: AlexandriaFetchFn;
  apiKey?: string | null;
  baseUrl?: string;
}

function resolveApiKey(deps?: AlexandriaDeps): string | null {
  if (deps && "apiKey" in deps) return deps.apiKey ?? null;
  const raw = process.env.FIRECRAWL_API_KEY;
  return raw && raw.trim() ? raw.trim() : null;
}

function resolveMaxCredits(): number {
  const raw = process.env.FIRECRAWL_ALEXANDRIA_MAX_CREDITS_PER_RUN;
  if (!raw || !raw.trim()) return DEFAULT_MAX_CREDITS_PER_RUN;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MAX_CREDITS_PER_RUN;
}

function mapFirecrawlHttpError(
  status: number,
  body: Record<string, unknown> | null,
): DataBridgeResult {
  const code = String(body?.code ?? body?.errorCode ?? "").trim();
  const msg = String(body?.error ?? body?.message ?? `Firecrawl HTTP ${status}`).slice(0, 300);

  if (status === 401) {
    return {
      ...unavailableClass("source_failure", `Firecrawl API key rejected: ${msg}`),
      code: code || "UNAUTHORIZED",
      creditsUsed: 0,
    };
  }
  if (status === 402 || code === "insufficient_credits") {
    return {
      ...unavailableClass("source_failure", `Firecrawl insufficient credits: ${msg}`),
      code: code || "insufficient_credits",
      creditsUsed: 0,
    };
  }
  if (status === 403) {
    return {
      ...unavailableClass(
        code === "THIRD_PARTY_DATA_NOT_ENABLED" ? "not_covered" : "source_failure",
        `Firecrawl forbidden (${code || "403"}): ${msg}`,
      ),
      code: code || "FORBIDDEN",
      creditsUsed: 0,
    };
  }
  if (status === 429) {
    return {
      ...unavailableClass("source_failure", `Firecrawl rate limited: ${msg}`),
      code: code || "RATE_LIMITED",
      creditsUsed: 0,
    };
  }
  if (status === 400) {
    return {
      ...unavailableClass("invalid_request", `Firecrawl rejected request (${code || "400"}): ${msg}`),
      code: code || "BAD_REQUEST",
      creditsUsed: 0,
    };
  }
  if (status === 408 || status === 504) {
    return {
      ...unavailableClass("source_failure", `Firecrawl timeout: ${msg}`),
      code: code || "SCRAPE_TIMEOUT",
      creditsUsed: 0,
    };
  }
  return {
    ...unavailableClass("source_failure", `Firecrawl error (${status}${code ? `/${code}` : ""}): ${msg}`),
    code: code || `HTTP_${status}`,
    creditsUsed: 0,
  };
}

/**
 * Discover Alexandria structured financial tools (0 credits).
 * Endpoint: POST https://api.firecrawl.dev/v2/search
 */
export async function alexandriaDiscoverCapability(
  params: Record<string, unknown>,
  deps?: AlexandriaDeps,
): Promise<DataBridgeResult> {
  const apiKey = resolveApiKey(deps);
  if (!apiKey) {
    return {
      ...unavailableClass(
        "not_covered",
        "FIRECRAWL_API_KEY is not configured. Add it in Settings to enable Alexandria structured financial tools.",
      ),
      code: "NOT_CONFIGURED",
      billingMode: "cloud_credits",
      creditsUsed: 0,
    };
  }

  const query = String(params.query ?? "").trim();
  if (!query) {
    return unavailableClass("invalid_request", "query is required for alexandria_discover");
  }
  const limitRaw = Number(params.limit ?? 10);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(Math.floor(limitRaw), 50)) : 10;
  const detailRaw = String(params.toolDetail ?? params.detail ?? "full").trim().toLowerCase();
  const toolDetail =
    detailRaw === "compact" || detailRaw === "summary" || detailRaw === "full" ? detailRaw : "full";

  const baseUrl = (deps?.baseUrl ?? FIRECRAWL_CLOUD_BASE_URL).replace(/\/+$/, "");
  const fetchFn = deps?.fetchFn ?? fetch;

  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/v2/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query: query.slice(0, 500),
        sources: ["alexandria"],
        limit,
        toolDetail,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    return unavailableClass(
      "source_failure",
      `Alexandria discovery request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  if (!res.ok) return mapFirecrawlHttpError(res.status, payload);
  if (!payload || payload.success === false) {
    return mapFirecrawlHttpError(res.status || 502, payload);
  }

  const dataObj = (payload.data && typeof payload.data === "object"
    ? payload.data
    : {}) as Record<string, unknown>;
  const rawTools = Array.isArray(dataObj.tools) ? dataObj.tools : [];
  const tools = rawTools
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((t) => ({
      provider: String(t.provider ?? "").trim(),
      capability: String(t.capability ?? "").trim(),
      description: String(t.description ?? "").trim(),
      inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : null,
      outputSchema: t.outputSchema && typeof t.outputSchema === "object" ? t.outputSchema : null,
      creditsCost:
        typeof t.creditsCost === "number" && Number.isFinite(t.creditsCost) ? t.creditsCost : null,
    }))
    .filter((t) => t.provider && t.capability);

  return {
    status: "OK",
    source: "ALEXANDRIA",
    billingMode: "cloud_credits",
    creditsUsed: typeof payload.creditsUsed === "number" ? payload.creditsUsed : 0,
    maxCreditsPerRun: resolveMaxCredits(),
    query,
    toolDetail,
    tools,
    retrievedAt: new Date().toISOString(),
  };
}

/**
 * Execute a discovered Alexandria provider/capability (credit-based).
 * Endpoint: POST https://api.firecrawl.dev/v2/scrape
 */
export async function alexandriaExecuteCapability(
  params: Record<string, unknown>,
  deps?: AlexandriaDeps,
): Promise<DataBridgeResult> {
  const apiKey = resolveApiKey(deps);
  if (!apiKey) {
    return {
      ...unavailableClass(
        "not_covered",
        "FIRECRAWL_API_KEY is not configured. Add it in Settings to execute Alexandria financial tools.",
      ),
      code: "NOT_CONFIGURED",
      billingMode: "cloud_credits",
      creditsUsed: 0,
    };
  }

  const provider = String(params.provider ?? "").trim();
  const capability = String(params.capability ?? "").trim();
  if (!provider || !PROVIDER_CAP_RE.test(provider)) {
    return unavailableClass("invalid_request", "valid provider identifier is required");
  }
  if (!capability || !CAPABILITY_RE.test(capability)) {
    return unavailableClass("invalid_request", "valid capability identifier is required");
  }

  const options =
    params.options && typeof params.options === "object" && !Array.isArray(params.options)
      ? (params.options as Record<string, unknown>)
      : {};
  const timeoutRaw = Number(params.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeoutRaw)
    ? Math.max(1_000, Math.min(Math.floor(timeoutRaw), 60_000))
    : REQUEST_TIMEOUT_MS;

  const baseUrl = (deps?.baseUrl ?? FIRECRAWL_CLOUD_BASE_URL).replace(/\/+$/, "");
  const fetchFn = deps?.fetchFn ?? fetch;

  let res: Response;
  try {
    // IMPORTANT: never send `url` or `formats` alongside `alexandria`.
    res = await fetchFn(`${baseUrl}/v2/scrape`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        alexandria: {
          provider,
          capability,
          options,
        },
        timeout: timeoutMs,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return unavailableClass(
      "source_failure",
      `Alexandria execution request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  if (!res.ok) return mapFirecrawlHttpError(res.status, payload);
  if (!payload || payload.success === false) {
    return mapFirecrawlHttpError(res.status || 502, payload);
  }

  const dataObj = (payload.data && typeof payload.data === "object"
    ? payload.data
    : {}) as Record<string, unknown>;
  const metadata = (dataObj.metadata && typeof dataObj.metadata === "object"
    ? dataObj.metadata
    : {}) as Record<string, unknown>;
  const creditsUsed =
    typeof payload.creditsUsed === "number" && Number.isFinite(payload.creditsUsed)
      ? payload.creditsUsed
      : null;

  return {
    status: "OK",
    source: "ALEXANDRIA",
    provider: String(dataObj.provider ?? provider),
    capability: String(dataObj.capability ?? capability),
    billingMode: "cloud_credits",
    creditsUsed,
    content: dataObj.content ?? null,
    metadata: {
      ...metadata,
      sourceUrl:
        typeof metadata.sourceUrl === "string"
          ? metadata.sourceUrl
          : typeof metadata.sourceURL === "string"
            ? metadata.sourceURL
            : null,
    },
    retrievedAt: new Date().toISOString(),
  };
}
