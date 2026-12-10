"""Dhan (India) adapter — DhanHQ v2 REST.

Authentication is a 24h **access token**, sent as the `access-token` header; the
account's client id is sent as `client-id`. Dhan trades by **Security ID**, not a
ticker: an Eclipse symbol is the security id (or mapped through `symbolMap`), and
`exchangeSegment` (default `NSE_EQ`) names the segment.

Declared limits:

  * Reads: `/v2/fundlimit`, `/v2/positions`, `/v2/orders`, and a POST to
    `/v2/marketfeed/ltp` for quotes.
  * Execution: `POST /v2/orders`, `DELETE /v2/orders/{id}`. `orderType` maps
    market→MARKET, limit→LIMIT, stop→STOP_LOSS with the trigger in
    `triggerPrice`; an attached stop/target on one entry is refused.
  * Ownership is `correlationId` (`eclipse-<magic>-…`), so the kill switch only
    cancels Eclipse-placed orders.
  * Credential is the access token; `clientId` and `exchangeSegment` are config.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_DHAN
from .credentials import resolve_secret_value, validate_http_url
from .orders import (
    build_preview,
    build_result,
    client_order_id,
    owns_order,
    quote_preference,
    step_volume,
)

_TIMEOUT = 15
_STOP_REASON = (
    "Dhan places an attached stop/target as a separate order; submit the entry, "
    "then a stop order on the filled position"
)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


class DhanAdapter(TradingAdapter):
    kind = KIND_DHAN

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── config / http ───────────────────────────────────────────────────────
    def _token(self) -> str:
        token = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="DHAN_CREDENTIALS",
            label="Dhan access token",
        )
        if not token:
            raise AdapterUnavailable(
                "DHAN_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret holding the Dhan access token",
            )
        return token

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api.dhan.co/v2"),
            code="DHAN_CONFIG",
            label="Dhan baseUrl",
        )

    def _client_id(self) -> str:
        return str(self.config.get("clientId") or "").strip()

    def _segment(self) -> str:
        return str(self.config.get("exchangeSegment") or "NSE_EQ").strip().upper()

    def _request(self, path: str, *, method: str = "GET", body: Optional[dict[str, Any]] = None,
                 data_api: bool = False) -> Any:
        headers = {
            "access-token": self._token(),
            "Content-Type": "application/json",
            "Accept": "application/json",
        }
        if data_api and self._client_id():
            headers["client-id"] = self._client_id()
        data = json.dumps(body, separators=(",", ":")).encode("utf-8") if body else None
        request = urllib.request.Request(
            f"{self._base()}{path}", data=data, headers=headers, method=method.upper()
        )
        try:
            with urllib.request.urlopen(request, timeout=_TIMEOUT) as response:
                text = response.read(4_000_000)
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                parsed = json.loads(exc.read() or b"{}")
                if isinstance(parsed, dict):
                    detail = f": {parsed.get('errorMessage') or parsed.get('remarks') or ''}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code in (401, 403):
                raise AdapterUnavailable("DHAN_UNAUTHORIZED", "Dhan rejected the access token") from exc
            if exc.code == 429:
                raise AdapterUnavailable("DHAN_RATE_LIMITED", "Dhan rate limit reached") from exc
            raise AdapterUnavailable("DHAN_HTTP", f"Dhan returned HTTP {exc.code}{detail}") from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("DHAN_UNREACHABLE", "Dhan is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("DHAN_TIMEOUT", "Dhan timed out") from exc
        try:
            payload = json.loads(text or b"null")
        except ValueError as exc:
            raise AdapterUnavailable("DHAN_BAD_JSON", "Dhan returned invalid JSON") from exc
        if isinstance(payload, dict):
            if payload.get("errorType") or str(payload.get("status")).lower() in ("failed", "error"):
                raise AdapterUnavailable(
                    "DHAN_API_ERROR",
                    f"Dhan error {payload.get('errorCode') or payload.get('status')}: "
                    f"{payload.get('errorMessage') or payload.get('remarks') or 'unknown'}",
                )
        return payload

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
        data = self._request("/fundlimit")
        row = data if isinstance(data, dict) else {}
        balance = _num(row.get("availabelBalance") or row.get("availableBalance") or row.get("sodLimit"))
        return {
            "login": 0, "mode": "real", "server": "dhan", "company": "Dhan",
            "currency": "INR", "balance": balance, "equity": balance,
            "margin": 0.0, "marginFree": balance, "marginLevel": 0.0,
            "profit": 0.0, "leverage": 1.0, "marginMode": "cash",
            "tradeAllowed": True, "expertAllowed": True,
        }

    def _rows(self, path: str) -> list[dict[str, Any]]:
        data = self._request(path)
        return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []

    def positions(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for row in self._rows("/positions"):
            quantity = _num(row.get("netQty"))
            if quantity == 0:
                continue
            out.append({
                "ticket": str(row.get("securityId") or row.get("tradingSymbol") or ""),
                "symbol": str(row.get("securityId") or row.get("tradingSymbol") or ""),
                "type": "buy" if quantity > 0 else "sell",
                "volume": abs(quantity),
                "priceOpen": _num(row.get("buyAvg") or row.get("costPrice") or row.get("sellAvg")),
                "priceCurrent": _num(row.get("lastPrice") or row.get("ltp")),
                "profit": _num(row.get("unrealizedProfit")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("tradingSymbol") or "dhan"),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for row in self._rows("/orders"):
            out.append({
                "ticket": str(row.get("orderId") or ""),
                "symbol": str(row.get("securityId") or row.get("tradingSymbol") or ""),
                "type": str(row.get("orderType") or ""),
                "volumeCurrent": _num(row.get("quantity")) - _num(row.get("filledQty")),
                "openPrice": _num(row.get("price")),
                "currentPrice": _num(row.get("averageTradedPrice")),
                "stopLoss": None, "takeProfit": None,
                "state": str(row.get("orderStatus") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("correlationId") or ""),
                "placedAt": 0,
                "clientOrderId": str(row.get("correlationId") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        security_id = str(symbol or "").strip()
        if not security_id:
            raise AdapterUnavailable("DHAN_SYMBOL", "a Security ID is required")
        segment = self._segment()
        data = self._request(
            "/marketfeed/ltp", method="POST", body={segment: [security_id]}, data_api=True
        )
        node: Any = (data or {}).get("data") if isinstance(data, dict) else None
        try:
            last = _num(node[segment][security_id]["last_price"])
        except (KeyError, TypeError):
            last = 0.0
        if last <= 0:
            raise AdapterUnavailable("DHAN_NO_QUOTE", f"Dhan has no LTP for {security_id}")
        return {
            "symbol": security_id, "requestedSymbol": symbol,
            "bid": last, "ask": last, "last": last, "spreadPoints": None,
            "digits": 2, "point": 0.01, "stopsLevelPoints": 0,
            "serverTimeMs": int(time.time() * 1000), "provider": "dhan",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": str(symbol or "").strip(), "requestedSymbol": symbol,
            "description": self._segment(), "path": "equity", "tradeMode": "full",
            "digits": 2, "point": 0.01, "tickSize": 0.01, "tickValue": 0.01,
            "currencyBase": "INR", "currencyProfit": "INR", "currencyMargin": "INR",
            "contractSize": 1.0, "volumeMin": 1.0, "volumeMax": 0.0, "volumeStep": 1.0,
            "notionalMin": 0.0, "stopsLevelPoints": 0, "freezeLevelPoints": 0,
            "spreadPoints": None, "sessionsAvailable": True,
            "sessionNote": "Dhan reports NSE/BSE sessions", "retrievedAt": time.time(),
            "provider": "dhan",
        }

    # ── execution ───────────────────────────────────────────────────────────
    def order_preview(self, intent: Any) -> dict[str, Any]:
        account = self.account()
        quote = self.quote(intent.symbol)
        info = self.symbol_info(intent.symbol)
        step = _num(info.get("volumeStep"))
        volume, reasons = step_volume(
            intent.volume, step, _num(info.get("volumeMin")), _num(info.get("volumeMax")),
        )
        price = (
            float(intent.price)
            if intent.order_type in ("limit", "stop") and intent.price
            else _num(quote.get("last"))
        )
        extra: dict[str, Any] = {"venue": "dhan", "stopSupported": False}
        if intent.stop_loss is not None or intent.take_profit is not None:
            reasons.append(_STOP_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        return build_preview(
            intent, account=account, quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self.positions()), reasons=reasons,
            digits=2, volume_step=step, volume_min=1.0, volume_max=0.0, extra=extra,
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
        tag = client_order_id(intent.magic, intent.digest)
        order_type = {"market": "MARKET", "limit": "LIMIT", "stop": "STOP_LOSS"}[str(intent.order_type)]
        body: dict[str, Any] = {
            "dhanClientId": self._client_id(),
            "correlationId": tag,
            "transactionType": "BUY" if intent.side == "buy" else "SELL",
            "exchangeSegment": self._segment(),
            "productType": str(self.config.get("productType") or "CNC").upper(),
            "orderType": order_type,
            "validity": "DAY",
            "securityId": str(intent.symbol).strip(),
            "quantity": int(round(volume)),
            "price": price if intent.order_type != "market" else 0,
            "triggerPrice": price if intent.order_type == "stop" else 0,
            "disclosedQuantity": 0,
            "afterMarketOrder": False,
        }
        data = self._request("/orders", method="POST", body=body)
        order_id = str((data or {}).get("orderId") or "") if isinstance(data, dict) else ""
        if not order_id:
            raise AdapterUnavailable("DHAN_BAD_RESPONSE", "Dhan returned no order id")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode=str((data or {}).get("orderStatus") or "TRANSIT"),
            retcode_name="ACCEPTED", comment=tag, reasons=[],
            account=preview.get("account") or {}, clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        try:
            self._request(f"/orders/{urllib.parse.quote(order_id)}", method="DELETE")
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
        security_id = str(ticket or "").strip()
        position = next(
            (row for row in self.positions() if str(row.get("ticket")) == security_id), None
        )
        if position is None:
            return {"ok": False, "ticket": security_id, "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"no Dhan position for {security_id!r}"]}
        quantity = float(position["volume"])
        close_quantity = min(quantity, float(volume)) if volume and volume > 0 else quantity
        side = "sell" if position.get("type") == "buy" else "buy"
        tag = client_order_id(int(self.config.get("magic") or 0), "close")
        data = self._request("/orders", method="POST", body={
            "dhanClientId": self._client_id(), "correlationId": tag,
            "transactionType": "SELL" if side == "sell" else "BUY",
            "exchangeSegment": self._segment(),
            "productType": str(self.config.get("productType") or "CNC").upper(),
            "orderType": "MARKET", "validity": "DAY", "securityId": security_id,
            "quantity": int(round(close_quantity)), "price": 0, "triggerPrice": 0,
            "disclosedQuantity": 0, "afterMarketOrder": False,
        })
        order_id = str((data or {}).get("orderId") or "") if isinstance(data, dict) else ""
        return {
            "ok": bool(order_id), "ticket": security_id, "symbol": security_id, "side": side,
            "volume": close_quantity, "requestedVolume": close_quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["Dhan returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        for row in self.orders():
            if str(row.get("ticket")) == order_id:
                return {"found": True, "ticket": order_id, "state": row.get("state"),
                        "remainingVolume": _num(row.get("volumeCurrent"))}
        return {"found": False}


__all__ = ["DhanAdapter"]
