"""tastytrade Open API adapter (US equities/options).

Authentication is **OAuth2** (`Authorization: Bearer <access_token>`), and every
request must send a `User-Agent: product/version` header or it is rejected. The
legacy `POST /sessions` username/password flow was decommissioned in 2026, so
this adapter never stores or exchanges a password.

Declared limits:

  * Reads: `/accounts/{n}/balances`, `/accounts/{n}/positions`,
    `/accounts/{n}/orders/live`, and `/market-data/by-type`.
  * Execution: `POST /accounts/{n}/orders`, `DELETE /accounts/{n}/orders/{id}`.
    market→Market, limit→Limit, stop→Stop (`stop-trigger`); attached stop/target
    on one entry is refused.
  * `external-identifier` carries the Eclipse ownership (`eclipse-<magic>`); the
    kill switch only cancels matching orders.
  * Sandbox is a different host and credential set (`https://api.cert.tastyworks.com`).
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_TASTYTRADE
from .credentials import resolve_secret_value, validate_http_url
from .orders import build_preview, build_result, client_order_id, owns_order, step_volume

_TIMEOUT = 15
_STOP_REASON = (
    "tastytrade needs a separate stop order for an attached stop/target; submit "
    "the entry, then a stop order on the filled position"
)
_USER_AGENT = "blackeclipse/1.0"


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


class TastytradeAdapter(TradingAdapter):
    kind = KIND_TASTYTRADE

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── config / http ───────────────────────────────────────────────────────
    def _token(self) -> str:
        token = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="TASTYTRADE_CREDENTIALS",
            label="tastytrade access token",
        )
        if not token:
            raise AdapterUnavailable(
                "TASTYTRADE_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret holding the tastytrade OAuth access token",
            )
        return token

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api.tastyworks.com"),
            code="TASTYTRADE_CONFIG",
            label="tastytrade baseUrl",
        )

    def _account(self) -> str:
        value = str(self.config.get("accountId") or "").strip()
        if not value:
            raise AdapterUnavailable(
                "TASTYTRADE_ACCOUNT", "set accountId to the tastytrade account number"
            )
        return value

    def _request(self, path: str, *, method: str = "GET",
                 query: Optional[dict[str, Any]] = None,
                 body: Optional[dict[str, Any]] = None) -> Any:
        url = f"{self._base()}{path}"
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        headers = {
            "Authorization": f"Bearer {self._token()}",
            "User-Agent": str(self.config.get("userAgent") or _USER_AGENT),
            "Accept": "application/json",
            "Content-Type": "application/json",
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
                error = parsed.get("error") if isinstance(parsed, dict) else None
                if isinstance(error, dict):
                    detail = f": {error.get('message') or error.get('code')}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code in (401, 403):
                raise AdapterUnavailable("TASTYTRADE_UNAUTHORIZED", "tastytrade rejected the access token") from exc
            if exc.code == 429:
                raise AdapterUnavailable("TASTYTRADE_RATE_LIMITED", "tastytrade rate limit reached") from exc
            raise AdapterUnavailable("TASTYTRADE_HTTP", f"tastytrade returned HTTP {exc.code}{detail}") from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("TASTYTRADE_UNREACHABLE", "tastytrade is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("TASTYTRADE_TIMEOUT", "tastytrade timed out") from exc
        if not text:
            return None
        try:
            payload = json.loads(text)
        except ValueError as exc:
            raise AdapterUnavailable("TASTYTRADE_BAD_JSON", "tastytrade returned invalid JSON") from exc
        if isinstance(payload, dict) and payload.get("error"):
            error = payload.get("error")
            raise AdapterUnavailable(
                "TASTYTRADE_API_ERROR",
                f"tastytrade error: {error.get('message') if isinstance(error, dict) else error}",
            )
        return payload

    @staticmethod
    def _data(payload: Any) -> Any:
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
        data = self._data(self._request(f"/accounts/{self._account()}/balances")) or {}
        balance = _num(data.get("cash-balance") or data.get("net-liquidating-value"))
        equity = _num(data.get("net-liquidating-value") or balance)
        buying_power = _num(data.get("equity-buying-power") or data.get("available-trading-funds"))
        return {
            "login": 0, "mode": "real", "server": "tastytrade", "company": "tastytrade",
            "currency": "USD", "balance": balance, "equity": equity, "margin": 0.0,
            "marginFree": buying_power, "marginLevel": 0.0, "profit": 0.0,
            "leverage": 1.0, "marginMode": "margin", "tradeAllowed": True,
            "expertAllowed": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        data = self._data(self._request(f"/accounts/{self._account()}/positions"))
        out: list[dict[str, Any]] = []
        for row in data if isinstance(data, list) else []:
            if not isinstance(row, dict):
                continue
            direction = str(row.get("quantity-direction") or "Long").lower()
            quantity = _num(row.get("quantity"))
            if quantity == 0:
                continue
            out.append({
                "ticket": str(row.get("symbol") or ""),
                "symbol": str(row.get("symbol") or ""),
                "type": "buy" if direction.startswith("long") else "sell",
                "volume": abs(quantity),
                "priceOpen": _num(row.get("average-open-price")),
                "priceCurrent": _num(row.get("mark") or row.get("close-price")),
                "profit": _num(row.get("realized-day-gain") or row.get("unrealized-day-gain")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("instrument-type") or "tastytrade"),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        payload = self._request(f"/accounts/{self._account()}/orders/live")
        data = self._data(payload)
        rows = data.get("items") if isinstance(data, dict) else data
        out: list[dict[str, Any]] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            legs = row.get("legs") or []
            leg = legs[0] if legs and isinstance(legs[0], dict) else {}
            out.append({
                "ticket": str(row.get("id") or ""),
                "symbol": str(leg.get("symbol") or ""),
                "type": str(row.get("order-type") or ""),
                "volumeCurrent": _num(row.get("remaining-quantity") or leg.get("remaining-quantity")),
                "openPrice": _num(row.get("price")),
                "currentPrice": 0.0, "stopLoss": None, "takeProfit": None,
                "state": str(row.get("status") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("external-identifier") or ""),
                "placedAt": 0,
                "clientOrderId": str(row.get("external-identifier") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        ticker = str(symbol or "").strip().upper()
        if not ticker:
            raise AdapterUnavailable("TASTYTRADE_SYMBOL", "a symbol is required")
        payload = self._request("/market-data/by-type", query={"equities": ticker})
        data = self._data(payload)
        rows = data.get("items") if isinstance(data, dict) else data
        row = rows[0] if rows and isinstance(rows[0], dict) else {}
        last = _num(row.get("last") or row.get("mid"))
        if last <= 0:
            raise AdapterUnavailable("TASTYTRADE_NO_QUOTE", f"tastytrade has no quote for {ticker}")
        return {
            "symbol": ticker, "requestedSymbol": symbol,
            "bid": _num(row.get("bid"), last), "ask": _num(row.get("ask"), last),
            "last": last, "spreadPoints": None, "digits": 2, "point": 0.01,
            "stopsLevelPoints": 0, "serverTimeMs": int(time.time() * 1000),
            "provider": "tastytrade",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": str(symbol or "").strip().upper(), "requestedSymbol": symbol,
            "description": str(self.config.get("assetType") or "Equity"), "path": "equity",
            "tradeMode": "full", "digits": 2, "point": 0.01, "tickSize": 0.01,
            "tickValue": 0.01, "currencyBase": "USD", "currencyProfit": "USD",
            "currencyMargin": "USD", "contractSize": 1.0, "volumeMin": 1.0,
            "volumeMax": 0.0, "volumeStep": 1.0, "notionalMin": 0.0,
            "stopsLevelPoints": 0, "freezeLevelPoints": 0, "spreadPoints": None,
            "sessionsAvailable": True, "sessionNote": "tastytrade reports US sessions",
            "retrievedAt": time.time(), "provider": "tastytrade",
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
            else (_num(quote.get("ask")) if intent.side == "buy" else _num(quote.get("bid")))
        )
        extra: dict[str, Any] = {"venue": "tastytrade", "stopSupported": False}
        if intent.stop_loss is not None or intent.take_profit is not None:
            reasons.append(_STOP_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        return build_preview(
            intent, account=account, quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self.positions()), reasons=reasons,
            digits=2, volume_step=1.0, volume_min=1.0, volume_max=0.0, extra=extra,
        )

    def _order_body(self, intent: Any, volume: float, price: float) -> dict[str, Any]:
        order_type = {"market": "Market", "limit": "Limit", "stop": "Stop"}[str(intent.order_type)]
        action = "Buy to Open" if intent.side == "buy" else "Sell to Close"
        body: dict[str, Any] = {
            "time-in-force": "Day",
            "order-type": order_type,
            "price-effect": "Debit" if intent.side == "buy" else "Credit",
            "external-identifier": client_order_id(intent.magic, intent.digest),
            "legs": [{
                "instrument-type": str(self.config.get("assetType") or "Equity").title(),
                "symbol": str(intent.symbol).upper(),
                "quantity": int(round(volume)),
                "action": action,
            }],
        }
        if order_type == "Limit":
            body["price"] = f"{price:.2f}"
        elif order_type == "Stop":
            body["stop-trigger"] = f"{price:.2f}"
        return body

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
        payload = self._request(f"/accounts/{self._account()}/orders",
                                method="POST", body=self._order_body(intent, volume, price))
        data = self._data(payload) or {}
        order = data.get("order") if isinstance(data, dict) else None
        order_id = str(order.get("id") or "") if isinstance(order, dict) else ""
        if not order_id:
            raise AdapterUnavailable("TASTYTRADE_BAD_RESPONSE", "tastytrade returned no order id")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode=str(order.get("status") or "Routed"), retcode_name="ACCEPTED",
            comment=tag, reasons=[], account=preview.get("account") or {},
            clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = urllib.parse.quote(str(ticket))
        try:
            self._request(f"/accounts/{self._account()}/orders/{order_id}", method="DELETE")
        except AdapterUnavailable as exc:
            return {"ok": False, "ticket": str(ticket), "retcodeName": "ORDER_NOT_FOUND",
                    "reasons": [exc.reason]}
        return {"ok": True, "ticket": str(ticket), "retcode": 200,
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
        symbol = str(ticket or "").strip().upper()
        position = next(
            (row for row in self.positions() if str(row.get("symbol")) == symbol), None
        )
        if position is None:
            return {"ok": False, "ticket": symbol, "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"no tastytrade position for {symbol!r}"]}
        quantity = float(position["volume"])
        close_quantity = min(quantity, float(volume)) if volume and volume > 0 else quantity
        action = "Sell to Close" if position.get("type") == "buy" else "Buy to Open"
        payload = self._request(f"/accounts/{self._account()}/orders", method="POST", body={
            "time-in-force": "Day", "order-type": "Market",
            "price-effect": "Credit" if action == "Sell to Close" else "Debit",
            "external-identifier": client_order_id(int(self.config.get("magic") or 0), "close"),
            "legs": [{
                "instrument-type": str(self.config.get("assetType") or "Equity").title(),
                "symbol": symbol, "quantity": int(round(close_quantity)), "action": action,
            }],
        })
        data = self._data(payload) or {}
        order = data.get("order") if isinstance(data, dict) else None
        order_id = str(order.get("id") or "") if isinstance(order, dict) else ""
        return {
            "ok": bool(order_id), "ticket": symbol, "symbol": symbol,
            "side": "sell" if action == "Sell to Close" else "buy",
            "volume": close_quantity, "requestedVolume": close_quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["tastytrade returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        try:
            payload = self._request(
                f"/accounts/{self._account()}/orders/{urllib.parse.quote(str(ticket))}"
            )
        except AdapterUnavailable:
            return {"found": False}
        data = self._data(payload) or {}
        order = data.get("order") if isinstance(data, dict) else data
        if not isinstance(order, dict) or not order.get("id"):
            return {"found": False}
        return {"found": True, "ticket": str(ticket), "state": order.get("status"),
                "remainingVolume": _num(order.get("remaining-quantity"))}


__all__ = ["TastytradeAdapter"]
