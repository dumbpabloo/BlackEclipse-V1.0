import { NextResponse } from "next/server";
import { getLLMConfig } from "@/lib/settings";
import { storedProviderKey } from "@/lib/provider-keys";
import { getProvider } from "@/lib/providers/registry";
import { resolveLLMProviderId } from "@/lib/agent/presets";
import { resolveOperatorToken } from "@/lib/harness/runtime-auth";
import { guardMutation } from "@/lib/api-guard";
import { currentPrivacyMode } from "@/lib/privacy";

export const dynamic = "force-dynamic";

// GET /api/harness/model-settings — resolve the credential for a SCHEDULED run.
//
// Why this exists: a goal turn / loop tick / automation has no per-request model
// payload, so the Python runtime used to depend on HARNESS_TASK_API_KEY /
// HARNESS_JOB_API_KEY — a snapshot of the env taken when the child was spawned.
// A key saved in Settings AFTER the runtime started never reached it, and every
// later goal turn failed with "Provider '…' is not configured". The runtime asks
// this route at turn time instead, so the pinned provider and the vault's key
// resolve together and survive a restart.
//
// The response CAN contain a credential, so it is never public:
//   - a matching operator token is required when one is configured, and
//   - with no token configured (local single-user) only loopback may call it.
// Every response is `no-store`.
//
// Query: ?provider=<id>&model=<id>&baseUrl=<url> (all but provider optional).
// Response: { provider, model, baseUrl, apiKey, vaultConfigured, vaultError,
//             privacyMode, apiKeyHeader?, apiKeyPrefix? }.

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function noStore(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store, max-age=0" },
  });
}

export async function GET(request: Request) {
  const secret = resolveOperatorToken().token;
  if (secret) {
    const auth = request.headers.get("authorization") || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const header = (request.headers.get("x-harness-operator") || "").trim();
    if (!timingSafeEqual(bearer, secret) && !timingSafeEqual(header, secret)) {
      return noStore({ error: "operator token required" }, 401);
    }
  } else {
    // No operator token configured: accept a loopback call only, never a
    // same-origin page that could read the secret.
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
    const isActive = !providerId || providerId === activeId;

    if (isActive) {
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
    if (!descriptor) {
      return noStore({ error: `unknown provider '${providerId}'` }, 404);
    }
    const baseUrl = wantedBaseUrl || descriptor.baseUrl;
    const model = wantedModel || descriptor.model;
    const envVar = descriptor.envVar;

    let apiKey = envVar ? (process.env[envVar] || "").trim() : "";
    let vaultConfigured = Boolean(apiKey);
    let vaultError = false;
    if (!apiKey && envVar) {
      try {
        const stored = await storedProviderKey(envVar);
        apiKey = (stored || "").trim();
        vaultConfigured = Boolean(apiKey);
      } catch {
        // The vault row exists but could not be decrypted — the key is present
        // and undeliverable, which is NOT the same as "no key configured".
        vaultError = true;
      }
    }

    return noStore({
      provider: providerId,
      model,
      baseUrl,
      apiKey: apiKey || null,
      vaultConfigured,
      vaultError,
      privacyMode: currentPrivacyMode(),
    });
  } catch (err) {
    return noStore(
      { error: err instanceof Error ? err.message : "model settings unavailable" },
      500,
    );
  }
}
