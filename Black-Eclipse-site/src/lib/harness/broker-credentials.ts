// ── Direct broker credential entry (UI metadata) ────────────────────────────
// Every REST/bridge broker adapter already reads a `credentialRef` (or
// `bridgeSecretRef`) naming an env var or a `secret://` reference. The forms let
// users type the broker's own credential fields; the values are combined into
// the single string the adapter documents (`KEY:SECRET`, `KEY:SECRET:PASSPHRASE`,
// a bearer token, …), stored encrypted in the local JDDS vault under
// `secret://vault/broker_<connectionId>`, and referenced by name only.

export interface CredentialFieldSpec {
  key: string;
  label: string;
  placeholder?: string;
}

export interface BrokerCredentialSpec {
  /** How multiple fields combine into the value the adapter expects. */
  join: "raw" | "colon";
  fields: CredentialFieldSpec[];
  hint?: string;
  /** Config key that receives the `secret://vault/…` reference. */
  target: "credentialRef" | "bridgeSecretRef";
}

export const BRIDGE_KINDS = ["mt4_bridge", "cqg", "rithmic"] as const;
export const PAPER_KINDS = ["webull", "moomoo"] as const;

export function isBridgeKind(kind: string): boolean {
  return (BRIDGE_KINDS as readonly string[]).includes(kind);
}

export function isPaperKind(kind: string): boolean {
  return (PAPER_KINDS as readonly string[]).includes(kind);
}

const PAIR = (keyLabel = "API key", secretLabel = "API secret"): BrokerCredentialSpec => ({
  join: "colon",
  target: "credentialRef",
  fields: [
    { key: "key", label: keyLabel },
    { key: "secret", label: secretLabel },
  ],
});

const TRIPLE = (
  keyLabel = "API key",
  secretLabel = "API secret",
  passLabel = "API passphrase",
): BrokerCredentialSpec => ({
  join: "colon",
  target: "credentialRef",
  fields: [
    { key: "key", label: keyLabel },
    { key: "secret", label: secretLabel },
    { key: "passphrase", label: passLabel },
  ],
});

const SINGLE = (label: string, placeholder?: string): BrokerCredentialSpec => ({
  join: "raw",
  target: "credentialRef",
  fields: [{ key: "token", label, placeholder }],
});

const BRIDGE_TOKEN: BrokerCredentialSpec = {
  join: "raw",
  target: "bridgeSecretRef",
  fields: [{ key: "token", label: "Bridge bearer token (optional)" }],
  hint: "Only needed when the local bridge requires Authorization: Bearer.",
};

export const BROKER_CREDENTIAL_SPECS: Record<string, BrokerCredentialSpec> = {
  alpaca: PAIR("API key ID", "API secret"),
  binance: PAIR(),
  mexc: PAIR(),
  bitfinex: PAIR(),
  bybit: PAIR(),
  cryptocom: PAIR(),
  coincheck: PAIR(),
  gateio: PAIR(),
  kraken: PAIR("API key", "Private key / secret"),
  bitget: TRIPLE(),
  coinbase: TRIPLE("API key", "API secret", "Passphrase"),
  kucoin: { ...TRIPLE(), hint: "Key version 3 keys sign the passphrase; version 2 is the default." },
  okx: TRIPLE(),
  ccxt: {
    ...TRIPLE("API key (optional for public quotes)", "API secret", "Passphrase (venue-specific)"),
    hint: "Leave blank for keyless public quotes/symbol info. For private reads, enter API key + secret (and passphrase only on venues like OKX/KuCoin/Bitget).",
  },
  bitstamp: {
    join: "colon",
    target: "credentialRef",
    fields: [
      { key: "key", label: "API key" },
      { key: "secret", label: "API secret" },
      { key: "customerId", label: "Customer ID" },
    ],
  },
  deribit: {
    join: "colon",
    target: "credentialRef",
    fields: [
      { key: "clientId", label: "Client ID" },
      { key: "secret", label: "Client secret" },
    ],
  },
  zerodha: {
    join: "colon",
    target: "credentialRef",
    fields: [
      { key: "key", label: "API key" },
      { key: "secret", label: "Access token" },
    ],
  },
  fyers: {
    join: "colon",
    target: "credentialRef",
    fields: [
      { key: "key", label: "App ID" },
      { key: "secret", label: "Access token" },
    ],
  },
  trading212: SINGLE("API key"),
  tradier: SINGLE("Access token"),
  schwab: {
    ...SINGLE("OAuth access token"),
    hint: "Schwab access tokens expire after 30 minutes; refresh them outside Eclipse.",
  },
  tastytrade: {
    ...SINGLE("OAuth access token"),
    hint: "OAuth2 Bearer token; the legacy username/password login is retired.",
  },
  oanda: SINGLE("v20 bearer token"),
  dhan: SINGLE("24h access token"),
  upstox: SINGLE("OAuth access token"),
  ibkr: SINGLE("Gateway session cookie", "SESSION=... or JSON {\"cookie\":\"...\"}"),
  moomoo_live: SINGLE("Trade-unlock password (optional)"),
  mt4_bridge: BRIDGE_TOKEN,
  cqg: BRIDGE_TOKEN,
  rithmic: BRIDGE_TOKEN,
};

export function credentialSpec(kind: string): BrokerCredentialSpec | null {
  return BROKER_CREDENTIAL_SPECS[kind] ?? null;
}

/** Combine entered fields into the adapter's credential string, or null if empty. */
export function buildCredentialValue(
  spec: BrokerCredentialSpec,
  parts: Record<string, string>,
): string | null {
  const values = spec.fields.map((field) => String(parts[field.key] ?? "").trim());
  if (!values.some(Boolean)) return null;
  const missing = spec.fields.filter((_, index) => !values[index]);
  if (missing.length > 0) {
    throw new Error(
      `Enter all credential fields: ${missing.map((field) => field.label).join(", ")}.`,
    );
  }
  return spec.join === "raw" ? values[0] : values.join(":");
}
