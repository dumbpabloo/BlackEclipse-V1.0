// ─── Self-hosted open-source Firecrawl capability (FREE, 0 credits) ──────────
// Separate from Firecrawl Cloud / Alexandria (`data-bridge-alexandria.ts`).
// Talks ONLY to the operator-configured `FIRECRAWL_SELF_HOSTED_URL` (e.g.
// http://localhost:3002 running the official open-source Docker stack).
// Never sends `FIRECRAWL_API_KEY` and never calls `api.firecrawl.dev`.

import { unavailableClass } from "./data-bridge-result";
import type { DataBridgeResult } from "./data-bridge-types";

const REQUEST_TIMEOUT_MS = 30_000;
const HEALTH_TIMEOUT_MS = 5_000;
const BLOCKED_TARGET_HOST_SUFFIXES = [".local", ".internal", ".localhost"];

export interface FirecrawlSelfHostedDeps {
  /** Injectable for deterministic offline tests. */
  fetchFn?: typeof fetch;
  baseUrl?: string | null;
}

function resolveSelfHostedUrl(deps?: FirecrawlSelfHostedDeps): string | null {
  const raw =
    deps && "baseUrl" in deps ? deps.baseUrl : process.env.FIRECRAWL_SELF_HOSTED_URL;
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.hostname.endsWith("firecrawl.dev")) {
      // Strict separation: self-hosted lane never routes to Firecrawl Cloud.
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function validateTargetUrl(rawUrl: string): { ok: true; url: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid target URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "target URL must use http or https" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "target URL must not contain credentials" };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    BLOCKED_TARGET_HOST_SUFFIXES.some((s) => host.endsWith(s))
  ) {
    return { ok: false, reason: `target host "${host}" is blocked (private/loopback)` };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Health check for the self-hosted Firecrawl Docker instance.
 * GET <FIRECRAWL_SELF_HOSTED_URL>/health/readiness
 */
export async function firecrawlSelfHostedHealthCapability(
  deps?: FirecrawlSelfHostedDeps,
): Promise<DataBridgeResult> {
  const baseUrl = resolveSelfHostedUrl(deps);
  if (!baseUrl) {
    return {
      ...unavailableClass(
        "not_covered",
        "FIRECRAWL_SELF_HOSTED_URL is not configured. Run Firecrawl open-source via Docker (default http://localhost:3002) and set the URL in Settings.",
      ),
      code: "NOT_CONFIGURED",
      billingMode: "self_hosted_free",
      creditsUsed: 0,
    };
  }
  const fetchFn = deps?.fetchFn ?? fetch;
  try {
    const res = await fetchFn(`${baseUrl}/health/readiness`, {
      method: "GET",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        ...unavailableClass("source_failure", `Self-hosted Firecrawl health returned HTTP ${res.status}`),
        endpoint: baseUrl,
        billingMode: "self_hosted_free",
        creditsUsed: 0,
      };
    }
    return {
      status: "OK",
      source: "FIRECRAWL_SELF_HOSTED",
      endpoint: baseUrl,
      billingMode: "self_hosted_free",
      creditsUsed: 0,
      retrievedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      ...unavailableClass(
        "source_failure",
        `Self-hosted Firecrawl unreachable at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
      ),
      endpoint: baseUrl,
      billingMode: "self_hosted_free",
      creditsUsed: 0,
    };
  }
}

/**
 * Scrape one public web page to clean Markdown via self-hosted Firecrawl v2.
 * POST <FIRECRAWL_SELF_HOSTED_URL>/v2/scrape
 */
export async function firecrawlSelfHostedScrapeCapability(
  params: Record<string, unknown>,
  deps?: FirecrawlSelfHostedDeps,
): Promise<DataBridgeResult> {
  const baseUrl = resolveSelfHostedUrl(deps);
  if (!baseUrl) {
    return {
      ...unavailableClass(
        "not_covered",
        "FIRECRAWL_SELF_HOSTED_URL is not configured. Set it to your local/self-hosted Firecrawl instance (e.g. http://localhost:3002).",
      ),
      code: "NOT_CONFIGURED",
      billingMode: "self_hosted_free",
      creditsUsed: 0,
    };
  }

  const rawUrl = String(params.url ?? "").trim();
  const check = validateTargetUrl(rawUrl);
  if (!check.ok) {
    return unavailableClass("invalid_request", check.reason);
  }

  const formatsRaw = Array.isArray(params.formats) ? params.formats : ["markdown"];
  const formats = formatsRaw
    .map((f) => String(f).trim().toLowerCase())
    .filter((f) => f === "markdown" || f === "html" || f === "links");
  const finalFormats = formats.length > 0 ? formats : ["markdown"];

  const fetchFn = deps?.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/v2/scrape`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: check.url,
        formats: finalFormats,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    return unavailableClass(
      "source_failure",
      `Self-hosted Firecrawl scrape failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  if (!res.ok || !payload || payload.success === false) {
    return unavailableClass(
      "source_failure",
      `Self-hosted Firecrawl returned HTTP ${res.status}: ${String(payload?.error ?? "scrape failed").slice(0, 200)}`,
    );
  }

  const data = (payload.data && typeof payload.data === "object"
    ? payload.data
    : {}) as Record<string, unknown>;
  const metadata = (data.metadata && typeof data.metadata === "object"
    ? data.metadata
    : {}) as Record<string, unknown>;
  const markdown = typeof data.markdown === "string" ? data.markdown : "";
  const html = typeof data.html === "string" ? data.html : "";
  const text = markdown || html;

  if (!text.trim()) {
    return unavailableClass("no_data", `Self-hosted Firecrawl returned empty content for ${check.url}`);
  }

  return {
    status: "OK",
    source: "FIRECRAWL_SELF_HOSTED",
    billingMode: "self_hosted_free",
    creditsUsed: 0,
    url: String(metadata.sourceURL ?? metadata.sourceUrl ?? data.url ?? check.url),
    title: typeof metadata.title === "string" ? metadata.title : null,
    text,
    extraction: "firecrawl_self_hosted",
    links: Array.isArray(data.links) ? data.links.slice(0, 200) : undefined,
    metadata,
    retrievedAt: new Date().toISOString(),
  };
}

/**
 * Discover URLs on a public site via self-hosted Firecrawl v2 `/v2/map`.
 */
export async function firecrawlSelfHostedMapCapability(
  params: Record<string, unknown>,
  deps?: FirecrawlSelfHostedDeps,
): Promise<DataBridgeResult> {
  const baseUrl = resolveSelfHostedUrl(deps);
  if (!baseUrl) {
    return {
      ...unavailableClass(
        "not_covered",
        "FIRECRAWL_SELF_HOSTED_URL is not configured. Set it to your local/self-hosted Firecrawl instance (e.g. http://localhost:3002).",
      ),
      code: "NOT_CONFIGURED",
      billingMode: "self_hosted_free",
      creditsUsed: 0,
    };
  }

  const rawUrl = String(params.url ?? "").trim();
  const check = validateTargetUrl(rawUrl);
  if (!check.ok) {
    return unavailableClass("invalid_request", check.reason);
  }

  const limitRaw = Number(params.limit ?? 50);
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(Math.floor(limitRaw), 250)) : 50;
  const search = typeof params.search === "string" && params.search.trim() ? params.search.trim() : undefined;

  const fetchFn = deps?.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/v2/map`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: check.url,
        limit,
        ...(search ? { search } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    return unavailableClass(
      "source_failure",
      `Self-hosted Firecrawl map failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  if (!res.ok || !payload || payload.success === false) {
    return unavailableClass(
      "source_failure",
      `Self-hosted Firecrawl map returned HTTP ${res.status}: ${String(payload?.error ?? "map failed").slice(0, 200)}`,
    );
  }

  const rawLinks = Array.isArray(payload.links)
    ? payload.links
    : Array.isArray(payload.data)
      ? payload.data
      : [];
  const links = rawLinks.slice(0, limit);

  return {
    status: "OK",
    source: "FIRECRAWL_SELF_HOSTED",
    billingMode: "self_hosted_free",
    creditsUsed: 0,
    url: check.url,
    links,
    count: links.length,
    retrievedAt: new Date().toISOString(),
  };
}
