import { describe, expect, it } from "vitest";

import { isRegistryInstrument, seedInstrumentRows } from "./markets";

describe("canonical instrument registry", () => {
  it.each(["SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META"])(
    "resolves liquid US ticker %s",
    (symbol) => {
      const rows = seedInstrumentRows(symbol, "US");
      expect(rows).toHaveLength(1);
      expect(rows[0].market).toBe("US");
      expect(rows[0].symbol).toBe(symbol);
    },
  );

  it("marks core ETFs with their instrument class", () => {
    const [spy] = seedInstrumentRows("SPY", "US");
    expect(spy.securityType).toBe("ETF");
  });

  it("resolves a bare ticker only when the registry has one market for it", () => {
    expect(seedInstrumentRows("SPY")).toHaveLength(1);
    expect(isRegistryInstrument("SPY")).toBe(true);
  });

  it("does not invent an instrument the registry does not ship", () => {
    expect(seedInstrumentRows("NOTAREALTICKER", "US")).toEqual([]);
    expect(isRegistryInstrument("NOTAREALTICKER", "US")).toBe(false);
  });
});
