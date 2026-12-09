import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { encryptSecret } from "@/lib/connectors/secrets";

// A GET must never return key material. The preset registry is the read path
// the Data Sources UI calls on every open, so it is the one that must be safe.

const KEY = crypto.randomBytes(32);
const SECRET = "lse_live_test_notarealkey";
const CIPHERTEXT = encryptSecret(SECRET, KEY);

const findMany = vi.fn();

vi.mock("@/lib/db", () => ({
  prisma: {
    dataConnector: { findMany: (...args: unknown[]) => findMany(...args) },
  },
}));

describe("GET /api/data-sources/presets", () => {
  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([
      {
        id: "c1",
        name: "London Strategic Edge Data",
        description: null,
        baseUrl: "https://download.londonstrategicedge.com",
        path: "/v3/preview",
        capabilities: JSON.stringify(["OHLCV", "CUSTOM_DATASET"]),
        params: "[]",
        headers: "{}",
        authScheme: "api_key",
        authHeader: "X-API-Key",
        authUsername: null,
        secretEncrypted: CIPHERTEXT,
        enabled: true,
        healthState: "CONNECTED",
        lastTested: null,
        lastSuccess: null,
        lastError: null,
        lastHttpStatus: 200,
        lastLatencyMs: 42,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
  });

  it("reports the preset as installed without any key material", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain(CIPHERTEXT);
    expect(body).not.toContain("secretEncrypted");
    expect(body).not.toContain("lse_live");

    const parsed = JSON.parse(body) as { presets: Array<{ id: string; installed: boolean; connectorId: string | null }> };
    const lse = parsed.presets.find((p) => p.id === "lse-data");
    expect(lse).toMatchObject({ installed: true, connectorId: "c1" });
  });
});
