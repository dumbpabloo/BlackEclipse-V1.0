import { NextResponse } from "next/server";
import {
  coinbaseProduct,
  normalizeCoinbaseL3Book,
  unavailableL3,
} from "@/lib/orderflow/l3-book";

export const dynamic = "force-dynamic";

// GET /api/orderflow/l3?symbol=BTC
// Free per-order (L3 / MBO-style) book snapshot from Coinbase Exchange's public
// REST level-3 endpoint. Returns individual resting orders `[price, size,
// order_id]` and explicit unavailable payloads for unlisted products.

const TIMEOUT_MS = 10_000;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
  const product = coinbaseProduct(symbol);
  if (!product) {
    return NextResponse.json(unavailableL3("", "symbol is required"));
  }
  try {
    const res = await fetch(
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/book?level=3`,
      {
        headers: { accept: "application/json", "user-agent": "BlackEclipse/1.0" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      }
    );
    if (!res.ok) {
      return NextResponse.json(unavailableL3(product, `Coinbase L3 returned HTTP ${res.status} for ${product}`));
    }
    const json = await res.json();
    return NextResponse.json(normalizeCoinbaseL3Book(json, product));
  } catch (err) {
    return NextResponse.json(unavailableL3(
      product,
      `Coinbase L3 unavailable${err instanceof Error ? ` (${err.message})` : ""}`
    ));
  }
}
