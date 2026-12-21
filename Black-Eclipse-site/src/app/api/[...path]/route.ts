// Transitional Next.js compatibility catch-all for API routes already retired
// from `src/app/api/**` onto the Python runtime. In the Rust front door these
// paths never reach Next (be-proxy handles them directly); while the Next
// server still serves the remaining unported routes, this file keeps the
// retired paths working from `rust/route-parity.json`.
//
// Delete this file once the desktop boots `be-server` with zero fallback hits.

import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { HARNESS_PY_URL, ensurePythonRuntime } from "@/lib/harness/python-runtime";
import { runtimeCallbackToken } from "@/lib/harness/runtime-auth";
import { runtimeIdentityHeaders } from "@/lib/harness/runtime-identity";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteRule {
  prefix: string;
  exact?: string;
  strip?: string;
  prepend?: string;
  exclude?: string[];
}

function loadRules(): RouteRule[] {
  try {
    const raw = fs.readFileSync(path.join(process.cwd(), "rust", "route-parity.json"), "utf8");
    return (JSON.parse(raw) as { python?: RouteRule[] }).python ?? [];
  } catch {
    return [];
  }
}

const RULES = loadRules();

function excluded(rule: RouteRule, pathname: string): boolean {
  return (rule.exclude ?? []).some((pattern) => {
    if (pattern.endsWith("/*")) {
      const base = pattern.slice(0, -2);
      return pathname === base || pathname.startsWith(`${base}/`);
    }
    if (pattern.includes("*")) {
      const a = pattern.split("/");
      const b = pathname.split("/");
      return a.length === b.length && a.every((seg, i) => seg === "*" || seg === b[i]);
    }
    return pathname === pattern;
  });
}

function matchingRule(pathname: string): RouteRule | undefined {
  return RULES.find((rule) => {
    const matches = pathname === rule.prefix || pathname.startsWith(`${rule.prefix}/`);
    return matches && !excluded(rule, pathname);
  });
}

function upstreamPath(pathname: string): string | null {
  const rule = matchingRule(pathname);
  if (!rule) return null;
  if (rule.exact && pathname === rule.prefix) return rule.exact;
  if (rule.strip && rule.prepend !== undefined) {
    const rest = pathname.startsWith(rule.strip) ? pathname.slice(rule.strip.length) : pathname;
    if (!rest) return rule.prepend || "/";
    if (rest.startsWith("/")) return `${rule.prepend}${rest}`;
    return `${rule.prepend}/${rest}`;
  }
  return pathname.startsWith("/api") ? pathname.slice(4) || "/" : pathname;
}

function isPublic(pathname: string): boolean {
  return (
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/api/channels/webhook/") ||
    pathname.startsWith("/api/webhooks/")
  );
}

function withOperatorFlag(bodyText: string, pathname: string): string {
  if (!bodyText || isPublic(pathname)) return bodyText;
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bodyText;
    const record = parsed as Record<string, unknown>;
    if (record.operator === true) return bodyText;
    record.operator = true;
    return JSON.stringify(record);
  } catch {
    return bodyText;
  }
}

