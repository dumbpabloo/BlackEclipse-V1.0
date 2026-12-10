"""Upstox (India) adapter — Upstox Developer API v2.

Authentication is an OAuth **Bearer access token**. Upstox trades by
**instrument_token** (e.g. `NSE_EQ|INE669E01016`), so an Eclipse symbol is that
token. Order placement is `POST /order/place`; cancel is
`DELETE /order/cancel?order_id=...`.

Declared limits:

  * Reads: funds/margin, short-term positions, the order book, and LTP quotes.
  * `order_type` maps market→MARKET, limit→LIMIT, stop→SL-M (trigger price in
    `trigger_price`); an attached stop/target on one entry is refused.
  * `tag` carries the Eclipse ownership (`eclipse-<magic>`, truncated to 20).
  * Product defaults to `D` (delivery); set `productType` to `I` for intraday.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_UPSTOX
from .credentials import resolve_secret_value, validate_http_url
from .orders import build_preview, build_result, client_order_id, owns_order, step_volume

_TIMEOUT = 15
_STOP_REASON = (
    "Upstox places an attached stop/target as a separate order; submit the entry, "
    "then an SL order on the filled position"
)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


class UpstoxAdapter(TradingAdapter):
    kind = KIND_UPSTOX

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── config / http ───────────────────────────────────────────────────────
    def _token(self) -> str:
        token = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="UPSTOX_CREDENTIALS",
            label="Upstox access token",
        )
        if not token:
            raise AdapterUnavailable(
                "UPSTOX_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret holding the Upstox access token",
            )
        return token

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api.upstox.com/v2"),
            code="UPSTOX_CONFIG",
            label="Upstox baseUrl",
        )

    def _request(self, path: str, *, method: str = "GET",
                 query: Optional[dict[str, Any]] = None,
                 body: Optional[dict[str, Any]] = None) -> Any:
        url = f"{self._base()}{path}"
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        headers = {
            "Authorization": f"Bearer {self._token()}",
            "Accept": "application/json",
            "Content-Type": "application/json",
            "Api-Version": "2.0",
        }
        data = json.dumps(body, separators=(",", ":")).encode("utf-8") if body else None
        request = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(request, timeout=_TIMEOUT) as response:
                text = response.read(4_000_000)
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                parsed = json.loads(exc.read() or b"{}")
                errors = parsed.get("errors") if isinstance(parsed, dict) else None
                if errors:
                    detail = f": {errors}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code in (401, 403):
                raise AdapterUnavailable("UPSTOX_UNAUTHORIZED", "Upstox rejected the access token") from exc
            if exc.code == 429:
                raise AdapterUnavailable("UPSTOX_RATE_LIMITED", "Upstox rate limit reached") from exc
            raise AdapterUnavailable("UPSTOX_HTTP", f"Upstox returned HTTP {exc.code}{detail}") from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("UPSTOX_UNREACHABLE", "Upstox is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("UPSTOX_TIMEOUT", "Upstox timed out") from exc
        try:
            payload = json.loads(text or b"null")
        except ValueError as exc:
            raise AdapterUnavailable("UPSTOX_BAD_JSON", "Upstox returned invalid JSON") from exc
        if isinstance(payload, dict) and str(payload.get("status")).lower() == "error":
            raise AdapterUnavailable(
                "UPSTOX_API_ERROR",
                f"Upstox error: {payload.get('errors') or payload.get('message') or 'unknown'}",
            )
        return payload.get("data") if isinstance(payload, dict) else payload

    # ── reads ───────────────────────────────────────────────────────────────
    def probe(self) -> dict[str, Any]:
        try:
            account = self.account()
        except AdapterUnavailable as exc:
            return {"available": True, "connected": False, "code": exc.code,
                    "reason": exc.reason, "terminal": {"api": self._base()},
                    "account": None, "warnings": []}
        return {"available": True, "connected": True, "code": None, "reason": None,
                "terminal": {"api": self._base()}, "account": account, "warnings": []}

    def account(self) -> dict[str, Any]:
        data = self._request("/user/get-funds-and-margin")
        equity = data.get("equity") if isinstance(data, dict) else None
        row = equity if isinstance(equity, dict) else (data if isinstance(data, dict) else {})
        available = _num(row.get("available_margin") or row.get("availableMargin"))
        used = _num(row.get("used_margin") or row.get("usedMargin"))
        return {
            "login": 0, "mode": "real", "server": "upstox", "company": "Upstox",
            "currency": "INR", "balance": available + used, "equity": available + used,
            "margin": used, "marginFree": available, "marginLevel": 0.0,
            "profit": 0.0, "leverage": 1.0, "marginMode": "cash",
            "tradeAllowed": True, "expertAllowed": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        data = self._request("/portfolio/short-term-positions")
        out: list[dict[str, Any]] = []
        for row in data if isinstance(data, list) else []:
            if not isinstance(row, dict):
                continue
            quantity = _num(row.get("quantity"))
            if quantity == 0:
                continue
            out.append({
                "ticket": str(row.get("instrument_token") or row.get("trading_symbol") or ""),
                "symbol": str(row.get("instrument_token") or row.get("trading_symbol") or ""),
                "type": "buy" if quantity > 0 else "sell",
                "volume": abs(quantity),
                "priceOpen": _num(row.get("average_price")),
                "priceCurrent": _num(row.get("last_price")),
                "profit": _num(row.get("pnl")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("trading_symbol") or "upstox"),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        data = self._request("/order/retrieve-all")
        out: list[dict[str, Any]] = []
        for row in data if isinstance(data, list) else []:
            if not isinstance(row, dict):
                continue
            out.append({
                "ticket": str(row.get("order_id") or ""),
                "symbol": str(row.get("instrument_token") or row.get("trading_symbol") or ""),
                "type": str(row.get("order_type") or ""),
                "volumeCurrent": _num(row.get("quantity")) - _num(row.get("filled_quantity")),
                "openPrice": _num(row.get("price")),
                "currentPrice": _num(row.get("average_price")),
                "stopLoss": None, "takeProfit": None,
                "state": str(row.get("status") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("tag") or ""),
                "placedAt": 0,
                "clientOrderId": str(row.get("tag") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        instrument = str(symbol or "").strip()
        if not instrument:
            raise AdapterUnavailable("UPSTOX_SYMBOL", "an instrument_token is required")
        data = self._request("/market-quote/ltp", query={"instrument_key": instrument})
        node = data.get(instrument.replace("|", ":")) if isinstance(data, dict) else None
        last = _num(node.get("last_price")) if isinstance(node, dict) else 0.0
        if last <= 0:
            raise AdapterUnavailable("UPSTOX_NO_QUOTE", f"Upstox has no LTP for {instrument}")
        return {
            "symbol": instrument, "requestedSymbol": symbol, "bid": last, "ask": last,
            "last": last, "spreadPoints": None, "digits": 2, "point": 0.01,
            "stopsLevelPoints": 0, "serverTimeMs": int(time.time() * 1000),
            "provider": "upstox",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": str(symbol or "").strip(), "requestedSymbol": symbol,
            "description": str(symbol or "").split("|")[0], "path": "equity",
            "tradeMode": "full", "digits": 2, "point": 0.01, "tickSize": 0.05,
            "tickValue": 0.05, "currencyBase": "INR", "currencyProfit": "INR",
            "currencyMargin": "INR", "contractSize": 1.0, "volumeMin": 1.0,
            "volumeMax": 0.0, "volumeStep": 1.0, "notionalMin": 0.0,
            "stopsLevelPoints": 0, "freezeLevelPoints": 0, "spreadPoints": None,
            "sessionsAvailable": True, "sessionNote": "Upstox reports NSE/BSE sessions",
            "retrievedAt": time.time(), "provider": "upstox",
        }

    # ── execution ───────────────────────────────────────────────────────────
    def order_preview(self, intent: Any) -> dict[str, Any]:
        account = self.account()
        quote = self.quote(intent.symbol)
        info = self.symbol_info(intent.symbol)
        volume, reasons = step_volume(intent.volume, 1.0, 1.0, 0.0)
        price = (
            float(intent.price)
            if intent.order_type in ("limit", "stop") and intent.price
            else _num(quote.get("last"))
        )
        extra: dict[str, Any] = {"venue": "upstox", "stopSupported": False}
        if intent.stop_loss is not None or intent.take_profit is not None:
            reasons.append(_STOP_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        return build_preview(
            intent, account=account, quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self.positions()), reasons=reasons,
            digits=2, volume_step=1.0, volume_min=1.0, volume_max=0.0, extra=extra,
        )

    def submit_order(self, intent: Any) -> dict[str, Any]:
        preview = self.order_preview(intent)
        if preview.get("reasons"):
            return build_result(
                ok=False, status="REFUSED", symbol=intent.symbol, side=intent.side,
                order_type=intent.order_type, volume=preview.get("volume") or intent.volume,
                price=preview.get("price") or 0.0,
                retcode_name=str(preview.get("retcodeName") or "PREVIEW_REJECTED"),
                reasons=preview.get("reasons") or [], account=preview.get("account") or {},
            )
        volume = float(preview["volume"])
        price = float(preview["price"])
        tag = client_order_id(intent.magic, intent.digest)[:20]
        order_type = {"market": "MARKET", "limit": "LIMIT", "stop": "SL-M"}[str(intent.order_type)]
        data = self._request("/order/place", method="POST", body={
            "quantity": int(round(volume)),
            "product": str(self.config.get("productType") or "D").upper(),
            "validity": "DAY",
            "price": price if intent.order_type == "limit" else 0,
            "tag": tag,
            "instrument_token": str(intent.symbol).strip(),
            "order_type": order_type,
            "transaction_type": "BUY" if intent.side == "buy" else "SELL",
            "disclosed_quantity": 0,
            "trigger_price": price if intent.order_type == "stop" else 0,
            "is_amo": False,
            "market_protection": -1,
        })
        order_id = str((data or {}).get("order_id") or "") if isinstance(data, dict) else ""
        if not order_id:
            raise AdapterUnavailable("UPSTOX_BAD_RESPONSE", "Upstox returned no order id")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode="success", retcode_name="ACCEPTED", comment=tag, reasons=[],
            account=preview.get("account") or {}, clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        try:
            self._request("/order/cancel", method="DELETE", query={"order_id": order_id})
        except AdapterUnavailable as exc:
            return {"ok": False, "ticket": order_id, "retcodeName": "ORDER_NOT_FOUND",
                    "reasons": [exc.reason]}
        return {"ok": True, "ticket": order_id, "retcode": 200,
                "retcodeName": "CANCELLED", "reasons": []}

    def cancel_all(self, magic: int) -> dict[str, Any]:
        results: list[dict[str, Any]] = []
        for row in self.orders():
            if not owns_order(row.get("clientOrderId"), magic):
                continue
            results.append(self.cancel_order(row.get("ticket")))
        cancelled = sum(1 for item in results if item.get("ok"))
        return {
            "ok": not any(not item.get("ok") for item in results),
            "cancelled": cancelled, "failed": len(results) - cancelled,
            "results": results,
            "retcodeName": "CANCELLED" if cancelled else "NO_ORDERS", "reasons": [],
        }

    def close_position(
        self, ticket: Any, deviation: int = 20, volume: float | None = None,
    ) -> dict[str, Any]:
        instrument = str(ticket or "").strip()
        position = next(
            (row for row in self.positions() if str(row.get("ticket")) == instrument), None
        )
        if position is None:
            return {"ok": False, "ticket": instrument, "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"no Upstox position for {instrument!r}"]}
        quantity = float(position["volume"])
        close_quantity = min(quantity, float(volume)) if volume and volume > 0 else quantity
        side = "sell" if position.get("type") == "buy" else "buy"
        data = self._request("/order/place", method="POST", body={
            "quantity": int(round(close_quantity)),
            "product": str(self.config.get("productType") or "D").upper(),
            "validity": "DAY", "price": 0,
            "tag": client_order_id(int(self.config.get("magic") or 0), "close")[:20],
            "instrument_token": instrument, "order_type": "MARKET",
            "transaction_type": "SELL" if side == "sell" else "BUY",
            "disclosed_quantity": 0, "trigger_price": 0, "is_amo": False,
            "market_protection": -1,
        })
        order_id = str((data or {}).get("order_id") or "") if isinstance(data, dict) else ""
        return {
            "ok": bool(order_id), "ticket": instrument, "symbol": instrument, "side": side,
            "volume": close_quantity, "requestedVolume": close_quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["Upstox returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        for row in self.orders():
            if str(row.get("ticket")) == order_id:
                return {"found": True, "ticket": order_id, "state": row.get("state"),
                        "remainingVolume": _num(row.get("volumeCurrent"))}
        return {"found": False}


__all__ = ["UpstoxAdapter"]
