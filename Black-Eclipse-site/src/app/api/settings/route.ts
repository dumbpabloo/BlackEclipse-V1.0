import { NextResponse } from "next/server";
import {
  getLLMConfig,
  setLLMConfig,
  getNewsFeeds,
  setNewsFeeds,
  getPreferences,
  setPreferences,
  getIntegrationsStatus,
} from "@/lib/settings";
import { guardMutation, checkOutboundUrl } from "@/lib/api-guard";
import { PrivacyViolationError } from "@/lib/privacy";
import { getPrivacyConfig, setPrivacyConfig, type PrivacyConfig } from "@/lib/privacy-store";
import {
  getSettingsCache,
  setSettingsCache,
  isSettingsRebuildInFlight,
  setSettingsRebuildInFlight,
} from "@/lib/settings-route-cache";
import { clearParkedCredentials } from "@/lib/harness/credentials-reset";

export const dynamic = "force-dynamic";

// In-memory SWR cache. The settings read is four SystemConfig lookups plus a
// provider-key vault read — fast when the DB is idle (~25 ms), but during
// startup the WarmUp/NewsIngest jobs hold SQLite for tens of seconds and any
// queued request waits behind them (the "settings never loads until refresh"
// hang). Serve the cached payload instantly; refresh in the background.
const CACHE_TTL_MS = 60 * 1000;

interface SettingsPayload {
  llm: ReturnType<typeof maskLLMConfig>;
  newsFeeds: Awaited<ReturnType<typeof getNewsFeeds>>;
  preferences: Awaited<ReturnType<typeof getPreferences>>;
  integrations: Awaited<ReturnType<typeof getIntegrationsStatus>>;
  privacy: PrivacyConfig;
}

async function buildSettingsPayload(): Promise<SettingsPayload> {
  const [llm, feeds, prefs, integrations, privacy] = await Promise.all([
    getLLMConfig(),
    getNewsFeeds(),
    getPreferences(),
    getIntegrationsStatus(),
    getPrivacyConfig(),
  ]);
  return {
    llm: maskLLMConfig(llm),
    newsFeeds: feeds,
    preferences: prefs,
    integrations,
    privacy,
  };
}

function startBackgroundRebuild() {
  if (isSettingsRebuildInFlight()) return;
  setSettingsRebuildInFlight(true);
  buildSettingsPayload()
    .then((data) => setSettingsCache(data))
    .catch((err) => console.error("[api/settings] background rebuild error:", err))
    .finally(() => setSettingsRebuildInFlight(false));
}

// Never send the stored API key back to any caller — only whether one exists.
function maskLLMConfig(llm: Awaited<ReturnType<typeof getLLMConfig>>) {
  return {
    provider: llm.provider,
    baseUrl: llm.baseUrl,
    model: llm.model,
    // Which named custom connection is active (non-secret identity), so the UI
    // can show its name instead of a generic "Custom / other".
    connectionId: llm.connectionId,
    hasApiKey: Boolean(llm.apiKey),
    // The declared context window is not a secret; it round-trips so the UI can
    // show/edit it. Absent = unknown.
    contextWindow: llm.contextWindow,
    // Sampling defaults are not secrets; round-trip them so the controls
    // reflect the saved values. Absent = Auto (the provider's own default).
    temperature: llm.temperature,
    maxTokens: llm.maxTokens,
    // The OpenAI wire protocol is not a secret; round-trip it so the control
    // reflects the saved choice. Absent = chat-completions.
    apiStyle: llm.apiStyle,
    // The reasoning-effort override ("model variant") is not a secret either;
    // round-trip it so the picker reflects the saved choice. Absent = Auto.
    reasoningEffort: llm.reasoningEffort,
    // The model-routing preference is not a secret either; round-trip it.
    routingPolicy: llm.routingPolicy,
    // Phase 22 / S6: the optional coding model, same provider/key.
    codingModel: llm.codingModel,
  };
}

