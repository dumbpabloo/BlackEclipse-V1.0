import { describe, expect, it, vi } from "vitest";
import {
  alexandriaDiscoverCapability,
  alexandriaExecuteCapability,
} from "./data-bridge-alexandria";

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("data-bridge-alexandria", () => {
  it("reports UNAVAILABLE / NOT_CONFIGURED when FIRECRAWL_API_KEY is missing", async () => {
    const res = await alexandriaDiscoverCapability({ query: "sec filings" }, { apiKey: null });
    expect(res.status).toBe("UNAVAILABLE");
    expect(res.code).toBe("NOT_CONFIGURED");
    expect(res.creditsUsed).toBe(0);
  });

  it("discovers tools via POST /v2/search with sources:['alexandria']", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      expect(parsed.sources).toEqual(["alexandria"]);
      expect(parsed.toolDetail).toBe("full");
      return mockJsonResponse({
        success: true,
        creditsUsed: 0,
        data: {
          tools: [
            {
              provider: "fiscal",
              capability: "earnings/transcripts",
              description: "Verbatim earnings call transcripts",
              inputSchema: { required: ["symbol"], properties: { symbol: { type: "string" } } },
              creditsCost: 2,
            },
          ],
        },
      });
    });

    const res = await alexandriaDiscoverCapability(
      { query: "earnings transcripts", limit: 5 },
      { apiKey: "fc-test-key", fetchFn: fetchFn as typeof fetch },
    );
    expect(res.status).toBe("OK");
    expect(res.billingMode).toBe("cloud_credits");
    expect(res.creditsUsed).toBe(0);
    expect(Array.isArray(res.tools)).toBe(true);
    expect((res.tools as Array<{ provider: string }>)[0].provider).toBe("fiscal");
  });

  it("executes a tool via POST /v2/scrape without url or formats", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      expect(parsed.alexandria).toEqual({
        provider: "finra",
        capability: "short-interest",
        options: { symbol: "AAPL" },
      });
      expect(parsed.url).toBeUndefined();
      expect(parsed.formats).toBeUndefined();
      return mockJsonResponse({
        success: true,
        creditsUsed: 3,
        data: {
          provider: "finra",
          capability: "short-interest",
          content: { shortInterest: 120_000_000 },
          metadata: { sourceUrl: "https://finra.org/example" },
        },
      });
    });

    const res = await alexandriaExecuteCapability(
      { provider: "finra", capability: "short-interest", options: { symbol: "AAPL" } },
      { apiKey: "fc-test-key", fetchFn: fetchFn as typeof fetch },
    );
    expect(res.status).toBe("OK");
    expect(res.creditsUsed).toBe(3);
    expect((res.metadata as { sourceUrl?: string }).sourceUrl).toBe("https://finra.org/example");
  });

  it("maps 402 insufficient_credits and 403 THIRD_PARTY_DATA_NOT_ENABLED cleanly", async () => {
    const fn402 = vi.fn(async () =>
      mockJsonResponse({ error: "Not enough credits", code: "insufficient_credits" }, 402),
    );
    const r402 = await alexandriaExecuteCapability(
      { provider: "eodhd", capability: "prices", options: { symbol: "AAPL.US" } },
      { apiKey: "fc-test-key", fetchFn: fn402 as typeof fetch },
    );
    expect(r402.status).toBe("UNAVAILABLE");
    expect(r402.code).toBe("insufficient_credits");

    const fn403 = vi.fn(async () =>
      mockJsonResponse({ error: "Terms not accepted", code: "THIRD_PARTY_DATA_NOT_ENABLED" }, 403),
    );
    const r403 = await alexandriaExecuteCapability(
      { provider: "fiscal", capability: "statements", options: { symbol: "MSFT" } },
      { apiKey: "fc-test-key", fetchFn: fn403 as typeof fetch },
    );
    expect(r403.status).toBe("UNAVAILABLE");
    expect(r403.failureClass).toBe("not_covered");
    expect(r403.code).toBe("THIRD_PARTY_DATA_NOT_ENABLED");
  });
});
