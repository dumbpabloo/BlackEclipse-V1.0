import { describe, expect, it } from "vitest";
import contract from "./fixtures/lse-api-contract.json";
import { normaliseOhlcv, OhlcvShapeError, toIsoTimestamp } from "./ohlcv";

function lsePreview(): unknown {
  return {
    market: "us_stocks",
    symbol: "AAPL",
    timeframe: "5m",
    data: "candles",
    columns: contract.preview.columns,
    rows: [
      contract.preview.sampleRow,
      { time: "2026-10-22 23:15:00", open: 348.26, high: 348.4, low: 348.1, close: 348.3, volume: 512, trades: 19 },
    ],
  };
}

describe("normaliseOhlcv", () => {
  it("turns the documented LSE preview into canonical bars", () => {
    const { bars, extraColumns } = normaliseOhlcv(lsePreview());
    expect(bars).toHaveLength(2);
    for (const bar of bars) {
      expect(Object.keys(bar).sort()).toEqual(["close", "high", "low", "open", "volume", "timestamp"].sort());
      expect(Number.isFinite(bar.open)).toBe(true);
      expect(Number.isFinite(bar.close)).toBe(true);
      expect(Number.isFinite(bar.volume)).toBe(true);
    }
    expect(bars[0]).toEqual({
      timestamp: "2026-10-22T23:10:00.000Z",
      open: 348.34,
      high: 348.35,
      low: 348.155,
      close: 348.26,
      volume: 873,
    });
    expect(extraColumns).toContain("trades");
  });

  it("accepts columnar rows aligned to columns", () => {
    const payload = {
      columns: ["time", "open", "high", "low", "close", "volume"],
      rows: [["2026-10-01", 1, 2, 0.5, 1.5, 100]],
    };
    const { bars } = normaliseOhlcv(payload);
    expect(bars[0]).toEqual({ timestamp: "2026-10-01", open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 });
  });

  it("refuses a tick/order-book schema instead of passing it through", () => {
    const tick = {
      columns: ["time", "price", "size", "kind"],
      rows: [{ time: "2026-10-22 23:10:00", price: 348.3, size: 100, kind: "trade" }],
    };
    expect(() => normaliseOhlcv(tick)).toThrow(OhlcvShapeError);
    try {
      normaliseOhlcv(tick);
    } catch (err) {
      expect((err as OhlcvShapeError).code).toBe("NOT_OHLCV");
      expect((err as Error).message).toMatch(/not OHLCV/i);
    }
  });

  it("refuses a quote schema", () => {
    const quotes = {
      columns: ["time", "bid_price", "ask_price", "bid_size", "ask_size"],
      rows: [{ time: "2026-10-22 23:10:00", bid_price: 1, ask_price: 1.1, bid_size: 10, ask_size: 10 }],
    };
    expect(() => normaliseOhlcv(quotes)).toThrow(/not OHLCV/i);
  });

  it("refuses a payload with no declared columns at all", () => {
    expect(() => normaliseOhlcv({ open: 1, high: 2, low: 1, close: 2, volume: 3 })).toThrow(/not OHLCV/i);
  });

  it("reports an empty payload honestly", () => {
    try {
      normaliseOhlcv({ columns: contract.preview.columns, rows: [] });
      throw new Error("expected a refusal");
    } catch (err) {
      expect((err as OhlcvShapeError).code).toBe("EMPTY");
    }
  });

  it("rejects a row that cannot become a complete bar", () => {
    const payload = {
      columns: contract.preview.columns,
      rows: [{ time: "2026-10-22 23:10:00", open: 1, high: 2, low: 1, close: null, volume: 3 }],
    };
    try {
      normaliseOhlcv(payload);
      throw new Error("expected a refusal");
    } catch (err) {
      expect((err as OhlcvShapeError).code).toBe("BAD_ROW");
    }
  });
});

describe("toIsoTimestamp", () => {
  it("normalises the documented space-separated UTC time", () => {
    expect(toIsoTimestamp("2026-10-22 23:10:00")).toBe("2026-10-22T23:10:00.000Z");
  });

  it("keeps a bare session date as a date", () => {
    expect(toIsoTimestamp("2026-10-01")).toBe("2026-10-01");
  });

  it("accepts an existing ISO string", () => {
    expect(toIsoTimestamp("2026-10-22T23:10:00Z")).toBe("2026-10-22T23:10:00.000Z");
  });

  it("refuses unparseable values", () => {
    expect(toIsoTimestamp("not a time")).toBeNull();
    expect(toIsoTimestamp("")).toBeNull();
  });
});
