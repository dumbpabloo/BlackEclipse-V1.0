"""Direct read-only Polymarket public data client & agent tools.

Reads market metadata from Polymarket's public Gamma API and orderbooks from
the public CLOB API directly. Strictly read-only: never places live orders,
never handles wallets or private keys, and never fabricates prices.
"""

from __future__ import annotations

import json
import math
from typing import Any, Awaitable, Callable, Optional

GAMMA_MARKETS_URL = "https://gamma-api.polymarket.com/markets"
CLOB_BOOK_URL = "https://clob.polymarket.com/book"

HttpGet = Callable[[str, dict[str, Any]], Awaitable[Any]]


def _parse_json_list(raw: Any) -> list[Any]:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return parsed
        except ValueError:
            return []
    return []


def _safe_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def parse_market(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize a Gamma API market object into a canonical record."""
    outcomes = [str(o) for o in _parse_json_list(raw.get("outcomes"))]
    token_ids = [str(t) for t in _parse_json_list(raw.get("clobTokenIds"))]
    raw_prices = _parse_json_list(raw.get("outcomePrices"))

    pairs: list[dict[str, Any]] = []
    for idx, label in enumerate(outcomes):
        token_id = token_ids[idx] if idx < len(token_ids) else ""
        price = _safe_float(raw_prices[idx]) if idx < len(raw_prices) else None
        pairs.append({
            "outcome": label,
            "tokenId": token_id,
            "price": price,
        })

    closed = bool(raw.get("closed"))
    # Gamma signals resolution via `umaResolutionStatus == "resolved"` or
    # `closed=True` with binary settled outcome prices (1 / 0).
    uma_status = str(raw.get("umaResolutionStatus") or "").strip().lower()
    resolved = bool(raw.get("resolved")) or uma_status == "resolved"
    winning_outcome: Optional[str] = None
    if closed or resolved:
        winners = [p for p in pairs if p["price"] is not None and p["price"] >= 0.999]
        losers = [p for p in pairs if p["price"] is not None and p["price"] <= 0.001]
        if len(winners) == 1 and len(winners) + len(losers) == len(pairs) and pairs:
            resolved = True
            winning_outcome = winners[0]["outcome"]

    slug = str(raw.get("slug") or "").strip()
    condition_id = str(raw.get("conditionId") or "").strip()
    source_url = (
        f"{GAMMA_MARKETS_URL}?slug={slug}"
        if slug
        else (f"{GAMMA_MARKETS_URL}?conditionId={condition_id}" if condition_id else GAMMA_MARKETS_URL)
    )
    return {
        "market": "polymarket",
        "slug": slug,
        "conditionId": condition_id,
        "question": str(raw.get("question") or "").strip(),
        "active": bool(raw.get("active", not closed)),
        "closed": closed,
        "resolved": resolved,
        "winningOutcome": winning_outcome,
        "endDate": raw.get("endDate") or raw.get("endDateIso"),
        "volume": _safe_float(raw.get("volumeNum") or raw.get("volume")),
        "liquidity": _safe_float(raw.get("liquidityNum") or raw.get("liquidity")),
        "outcomes": pairs,
        "sourceUrl": source_url,
        "readOnly": True,
    }


def parse_orderbook(raw: dict[str, Any], *, token_id: str = "") -> dict[str, Any]:
    """Normalize a CLOB orderbook payload without fabricating missing levels."""
    bids: list[dict[str, float]] = []
    asks: list[dict[str, float]] = []
    for side_key, dest in (("bids", bids), ("asks", asks)):
        for entry in raw.get(side_key) or []:
            if not isinstance(entry, dict):
                continue
            px = _safe_float(entry.get("price"))
            sz = _safe_float(entry.get("size"))
            if px is not None and sz is not None and px >= 0 and sz >= 0:
                dest.append({"price": px, "size": sz})
    bids.sort(key=lambda item: item["price"], reverse=True)
    asks.sort(key=lambda item: item["price"])
    best_bid = bids[0]["price"] if bids else None
    best_ask = asks[0]["price"] if asks else None
    mid: Optional[float] = None
    spread: Optional[float] = None
    if best_bid is not None and best_ask is not None:
        mid = round((best_bid + best_ask) / 2.0, 6)
        spread = round(best_ask - best_bid, 6)
    return {
        "market": "polymarket",
        "tokenId": token_id or str(raw.get("asset_id") or ""),
        "bestBid": best_bid,
        "bestAsk": best_ask,
        "mid": mid,
        "spread": spread,
        "bids": bids[:20],
        "asks": asks[:20],
        "timestamp": raw.get("timestamp"),
        "available": best_bid is not None or best_ask is not None,
        "readOnly": True,
    }


async def _default_http_get(url: str, params: dict[str, Any]) -> Any:
    import httpx

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(url, params=params)
        resp.raise_for_status()
        return resp.json()


class PolymarketClient:
    """Read-only client for Polymarket Gamma and CLOB public APIs."""

    def __init__(self, *, http_get: Optional[HttpGet] = None) -> None:
        self._http_get = http_get or _default_http_get

    async def search_markets(
        self,
        query: str = "",
        *,
        limit: int = 10,
        active_only: bool = True,
    ) -> list[dict[str, Any]]:
        capped = max(1, min(int(limit), 50))
        params: dict[str, Any] = {"limit": capped}
        if active_only:
            params["closed"] = "false"
        if query and query.strip():
            params["slug_contains"] = query.strip().lower().replace(" ", "-")
        raw = await self._http_get(GAMMA_MARKETS_URL, params)
        rows = raw if isinstance(raw, list) else (raw.get("data") if isinstance(raw, dict) else [])
        return [parse_market(item) for item in (rows or []) if isinstance(item, dict)][:capped]

    async def get_market(
        self,
        *,
        slug: Optional[str] = None,
        condition_id: Optional[str] = None,
        token_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        params: dict[str, Any] = {}
        if slug and slug.strip():
            params["slug"] = slug.strip()
        elif condition_id and condition_id.strip():
            params["conditionId"] = condition_id.strip()
        elif token_id and token_id.strip():
            params["clob_token_ids"] = token_id.strip()
        else:
            raise ValueError("one of slug, condition_id, or token_id is required")
        raw = await self._http_get(GAMMA_MARKETS_URL, params)
        rows = raw if isinstance(raw, list) else ([raw] if isinstance(raw, dict) else [])
        for item in rows:
            if isinstance(item, dict):
                return parse_market(item)
        return None

    async def get_orderbook(self, token_id: str) -> dict[str, Any]:
        tid = str(token_id or "").strip()
        if not tid:
            raise ValueError("token_id is required")
        raw = await self._http_get(CLOB_BOOK_URL, {"token_id": tid})
        if not isinstance(raw, dict):
            return parse_orderbook({}, token_id=tid)
        return parse_orderbook(raw, token_id=tid)

    async def resolve_outcome_settlement(
        self,
        *,
        slug: Optional[str] = None,
        condition_id: Optional[str] = None,
        token_id: Optional[str] = None,
        outcome: Optional[str] = None,
    ) -> dict[str, Any]:
        """Check whether a prediction market has resolved and return 1.0/0.0 payout."""
        market = await self.get_market(
            slug=slug, condition_id=condition_id, token_id=token_id
        )
        if market is None:
            return {"found": False, "resolved": False, "resolvedPrice": None}
        if not market["resolved"]:
            return {
                "found": True,
                "resolved": False,
                "resolvedPrice": None,
                "slug": market["slug"],
                "sourceUrl": market["sourceUrl"],
            }
        target_token = str(token_id or "").strip()
        target_outcome = str(outcome or "").strip().lower()
        matched_outcome: Optional[str] = None
        for entry in market["outcomes"]:
            if target_token and entry["tokenId"] == target_token:
                matched_outcome = entry["outcome"]
                break
            if target_outcome and entry["outcome"].strip().lower() == target_outcome:
                matched_outcome = entry["outcome"]
                break
        if matched_outcome is None:
            return {
                "found": True,
                "resolved": True,
                "resolvedPrice": None,
                "winningOutcome": market["winningOutcome"],
                "sourceUrl": market["sourceUrl"],
                "error": "OUTCOME_NOT_MATCHED",
            }
        won = (
            market["winningOutcome"] is not None
            and matched_outcome.strip().lower() == market["winningOutcome"].strip().lower()
        )
        return {
            "found": True,
            "resolved": True,
            "outcome": matched_outcome,
            "winningOutcome": market["winningOutcome"],
            "resolvedPrice": 1.0 if won else 0.0,
            "slug": market["slug"],
            "sourceUrl": market["sourceUrl"],
        }


# ── Agent-facing read-only tools ─────────────────────────────────────────────
_CLIENT = PolymarketClient()


async def polymarket_search_markets(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        rows = await _CLIENT.search_markets(
            query=str(args.get("query") or ""),
            limit=int(args.get("limit", 10)),
            active_only=bool(args.get("active_only", True)),
        )
        return (
            f"Found {len(rows)} Polymarket market(s) (read-only public data).",
            {"markets": rows, "count": len(rows), "readOnly": True},
        )
    except Exception as exc:  # noqa: BLE001
        return f"Polymarket search unavailable: {exc}", {
            "available": False,
            "error": str(exc),
        }


async def polymarket_get_market(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        market = await _CLIENT.get_market(
            slug=args.get("slug"),
            condition_id=args.get("condition_id") or args.get("conditionId"),
            token_id=args.get("token_id") or args.get("tokenId"),
        )
        if market is None:
            return "Polymarket market not found (UNAVAILABLE).", {"available": False, "market": None}
        return (
            f"Polymarket '{market['question']}' ({len(market['outcomes'])} outcomes, "
            f"resolved={market['resolved']}).",
            {"available": True, "market": market},
        )
    except Exception as exc:  # noqa: BLE001
        return f"Polymarket market lookup unavailable: {exc}", {
            "available": False,
            "error": str(exc),
        }


async def polymarket_get_orderbook(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        book = await _CLIENT.get_orderbook(str(args.get("token_id") or args.get("tokenId") or ""))
        if not book["available"]:
            return f"Orderbook for token {book['tokenId']} is empty (UNAVAILABLE).", book
        return (
            f"Polymarket CLOB token {book['tokenId']}: bid={book['bestBid']}, "
            f"ask={book['bestAsk']}, mid={book['mid']}.",
            book,
        )
    except Exception as exc:  # noqa: BLE001
        return f"Polymarket orderbook unavailable: {exc}", {
            "available": False,
            "error": str(exc),
        }


def register_polymarket_tools(registry: Any) -> None:
    from ..tools import ToolDefinition

    registry.register(ToolDefinition(
        name="polymarket_search_markets",
        description="Search public Polymarket prediction markets (read-only Gamma API).",
        input_schema={
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                "active_only": {"type": "boolean"},
            },
        },
        handler=polymarket_search_markets,
        permission="read",
        risk="none",
        tags=("market", "polymarket", "prediction"),
        domain="market",
    ))
    registry.register(ToolDefinition(
        name="polymarket_get_market",
        description="Resolve a Polymarket prediction market by slug, condition_id, or token_id "
                    "to get outcomes, clobTokenIds, prices, and resolution status (read-only).",
        input_schema={
            "type": "object",
            "properties": {
                "slug": {"type": "string"},
                "condition_id": {"type": "string"},
                "token_id": {"type": "string"},
            },
        },
        handler=polymarket_get_market,
        permission="read",
        risk="none",
        tags=("market", "polymarket", "prediction"),
        domain="market",
    ))
    registry.register(ToolDefinition(
        name="polymarket_get_orderbook",
        description="Read the public Polymarket CLOB orderbook (best bid, ask, mid) for an outcome token_id.",
        input_schema={
            "type": "object",
            "properties": {"token_id": {"type": "string"}},
            "required": ["token_id"],
        },
        handler=polymarket_get_orderbook,
        permission="read",
        risk="none",
        tags=("market", "polymarket", "orderbook"),
        domain="market",
    ))


POLYMARKET_TOOLS = (
    "polymarket_search_markets",
    "polymarket_get_market",
    "polymarket_get_orderbook",
)

__all__ = [
    "CLOB_BOOK_URL",
    "GAMMA_MARKETS_URL",
    "POLYMARKET_TOOLS",
    "PolymarketClient",
    "parse_market",
    "parse_orderbook",
    "polymarket_get_market",
    "polymarket_get_orderbook",
    "polymarket_search_markets",
    "register_polymarket_tools",
]
