"""MEXC spot adapter (Binance-compatible v3 API).

MEXC's Spot v3 API mirrors Binance: the same `/api/v3/*` paths, the same
query-string HMAC-SHA256 signature, and the same `orderId` / `clientOrderId`
fields. It differs only in the base host (`api.mexc.com`) and the API-key header
(`X-MEXC-APIKEY`), so this adapter is a thin subclass of `BinanceAdapter` rather
than a second signing implementation.

Declared limits:

  * Spot only; `positions()` are non-zero balances, exactly like Binance.
  * MEXC spot does **not** support an attached stop-loss/take-profit or a
    `STOP_LOSS_LIMIT` entry, so a `stop` intent is refused with
    `STOP_UNSUPPORTED` instead of being sent as an order the venue would reject.
  * Ownership is the `newClientOrderId` tag (`eclipse-<magic>-…`).
  * No websocket stream.
"""

from __future__ import annotations

from typing import Any, Optional

from ..model import KIND_MEXC
from .binance import BinanceAdapter

_STOP_REASON = (
    "MEXC spot has no attached stop/target and no stop-loss-limit entry; "
    "submit the entry, then place a separate order"
)


class MexcAdapter(BinanceAdapter):
    kind = KIND_MEXC
    api_key_header = "X-MEXC-APIKEY"
    code_prefix = "MEXC"
    venue = "MEXC"
    default_base = "https://api.mexc.com"

    def _stop_refusal(self, intent: Any) -> Optional[str]:
        return _STOP_REASON if str(intent.order_type) == "stop" else None

    def order_preview(self, intent: Any) -> dict[str, Any]:
        preview = super().order_preview(intent)
        reason = self._stop_refusal(intent)
        if reason:
            reasons = list(preview.get("reasons") or [])
            reasons.append(reason)
            preview["reasons"] = reasons
            preview["ok"] = False
            preview["retcodeName"] = "STOP_UNSUPPORTED"
        return preview


__all__ = ["MexcAdapter"]
