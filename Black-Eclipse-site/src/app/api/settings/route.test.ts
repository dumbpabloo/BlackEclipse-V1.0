import { describe, it, expect, vi, beforeEach } from "vitest";

// Front-door contract for POST /api/settings. It persists LLM config, news feeds
// and preferences, so it must be operator-gated, validate feed URLs against the
// SSRF guard, and never echo the stored API key.

const setLLMConfig = vi.fn();
const setNewsFeeds = vi.fn();
const setPreferences = vi.fn();
const setPrivacyConfig = vi.fn(async (localModelsOnly: boolean) => ({
  localModelsOnly,
  mode: localModelsOnly ? ("local-models" as const) : ("off" as const),
  source: "setting" as const,
  envDefault: "local-models" as const,
}));

vi.mock("@/lib/settings", () => ({
  getLLMConfig: vi.fn(async () => ({ provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt", apiKey: "secret-key-value" })),
  setLLMConfig: (...a: unknown[]) => setLLMConfig(...a),
  getNewsFeeds: vi.fn(async () => []),
  setNewsFeeds: (...a: unknown[]) => setNewsFeeds(...a),
  getPreferences: vi.fn(async () => ({})),
  setPreferences: (...a: unknown[]) => setPreferences(...a),
  getIntegrationsStatus: vi.fn(async () => ({})),
}));

vi.mock("@/lib/privacy-store", () => ({
  getPrivacyConfig: vi.fn(async () => ({
    localModelsOnly: false,
    mode: "off",
    source: "environment",
    envDefault: "local-models",
  })),
  setPrivacyConfig: (...a: unknown[]) => setPrivacyConfig(...(a as [boolean])),
}));

import { GET, POST } from "@/app/api/settings/route";

function req(body: unknown, origin = "http://localhost:3000"): Request {
  return new Request("http://localhost:3000/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });
}

describe("GET /api/settings", () => {
  it("never returns the stored API key value", async () => {
    const res = await GET();
    const text = await res.text();
    expect(text).not.toContain("secret-key-value");
    expect(JSON.parse(text).llm.hasApiKey).toBe(true);
  });

  it("reports the effective privacy mode and where it came from", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.privacy).toMatchObject({
      localModelsOnly: false,
      mode: "off",
      source: "environment",
      envDefault: "local-models",
    });
  });
});

describe("POST /api/settings", () => {
  beforeEach(() => {
    setLLMConfig.mockReset();
    setNewsFeeds.mockReset();
    setPreferences.mockReset();
    setPrivacyConfig.mockClear();
  });

  it("refuses a cross-origin mutation before writing", async () => {
    const res = await POST(req({ preferences: { theme: "dark" } }, "http://evil.example"));
    expect(res.status).toBe(403);
    expect(setPreferences).not.toHaveBeenCalled();
  });

  it("rejects an unsafe feed URL with 400", async () => {
    const res = await POST(req({ newsFeeds: [{ url: "http://127.0.0.1/feed" }] }));
    expect(res.status).toBe(400);
    expect(setNewsFeeds).not.toHaveBeenCalled();
  });

  it("applies the privacy choice before saving a remote provider", async () => {
    // The Settings card's "Allow cloud models" action sends both at once; the
    // new mode must take effect before setLLMConfig's fail-closed check runs.
    const order: string[] = [];
    setPrivacyConfig.mockImplementationOnce(async (localModelsOnly: boolean) => {
      order.push("privacy");
      return {
        localModelsOnly,
        mode: "off",
        source: "setting",
        envDefault: "local-models",
      };
    });
    setLLMConfig.mockImplementationOnce(async () => {
      order.push("llm");
      return {};
    });
    const res = await POST(
      req({ privacy: { localModelsOnly: false }, llm: { provider: "opencode-go", baseUrl: "https://opencode.ai/inference/go/openai/v1" } }),
    );
    expect(res.status).toBe(200);
    expect(order).toEqual(["privacy", "llm"]);
  });

  it("rejects a non-boolean privacy value", async () => {
    const res = await POST(req({ privacy: { localModelsOnly: "yes" } }));
    expect(res.status).toBe(400);
    expect(setPrivacyConfig).not.toHaveBeenCalled();
  });

  it("saves preferences and masks the key in the response", async () => {
    setPreferences.mockResolvedValueOnce(undefined);
    const res = await POST(req({ preferences: { theme: "dark" } }));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("secret-key-value");
    expect(setPreferences).toHaveBeenCalled();
  });
});