/** Replicates the retired Next wrappers' model-settings/callback injection. */
async function injectRetiredContext(
  pathname: string,
  method: string,
  bodyText: string,
): Promise<string> {
  if (!bodyText || (method !== "POST" && method !== "PUT" && method !== "PATCH")) return bodyText;
  const kind =
    pathname.startsWith("/api/skills/") && pathname.endsWith("/execute")
      ? "skills-execute"
      : pathname.startsWith("/api/skills/") && pathname.endsWith("/evaluate")
        ? "skills-evaluate"
        : pathname === "/api/code/tasks"
          ? "code-task"
          : pathname === "/api/graphs/assist" ||
              pathname === "/api/graphs/assist/stream" ||
              pathname === "/api/graphs/plan"
            ? "graph"
            : null;
  if (!kind) return bodyText;
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(bodyText) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bodyText;
    parsed = raw as Record<string, unknown>;
  } catch {
    return bodyText;
  }
  try {
    const { resolveRunModelSettings } = await import("@/lib/harness/run-service");
    const { getLLMConfig, modelAuthFields } = await import("@/lib/settings");
    const { runtimeBaseUrl, runtimeCallbackToken } = await import("@/lib/harness/runtime-auth");
    const resolve = async (role?: "code") => resolveRunModelSettings(undefined, role);
    if (kind === "graph") {
      const llm = await getLLMConfig();
      if (!llm || llm.provider === "mock") return bodyText;
      const wanted =
        pathname === "/api/graphs/assist/stream" &&
        parsed.model &&
        typeof parsed.model === "object"
          ? (parsed.model as { provider?: unknown; model?: unknown })
          : null;
      const requestedProvider =
        typeof wanted?.provider === "string" &&
        wanted.provider.trim() &&
        wanted.provider !== "auto"
          ? wanted.provider.trim()
          : null;
      const requestedModel =
        typeof wanted?.model === "string" && wanted.model.trim()
          ? wanted.model.trim()
          : null;
      parsed.modelSettings = {
        provider: requestedProvider ?? llm.provider,
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
        ...modelAuthFields(llm),
        model: requestedModel ?? llm.model,
        contextWindow: llm.contextWindow,
      };
    } else if (kind === "code-task") {
      if (!parsed.modelSettings || Object.keys(parsed.modelSettings as object).length === 0) {
        parsed.modelSettings = await resolve("code");
      }
      if (parsed.budgetProfile == null) parsed.budgetProfile = "standard";
      if (parsed.autonomy == null && !parsed.permission) parsed.autonomy = "plan_only";
      if (parsed.direct == null) parsed.direct = false;
      parsed.callbackBaseUrl ??= runtimeBaseUrl();
      parsed.callbackToken ??= runtimeCallbackToken();
    } else {
      parsed.modelSettings = await resolve();
      parsed.callbackBaseUrl ??= runtimeBaseUrl();
      parsed.callbackToken ??= runtimeCallbackToken();
    }
    return JSON.stringify(parsed);
  } catch {
    return bodyText;
  }
}

async function proxyRunStart(request: Request): Promise<Response> {
  const harness = await import("@/lib/harness");
  const { runtimeIdentityHeaders } = await import("@/lib/harness/runtime-identity");
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const validated = harness.validateRunInput(body);
    if (!validated.ok || !validated.value) {
      return NextResponse.json(
        { error: "Invalid run input", issues: validated.issues },
        { status: 400 },
      );
    }
    const agentId = typeof body.agentId === "string" ? body.agentId : undefined;
    const background = body.background === true;
    const identityHeaders = await runtimeIdentityHeaders(request);
    const result = await harness.startRun(
      { input: validated.value, agentId, identityHeaders },
      { background },
    );
    const isBackground = "status" in result && !("modelSteps" in result);
    return NextResponse.json({ success: true, ...result }, { status: isBackground ? 202 : 200 });
  } catch (err) {
    const error = harness.toHarnessErrorJson(err);
    const status =
      err instanceof harness.HarnessRuntimeUnavailable ? 503
        : err instanceof harness.HarnessError && error.code === "PROVIDER_NOT_CONFIGURED" ? 503
          : err instanceof harness.HarnessError && error.code === "INVALID_INPUT" ? 400
            : 500;
    return NextResponse.json({ error: error.message, code: error.code }, { status });
  }
}

async function proxyModelSettings(request: Request): Promise<Response> {
  const { getLLMConfig } = await import("@/lib/settings");
  const { storedProviderKey } = await import("@/lib/provider-keys");
  const { getProvider } = await import("@/lib/providers/registry");
  const { resolveLLMProviderId } = await import("@/lib/agent/presets");
  const { resolveOperatorToken } = await import("@/lib/harness/runtime-auth");
  const { guardMutation } = await import("@/lib/api-guard");
  const { currentPrivacyMode } = await import("@/lib/privacy");
  const noStore = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { "cache-control": "no-store, max-age=0" } });
  const secret = resolveOperatorToken().token;
  if (secret) {
    const auth = request.headers.get("authorization") || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const header = (request.headers.get("x-harness-operator") || "").trim();
    if (bearer !== secret && header !== secret) {
      return noStore({ error: "operator token required" }, 401);
    }
  } else {
    const blocked = guardMutation(request, "harness-model-settings");
    if (blocked) return noStore(blocked.body, blocked.status);
  }
  const url = new URL(request.url);
  const providerId = (url.searchParams.get("provider") || "").trim();
  const wantedModel = (url.searchParams.get("model") || "").trim();
  const wantedBaseUrl = (url.searchParams.get("baseUrl") || "").trim();
  try {
    const active = await getLLMConfig();
    const activeId = resolveLLMProviderId(active);
    if (!providerId || providerId === activeId) {
      return noStore({
        provider: activeId,
        model: wantedModel || active.model,
        baseUrl: wantedBaseUrl || active.baseUrl,
        apiKey: active.apiKey || null,
        vaultConfigured: Boolean(active.apiKey),
        vaultError: false,
        privacyMode: currentPrivacyMode(),
        ...(active.apiKeyHeader ? { apiKeyHeader: active.apiKeyHeader } : {}),
        ...(active.apiKeyPrefix ? { apiKeyPrefix: active.apiKeyPrefix } : {}),
      });
    }
    const descriptor = getProvider(providerId);
    if (!descriptor) return noStore({ error: `unknown provider '${providerId}'` }, 404);
    const baseUrl = wantedBaseUrl || descriptor.baseUrl;
    const model = wantedModel || descriptor.model;
    const envVar = descriptor.envVar;
    let apiKey = envVar ? (process.env[envVar] || "").trim() : "";
    let vaultError = false;
    if (!apiKey && envVar) {
      try {
        apiKey = ((await storedProviderKey(envVar)) || "").trim();
      } catch {
        vaultError = true;
      }
    }
    return noStore({
      provider: providerId,
      model,
      baseUrl,
      apiKey: apiKey || null,
      vaultConfigured: Boolean(apiKey),
      vaultError,
      privacyMode: currentPrivacyMode(),
    });
  } catch (err) {
    return noStore({ error: err instanceof Error ? err.message : "model settings unavailable" }, 500);
  }
}