// GET /api/settings — return all current settings + integration status.
// The LLM API key is intentionally omitted (masked as `hasApiKey`).
export async function GET() {
  try {
    const cached = getSettingsCache();
    if (cached) {
      if (Date.now() - cached.t < CACHE_TTL_MS) {
        return NextResponse.json(cached.data);
      }
      // Stale — serve it now and refresh quietly.
      startBackgroundRebuild();
      return NextResponse.json(cached.data);
    }
    // Cold process: build once, synchronously, then cache.
    const data = await buildSettingsPayload();
    setSettingsCache(data);
    return NextResponse.json(data);
  } catch (err) {
    console.error("[api/settings] GET error:", err);
    return NextResponse.json({ error: "Failed to load settings" }, { status: 500 });
  }
}

// POST /api/settings — update settings. Body may contain any/all of:
//   { llm?: { provider, baseUrl, apiKey?, model } }
//   { newsFeeds?: NewsFeed[] }
//   { preferences?: Partial<AppPreferences> }
//
// `apiKey` handling: an empty/undefined apiKey keeps the previously stored key
// so the masked UI doesn't force re-entry. News feed URLs are validated against
// the SSRF guard before being persisted.
export async function POST(request: Request) {
  const blocked = guardMutation(request, "settings");
  if (blocked) return NextResponse.json(blocked.body, { status: blocked.status });
  try {
    const body = await request.json().catch(() => ({}));

    // Apply the privacy choice FIRST: a request that turns local-only off and
    // saves a remote provider in the same call must not be refused by the old
    // mode (that ordering trap is why the UI sends both together from the
    // "Allow cloud models" action).
    let privacy: PrivacyConfig | undefined;
    if (body.privacy && typeof body.privacy === "object") {
      const localModelsOnly = (body.privacy as { localModelsOnly?: unknown }).localModelsOnly;
      if (typeof localModelsOnly !== "boolean") {
        return NextResponse.json(
          { error: "privacy.localModelsOnly must be a boolean" },
          { status: 400 },
        );
      }
      privacy = await setPrivacyConfig(localModelsOnly);
    }

    if (body.llm) {
      const incoming = { ...body.llm };
      if (!incoming.apiKey) delete incoming.apiKey; // keep stored key
      // An empty context-window field means "unknown" and must CLEAR any prior
      // declaration (setLLMConfig treats null as an explicit clear), not silently
      // keep it.
      await setLLMConfig(incoming);
      await clearParkedCredentials();
    }
    if (Array.isArray(body.newsFeeds)) {
      const unsafe = body.newsFeeds.filter(
        (f: { url?: string }) => typeof f.url !== "string" || !checkOutboundUrl(f.url).safe
      );
      if (unsafe.length > 0) {
        return NextResponse.json(
          { error: `Blocked feed URL(s): ${unsafe.map((f: { url: string }) => f.url).join(", ")}` },
          { status: 400 }
        );
      }
      await setNewsFeeds(body.newsFeeds);
    }
    if (body.preferences) {
      await setPreferences(body.preferences);
    }

    const [llm, feeds, prefs, resolvedPrivacy] = await Promise.all([
      getLLMConfig(),
      getNewsFeeds(),
      getPreferences(),
      privacy ? Promise.resolve(privacy) : getPrivacyConfig(),
    ]);
    const payload = {
      llm: maskLLMConfig(llm),
      newsFeeds: feeds,
      preferences: prefs,
      privacy: resolvedPrivacy,
    };
    // Keep the GET cache coherent with what was just written.
    const cached = getSettingsCache();
    if (cached) {
      setSettingsCache({
        ...(cached.data as SettingsPayload),
        llm: payload.llm,
        newsFeeds: payload.newsFeeds,
        preferences: payload.preferences,
        privacy: payload.privacy,
      });
    }
    return NextResponse.json({ success: true, ...payload });
  } catch (err) {
    if (err instanceof PrivacyViolationError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 403 });
    }
    console.error("[api/settings] POST error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save settings" },
      { status: 500 }
    );
  }
}
