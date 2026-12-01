import { describe, it, expect } from "vitest";
import { stripExchangeSuffix } from "./utils";

describe("stripExchangeSuffix", () => {
  it("strips the common Yahoo suffixes", () => {
    expect(stripExchangeSuffix("RELIANCE.NS")).toBe("RELIANCE");
    expect(stripExchangeSuffix("OGDC.PSX")).toBe("OGDC");
    expect(stripExchangeSuffix("SYS.KA")).toBe("SYS");
    expect(stripExchangeSuffix("0001.HK")).toBe("0001");
    expect(stripExchangeSuffix("7203.T")).toBe("7203");
    expect(stripExchangeSuffix("CSPX.L")).toBe("CSPX");
  });

  it("is case-insensitive and normalizes to uppercase", () => {
    expect(stripExchangeSuffix("aapl.us")).toBe("AAPL");
  });

  it("prefers the longest suffix (SW must not be read as W)", () => {
    expect(stripExchangeSuffix("NESN.SW")).toBe("NESN");
    expect(stripExchangeSuffix("ASML.AS")).toBe("ASML");
  });

  it("leaves bare symbols alone", () => {
    expect(stripExchangeSuffix("AAPL")).toBe("AAPL");
    // A symbol that merely ends in letters must not be truncated.
    expect(stripExchangeSuffix("ATCO")).toBe("ATCO");
  });
});
