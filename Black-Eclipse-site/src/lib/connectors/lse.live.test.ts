import { describe, expect, it } from "vitest";
import { safeGet } from "./security";
import { normaliseOhlcv } from "./ohlcv";
import { LSE_PRESET } from "./presets";
import contract from "./fixtures/lse-api-contract.json";

// Live contract test. It needs a FRESH key supplied out of band:
//
//   LSE_API_KEY=... npm run test -- lse.live
//
// The compromised key from the chat transcript is never used, and the key is
// never printed. Skipped (not failed) when no key is present.

const API_KEY = process.env.LSE_API_KEY;
const TIMEFRAMES = new Set(contract.preview.timeframes);

describe.skipIf(!API_KEY)("LSE live contract", () => {
  it("returns daily candle rows that normalise to the canonical bar shape", async () => {
    const url = new URL(contract.calls.preview, contract.baseUrl);
    url.searchParams.set("market", "us_stocks");
    url.searchParams.set("symbol", "AAPL");
    url.searchParams.set("timeframe", "1d");
    url.searchParams.set("data", "candles");

    const res = await safeGet({
      url: url.toString(),
      headers: { "X-API-Key": API_KEY as string },
      timeoutMs: 10_000,
    });

    expect(res.status).toBe(200);
    expect(res.text).not.toContain(API_KEY as string);

    const payload = JSON.parse(res.text) as { columns: string[]; rows: unknown[] };
    for (const column of ["time", "open", "high", "low", "close", "volume"]) {
      expect(payload.columns).toContain(column);
    }
    expect(TIMEFRAMES.has("1d")).toBe(true);

    const { bars } = normaliseOhlcv(payload);
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) {
      expect(Object.keys(bar).sort()).toEqual(["close", "high", "low", "open", "timestamp", "volume"].sort());
      expect(Number.isFinite(bar.open)).toBe(true);
      expect(Number.isFinite(bar.high)).toBe(true);
      expect(Number.isFinite(bar.low)).toBe(true);
      expect(Number.isFinite(bar.close)).toBe(true);
      expect(Number.isFinite(bar.volume)).toBe(true);
      expect(bar.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}/);
      expect(bar.high).toBeGreaterThanOrEqual(bar.low);
    }
  });

  it("returns intraday bars when a recent date window is supplied", async () => {
    const url = new URL(contract.calls.preview, contract.baseUrl);
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 24 * 60 * 60 * 1000);
    const day = (d: Date) => d.toISOString().slice(0, 10);
    url.searchParams.set("market", "us_stocks");
    url.searchParams.set("symbol", "AAPL");
    url.searchParams.set("timeframe", "5m");
    url.searchParams.set("data", "candles");
    url.searchParams.set("from", day(from));
    url.searchParams.set("to", day(to));

    const res = await safeGet({
      url: url.toString(),
      headers: { "X-API-Key": API_KEY as string },
      timeoutMs: 10_000,
    });

    expect(res.status).toBe(200);
    const payload = JSON.parse(res.text) as { rows: unknown[] };
    const { bars } = normaliseOhlcv(payload);
    expect(bars.length).toBeGreaterThan(0);
  });

  it("uses the X-API-Key header: the documented host rejects no key", async () => {
    const url = new URL(contract.calls.preview, contract.baseUrl);
    url.searchParams.set("market", "us_stocks");
    url.searchParams.set("symbol", "AAPL");
    url.searchParams.set("timeframe", "5m");
    const res = await safeGet({ url: url.toString(), timeoutMs: 10_000 });
    expect(res.status).toBe(401);
  });

  it("keeps the preset and the live host in agreement", () => {
    expect(LSE_PRESET.baseUrl).toBe(contract.baseUrl);
    expect(LSE_PRESET.auth.header).toBe(contract.auth.header);
  });
});
