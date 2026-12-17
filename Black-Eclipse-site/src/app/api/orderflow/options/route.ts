import { NextResponse } from "next/server";
import {
  baseSymbol,
  normalizeCboeOptions,
  normalizeDeribitOptions,
  optionsSourceForSymbol,
  unavailableOptions,
} from "@/lib/orderflow/options-free";

export const dynamic = "force-dynamic";

// GET /api/orderflow/options?symbol=BTC|AAPL
// Free, no-key options chain + flow:
//   crypto  → Deribit public REST (book summary + last option trades)
//   equities→ CBOE public delayed-quotes CDN (chain + Greeks; delayed)
// Always returns an explicit unavailable payload with a reason on failure.

const TIMEOUT_MS = 10_000;
const CDN_HEADERS = {
  accept: "application/json, text/plain, */*",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  "accept-language": "en-US,en;q=0.9",
  referer: "https://www.cboe.com/",
};

async function fetchJson(url: string, headers: Record<string, string> = { accept: "application/json", "user-agent": "BlackEclipse/1.0" }): Promise<unknown> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
  const market = (searchParams.get("market") ?? "").trim().toUpperCase();
  const base = baseSymbol(symbol);
  if (!base) {
    return NextResponse.json(unavailableOptions("none", symbol, "symbol is required"));
  }
  const source = market === "CRYPTO" ? "deribit" : optionsSourceForSymbol(symbol);

  if (source === "deribit") {
    try {
      const currency = base;
      const [book, trades] = await Promise.all([
        fetchJson(`https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${encodeURIComponent(currency)}&kind=option`),
        fetchJson(`https://www.deribit.com/api/v2/public/get_last_trades_by_currency?currency=${encodeURIComponent(currency)}&kind=option&count=100`).catch(() => null),
      ]);
      const bookResult = book && typeof book === "object" ? (book as { result?: unknown }).result : null;
      const tradesResult = trades && typeof trades === "object" ? (trades as { result?: unknown }).result : null;
      const payload = normalizeDeribitOptions({ bookSummary: bookResult, trades: tradesResult, currency });
      return NextResponse.json(payload);
    } catch (err) {
      return NextResponse.json(unavailableOptions(
        "deribit-public", symbol,
        `Deribit public options unavailable${err instanceof Error ? ` (${err.message})` : ""}`
      ));
    }
  }

  try {
    const json = await fetchJson(`https://cdn.cboe.com/api/global/delayed_quotes/options/${encodeURIComponent(base)}.json`, CDN_HEADERS);
    const payload = normalizeCboeOptions(json, symbol);
    return NextResponse.json(payload);
  } catch (err) {
    return NextResponse.json(unavailableOptions(
      "cboe-delayed", symbol,
      `CBOE delayed options unavailable${err instanceof Error ? ` (${err.message})` : ""}`
    ));
  }
}
