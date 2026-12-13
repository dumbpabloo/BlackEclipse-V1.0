import { describe, expect, it } from "vitest";
import contract from "./fixtures/lse-api-contract.json";
import { ALLOWED_CAPABILITIES } from "./draft";
import {
  CONNECTOR_PRESETS,
  LSE_PRESET,
  LSE_PRESET_ID,
  getPreset,
  presetToInput,
  toPublicPreset,
} from "./presets";

// The recorded contract in `fixtures/lse-api-contract.json` is the source of
// truth for every value a previous attempt only guessed. A preset that drifts
// from it fails here, before it can be installed.

describe("LSE preset matches the verified contract fixture", () => {
  it("is registered under the draft id", () => {
    expect(LSE_PRESET_ID).toBe("lse-data");
    expect(getPreset("lse-data")).toBe(LSE_PRESET);
    expect(CONNECTOR_PRESETS).toContain(LSE_PRESET);
  });

  it("uses the documented https host and JSON candle route", () => {
    expect(LSE_PRESET.baseUrl).toBe(contract.baseUrl);
    expect(new URL(LSE_PRESET.baseUrl).protocol).toBe("https:");
    // `/v3/candles` is an export alias (a file), not a JSON row route.
    expect(LSE_PRESET.path).toBe(contract.calls.preview);
    expect(LSE_PRESET.path).not.toBe(contract.calls.candles);
  });

  it("uses the documented auth header, not a guessed one", () => {
    expect(LSE_PRESET.auth.scheme).toBe("api_key");
    expect(LSE_PRESET.auth.header).toBe(contract.auth.header);
    expect(LSE_PRESET.auth.header).toBe("X-API-Key");
  });

  it("declares only enum capabilities, limited to what is needed", () => {
    expect(LSE_PRESET.capabilities.length).toBeGreaterThan(0);
    for (const capability of LSE_PRESET.capabilities) {
      expect(ALLOWED_CAPABILITIES).toContain(capability);
    }
    expect(LSE_PRESET.capabilities).toEqual(["OHLCV", "CUSTOM_DATASET"]);
  });

  it("sends only documented query parameters", () => {
    const names = LSE_PRESET.params.map((p) => p.name);
    for (const name of names) expect(contract.preview.params).toContain(name);
    expect(LSE_PRESET.params.find((p) => p.name === "data")?.value).toBe("candles");
    // Intraday previews need a date window on the live server.
    expect(names).toEqual(expect.arrayContaining(["from", "to"]));
    expect(LSE_PRESET.params.find((p) => p.name === "from")?.required).toBe(false);
  });

  it("probes the connection with a daily bar that needs no date window", () => {
    expect(LSE_PRESET.testParams.timeframe).toBe("1d");
    expect(LSE_PRESET.testParams.symbol).toBe("AAPL");
  });

  it("carries the operational limits and licence as operator-facing notes", () => {
    const notes = LSE_PRESET.notes.join(" ");
    expect(notes).toContain("60 calls/minute");
    expect(notes.toLowerCase()).toContain("licence");
    expect(notes.toLowerCase()).toContain("not a chart/backtest history feed");
  });
});

describe("public preset view", () => {
  it("never carries a secret field", () => {
    const view = toPublicPreset(LSE_PRESET);
    expect(view).not.toHaveProperty("secret");
    expect(view.auth).not.toHaveProperty("secret");
    const body = JSON.stringify(view);
    expect(body).not.toMatch(/lse_live|secretEncrypted|"secret"\s*:/i);
    expect(view.requiresSecret).toBe(true);
  });

  it("presetToInput passes a secret through only as an input field", () => {
    const input = presetToInput(LSE_PRESET, "placeholder-key");
    expect(input.secret).toBe("placeholder-key");
    expect(JSON.stringify(toPublicPreset(LSE_PRESET))).not.toContain("placeholder-key");
  });
});

describe("the preset builds the documented request", () => {
  it("resolves the verified URL with the key OUT of the query string", async () => {
    const { buildRequestUrl } = await import("./custom-rest");
    const input = presetToInput(LSE_PRESET);
    const url = buildRequestUrl(
      { baseUrl: input.baseUrl, path: input.path, params: input.params ?? [] },
      { market: "us_stocks", symbol: "AAPL", timeframe: "5m" }
    );
    expect(url).toBe(
      "https://download.londonstrategicedge.com/v3/preview?market=us_stocks&symbol=AAPL&timeframe=5m&data=candles"
    );
    expect(url).not.toMatch(/[?&]key=/);
    expect(url).not.toContain("placeholder-key");
    // The secret travels in the documented header instead.
    expect(LSE_PRESET.auth.header).toBe(contract.auth.header);
  });

  it("adds the intraday date window only when values are supplied", async () => {
    const { buildRequestUrl } = await import("./custom-rest");
    const input = presetToInput(LSE_PRESET);
    const url = buildRequestUrl(
      { baseUrl: input.baseUrl, path: input.path, params: input.params ?? [] },
      { market: "us_stocks", symbol: "AAPL", timeframe: "5m", from: "2026-12-06", to: "2026-12-13" }
    );
    expect(url).toContain("from=2026-12-06");
    expect(url).toContain("to=2026-12-13");
  });
});
