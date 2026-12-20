import { describe, expect, it, vi } from "vitest";
import {
  firecrawlSelfHostedHealthCapability,
  firecrawlSelfHostedMapCapability,
  firecrawlSelfHostedScrapeCapability,
} from "./data-bridge-firecrawl";

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("data-bridge-firecrawl (self-hosted FREE)", () => {
  it("reports NOT_CONFIGURED when FIRECRAWL_SELF_HOSTED_URL is absent", async () => {
    const res = await firecrawlSelfHostedHealthCapability({ baseUrl: null });
    expect(res.status).toBe("UNAVAILABLE");
    expect(res.code).toBe("NOT_CONFIGURED");
    expect(res.creditsUsed).toBe(0);
  });

  it("refuses to route self-hosted scraping to firecrawl.dev cloud", async () => {
    const res = await firecrawlSelfHostedScrapeCapability(
      { url: "https://example.com" },
      { baseUrl: "https://api.firecrawl.dev" },
    );
    expect(res.status).toBe("UNAVAILABLE");
    expect(res.code).toBe("NOT_CONFIGURED");
  });

  it("blocks private/loopback target URLs", async () => {
    const res = await firecrawlSelfHostedScrapeCapability(
      { url: "http://127.0.0.1:8080/secret" },
      { baseUrl: "http://localhost:3002" },
    );
    expect(res.status).toBe("UNAVAILABLE");
    expect(res.failureClass).toBe("invalid_request");
  });

  it("scrapes a public page via /v2/scrape with zero credits and no Authorization header", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("http://localhost:3002/v2/scrape");
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      return mockJsonResponse({
        success: true,
        data: {
          markdown: "# Investor Relations\nQ4 revenue up 12%",
          metadata: { sourceURL: "https://investor.example.com/q4", title: "Q4 Release" },
        },
      });
    });

    const res = await firecrawlSelfHostedScrapeCapability(
      { url: "https://investor.example.com/q4" },
      { baseUrl: "http://localhost:3002", fetchFn: fetchFn as typeof fetch },
    );
    expect(res.status).toBe("OK");
    expect(res.billingMode).toBe("self_hosted_free");
    expect(res.creditsUsed).toBe(0);
    expect(res.extraction).toBe("firecrawl_self_hosted");
    expect(String(res.text)).toContain("Q4 revenue");
  });

  it("maps a site via /v2/map", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe("http://localhost:3002/v2/map");
      return mockJsonResponse({
        success: true,
        links: ["https://investor.example.com/filings", "https://investor.example.com/earnings"],
      });
    });

    const res = await firecrawlSelfHostedMapCapability(
      { url: "https://investor.example.com", limit: 10 },
      { baseUrl: "http://localhost:3002", fetchFn: fetchFn as typeof fetch },
    );
    expect(res.status).toBe("OK");
    expect(res.count).toBe(2);
    expect(res.creditsUsed).toBe(0);
  });
});
