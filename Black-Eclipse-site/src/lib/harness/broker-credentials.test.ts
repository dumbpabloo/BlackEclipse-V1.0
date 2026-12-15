import { describe, expect, it } from "vitest";
import {
  BROKER_CREDENTIAL_SPECS,
  buildCredentialValue,
  credentialSpec,
  isBridgeKind,
  isPaperKind,
} from "./broker-credentials";

describe("broker credential specs", () => {
  it("maps every credential broker to the adapter's documented string shape", () => {
    expect(credentialSpec("alpaca")?.join).toBe("colon");
    expect(credentialSpec("okx")?.fields.map((f) => f.key)).toEqual([
      "key",
      "secret",
      "passphrase",
    ]);
    expect(credentialSpec("bitstamp")?.fields.map((f) => f.key)).toEqual([
      "key",
      "secret",
      "customerId",
    ]);
    expect(credentialSpec("deribit")?.fields.map((f) => f.key)).toEqual([
      "clientId",
      "secret",
    ]);
    expect(credentialSpec("dhan")?.join).toBe("raw");
    expect(credentialSpec("mt5")).toBeNull();
    expect(credentialSpec("webull")).toBeNull();
    expect(isBridgeKind("cqg")).toBe(true);
    expect(isBridgeKind("rithmic")).toBe(true);
    expect(isBridgeKind("mt4_bridge")).toBe(true);
    expect(isPaperKind("moomoo")).toBe(true);
    expect(isPaperKind("moomoo_live")).toBe(false);
    expect(BROKER_CREDENTIAL_SPECS.ibkr.target).toBe("credentialRef");
    expect(BROKER_CREDENTIAL_SPECS.cqg.target).toBe("bridgeSecretRef");
  });

  it("builds the colon-joined values adapters parse", () => {
    const al = credentialSpec("alpaca")!;
    expect(buildCredentialValue(al, { key: "K", secret: "S" })).toBe("K:S");
    const okx = credentialSpec("okx")!;
    expect(buildCredentialValue(okx, { key: "K", secret: "S", passphrase: "P" })).toBe("K:S:P");
    expect(buildCredentialValue(al, {})).toBeNull();
    expect(() => buildCredentialValue(al, { key: "K" })).toThrow(/API secret/);
  });

  it("keeps raw single-token credentials unchanged", () => {
    const token = credentialSpec("oanda")!;
    expect(buildCredentialValue(token, { token: "abc:def" })).toBe("abc:def");
  });
});
