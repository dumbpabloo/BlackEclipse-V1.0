// ── Registry-backed identity candidates ─────────────────────────────────────
// The shipped instrument registry (`MARKET_SEEDS`) and the JDdS vault are ONE
// universe. A liquid instrument the provider serves must not resolve in the
// scraper and fail in identity resolution just because the vault has not been
// seeded yet.
//
// Kept in a leaf module so `data-bridge.ts` stays under its size budget: the
// bridge owns the decision, this module owns the registry merge and the
// identity-only snapshot shape.

import type {
  IdentityFailure,
  InstrumentIdentity,
  InstrumentRow,
} from "@/lib/instrument-identity";
import { resolveMarketId } from "@/lib/markets";
import { coverageFor, isCovered } from "@/lib/harness/coverage";
import { isRegistryInstrument, seedInstrumentRows } from "@/lib/scraper/markets";
import type { DataBridgeResult } from "@/lib/harness/data-bridge/data-bridge-types";

/** A vault/registry candidate row, plus the venue label the vault carries. */
export interface ResolutionCandidate extends InstrumentRow {
  exchange?: string | null;
}

/**
 * Append the registry rows for `symbol` that the vault candidates do not
 * already contain, keyed by `(market, symbol)`. The caller still runs the ONE
 * `resolveInstrument` decision over the merged set.
 */
export function withRegistryCandidates(
  symbol: string,
  rawMarket: unknown,
  candidates: ResolutionCandidate[],
): ResolutionCandidate[] {
  const raw = typeof rawMarket === "string" && rawMarket.trim() ? rawMarket.trim() : "";
  const registryMarket = raw ? resolveMarketId(raw) : null;
  const merged = [...candidates];
  const seen = new Set(merged.map((c) => `${c.market}:${c.symbol}`));
  for (const row of seedInstrumentRows(symbol, registryMarket)) {
    const key = `${row.market}:${row.symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      symbol: row.symbol,
      name: row.name,
      securityType: row.securityType ?? null,
      assetClass: row.assetClass ?? null,
      market: row.market,
      exchange: null,
    });
  }
  return merged;
}

/**
 * Build a best-effort statement identity when the vault has NO row but the
 * market is known and covered. Statements resolve through the provider chain
 * with the vault as a CACHE, so a vault miss is not a hard failure. Returns
 * null for a genuinely unresolvable request (unknown venue, ambiguous bare
 * ticker, uncovered venue) so the honest identity failure still stands.
 */
export function statementIdentityFallback(
  symbol: string,
  rawMarket: unknown,
  failure: IdentityFailure,
): InstrumentIdentity | null {
  // Only the "not in the vault" reason is recoverable here; a not_covered venue,
  // an unknown market or an ambiguous bare ticker must stay an identity failure.
  if (failure.reason !== "not_found") return null;
  const market = resolveMarketId(
    typeof rawMarket === "string" && rawMarket.trim() ? rawMarket.trim() : "",
  );
  if (!market) return null;
  if (!isCovered(market, "equity")) return null;
  const entry = coverageFor(market);
  if (!entry) return null;
  return {
    market,
    symbol: symbol.trim().toUpperCase(),
    currency: entry.currency || "USD",
    assetClass: "equity",
    securityType: null,
    name: null,
  };
}

/** True when the resolved identity belongs to the shipped registry. */
export function isRegistryIdentity(identity: InstrumentIdentity): boolean {
  return isRegistryInstrument(identity.symbol, identity.market);
}

/**
 * An identity-only `market_snapshot` answer: the instrument is known but the
 * vault has no row/price and no live quote answered. That is still enough to
 * fetch history through the provider chain (the vault is a cache, not a
 * precondition), so it must not be reported as SYMBOL_NOT_FOUND.
 */
export function registryIdentitySnapshot(identity: InstrumentIdentity): DataBridgeResult {
  return {
    status: "OK",
    symbol: identity.symbol,
    name: identity.name ?? null,
    sector: null,
    industry: null,
    securityType: identity.securityType ?? null,
    assetClass: identity.assetClass ?? null,
    country: identity.market,
    market: identity.market,
    exchange: identity.exchange ?? null,
    mic: identity.mic ?? null,
    currency: identity.currency,
    instrumentId: `${identity.market}:${identity.symbol}`,
    priceSource: null,
    updatedAt: null,
    observationTime: null,
    observationSource: "unknown",
    price: null,
    profileSource: "none",
    served: "identity",
    identityOnly: true,
  };
}
