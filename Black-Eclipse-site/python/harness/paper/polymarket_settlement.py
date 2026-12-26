"""Automatic paper-trading settlement for resolved Polymarket positions.

Scans open `market='polymarket'` positions on the local `PaperLedger`, checks
resolution status via the read-only `PolymarketClient`, and settles winning
outcomes at `1.0` and losing outcomes at `0.0` with an immutable settlement row.
Unresolved markets are cooled down so background sweeps never hammer the API.
"""

from __future__ import annotations

import time
from typing import Any, Optional

from ..market.polymarket import PolymarketClient
from .store import PaperLedger

_RECHECK_AFTER: dict[tuple[str, str, str], float] = {}


def reset_settlement_cooldowns() -> None:
    _RECHECK_AFTER.clear()


def _base_slug(symbol: str, outcome: str) -> str:
    sym = str(symbol or "").strip()
    out = str(outcome or "").strip()
    if out and sym.upper().endswith(":" + out.upper()):
        return sym[: -(len(out) + 1)]
    return sym


async def settle_resolved_polymarket_positions(
    ledger: PaperLedger,
    client: Optional[PolymarketClient] = None,
    *,
    account_id: Optional[str] = None,
    cooldown_seconds: float = 300.0,
    now: Optional[float] = None,
) -> dict[str, Any]:
    """Check open Polymarket paper positions and settle any resolved markets."""
    pm = client or PolymarketClient()
    ts = time.time() if now is None else float(now)
    positions = ledger.list_open_positions(market="polymarket", account_id=account_id)
    settled: list[dict[str, Any]] = []
    skipped_cooldown = 0
    unresolved = 0
    errors: list[dict[str, Any]] = []

    for pos in positions:
        sym = pos["symbol"]
        token_id = pos.get("tokenId") or ""
        outcome = pos.get("outcome") or ""
        key = (sym, token_id, outcome)
        if _RECHECK_AFTER.get(key, 0.0) > ts:
            skipped_cooldown += 1
            continue
        slug = _base_slug(sym, outcome)
        try:
            verdict = await pm.resolve_outcome_settlement(
                slug=slug if not slug.startswith("0x") else None,
                condition_id=slug if slug.startswith("0x") else None,
                token_id=token_id or None,
                outcome=outcome or None,
            )
        except Exception as exc:  # noqa: BLE001
            _RECHECK_AFTER[key] = ts + max(30.0, cooldown_seconds)
            errors.append({"accountId": pos["accountId"], "symbol": sym, "error": str(exc)})
            continue

        if not verdict.get("resolved") or verdict.get("resolvedPrice") is None:
            _RECHECK_AFTER[key] = ts + max(30.0, cooldown_seconds)
            unresolved += 1
            continue

        record = ledger.settle_position(
            pos["accountId"],
            symbol=sym,
            resolved_price=float(verdict["resolvedPrice"]),
            source_url=str(verdict.get("sourceUrl") or ""),
        )
        _RECHECK_AFTER.pop(key, None)
        settled.append(record)

    return {
        "checked": len(positions),
        "settled": settled,
        "settledCount": len(settled),
        "unresolved": unresolved,
        "skippedCooldown": skipped_cooldown,
        "errors": errors,
        "mode": "paper",
        "simulation": True,
    }


__all__ = ["reset_settlement_cooldowns", "settle_resolved_polymarket_positions"]