async function proxy(request: Request, method: string): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/api/harness/runs" && method === "POST") {
    return proxyRunStart(request);
  }
  if (url.pathname === "/api/harness/model-settings" && method === "GET") {
    return proxyModelSettings(request);
  }
  const target = upstreamPath(url.pathname);
  if (target === null) {
    return NextResponse.json(
      { error: "ROUTE_NOT_PORTED", path: url.pathname },
      { status: 404 },
    );
  }
  if (!(await ensurePythonRuntime())) {
    return NextResponse.json(
      {
        error: "RUNTIME_UNAVAILABLE",
        upstream: HARNESS_PY_URL,
        detail: "The Python agent runtime is not available.",
      },
      { status: 503 },
    );
  }
  const upstream = new URL(`${HARNESS_PY_URL}${target}`);
  url.searchParams.forEach((value, key) => upstream.searchParams.set(key, value));
  const token = runtimeCallbackToken();
  const headers: Record<string, string> = {
    ...(await runtimeIdentityHeaders(request)),
    ...(token ? { "X-Harness-Operator": token } : {}),
  };
  const contentType = request.headers.get("content-type");
  if (contentType) headers["Content-Type"] = contentType;
  const lastEventId = request.headers.get("last-event-id");
  if (lastEventId) headers["Last-Event-ID"] = lastEventId;
  const accept = request.headers.get("accept");
  if (accept) headers["Accept"] = accept;

  let body: BodyInit | undefined;
  if (method !== "GET" && method !== "HEAD") {
    if (contentType?.toLowerCase().startsWith("application/json")) {
      const raw = await request.text();
      let text = withOperatorFlag(raw, url.pathname);
      text = await injectRetiredContext(url.pathname, method, text);
      body = text;
    } else {
      // Multipart/binary uploads must reach Python byte-for-byte.
      body = await request.arrayBuffer();
    }
  }

  try {
    const res = await fetch(upstream, {
      method,
      headers,
      body,
      cache: "no-store",
      signal: request.signal,
    });
    const outHeaders = new Headers();
    const upstreamType = res.headers.get("content-type");
    if (upstreamType) outHeaders.set("Content-Type", upstreamType);
    if (res.headers.get("cache-control")) {
      outHeaders.set("Cache-Control", res.headers.get("cache-control")!);
    }
    return new Response(res.body, { status: res.status, headers: outHeaders });
  } catch (err) {
    return NextResponse.json(
      {
        error: "RUNTIME_UNAVAILABLE",
        upstream: HARNESS_PY_URL,
        detail: err instanceof Error ? err.message : "runtime unavailable",
      },
      { status: 503 },
    );
  }
}

export function GET(request: Request) {
  return proxy(request, "GET");
}
export function POST(request: Request) {
  return proxy(request, "POST");
}
export function PUT(request: Request) {
  return proxy(request, "PUT");
}
export function PATCH(request: Request) {
  return proxy(request, "PATCH");
}
export function DELETE(request: Request) {
  return proxy(request, "DELETE");
}
export function OPTIONS(request: Request) {
  return proxy(request, "OPTIONS");
}
