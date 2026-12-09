import { describe, expect, it } from "vitest";
import { buildCustomRestConnector, type CustomConnectorConfig } from "./custom-rest";
import { LSE_PRESET, presetToInput } from "./presets";

// Key material must never reach a client through an error path. A transport
// (or a provider proxy) can put headers into its error text; the connector
// scrubs the resolved secret before the message is returned.

const SECRET = "lse_live_unit_test_never_real";

function config(overrides: Partial<CustomConnectorConfig> = {}): CustomConnectorConfig {
  const input = presetToInput(LSE_PRESET, undefined);
  return {
    id: "lse-data",
    name: input.name,
    baseUrl: input.baseUrl,
    path: input.path,
    capabilities: input.capabilities,
    params: input.params ?? [],
    auth: { scheme: "api_key", header: "X-API-Key" },
    authSecretEncrypted: "v1.encrypted.payload",
    enabled: true,
    ...overrides,
  };
}

describe("connector error paths never echo the secret", () => {
  it("scrubs a transport error that quotes the key", async () => {
    const connector = buildCustomRestConnector(config(), {
      decrypt: () => SECRET,
      transport: async () => {
        throw new Error(`request failed (X-API-Key: ${SECRET})`);
      },
    });
    const result = await connector.fetch({ capability: "OHLCV", params: { symbol: "AAPL" } });
    expect(result.ok).toBe(false);
    expect(resolveMessages(result)).not.toContain(SECRET);
  });

  it("scrubs a non-2xx body/message", async () => {
    const connector = buildCustomRestConnector(config(), {
      decrypt: () => SECRET,
      transport: async () => ({
        status: 401,
        contentType: "application/json",
        text: JSON.stringify({ code: "key-unknown", message: "key-unknown" }),
        bytes: 40,
        url: "https://download.londonstrategicedge.com/v3/preview",
      }),
    });
    const result = await connector.fetch({ capability: "OHLCV", params: { symbol: "AAPL" } });
    expect(result.ok).toBe(false);
    expect(result.httpStatus).toBe(401);
    expect(resolveMessages(result)).not.toContain(SECRET);
  });

  it("scrubs the same error through test()", async () => {
    const connector = buildCustomRestConnector(config(), {
      decrypt: () => SECRET,
      transport: async () => {
        throw new Error(`boom ${SECRET}`);
      },
    });
    const result = await connector.test({ symbol: "AAPL" });
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});

function resolveMessages(value: unknown): string {
  return JSON.stringify(value);
}
