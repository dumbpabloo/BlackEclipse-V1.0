"""Charles Schwab Trader API adapter (US equities/options).

OAuth 2.0: every call sends `Authorization: Bearer <access_token>` (30-minute
tokens; refresh outside this adapter). The Trader API addresses accounts by the
**account hash**, never the plain number, so `accountId` is that hash.

Declared limits:

  * Reads: `GET /accounts/{hash}?fields=positions`, `GET /accounts/{hash}/orders`
    (a <=60-day window), and Market Data `GET /quotes?symbols=...`.
  * Execution: `POST /accounts/{hash}/orders` (201 + order id in `Location`),
    `DELETE /accounts/{hash}/orders/{id}`. market→MARKET, limit→LIMIT,
    stop→STOP. Attached stop/target on one entry is refused (a bracket needs
    TRIGGER/OCO).
  * `tag` carries the Eclipse ownership; the kill switch only cancels orders
    whose tag matches `eclipse-<magic>`.
  * Equities are whole shares only (Schwab does not accept fractional via API).
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_SCHWAB
from .credentials import resolve_secret_value, validate_http_url
from .orders import build_preview, build_result, client_order_id, owns_order, step_volume

_TIMEOUT = 15
_STOP_REASON = (
    "Schwab needs a TRIGGER/OCO bracket for an attached stop/target; submit the "
    "entry, then a separate stop order"
)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


class SchwabAdapter(TradingAdapter):
    kind = KIND_SCHWAB

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── config / http ───────────────────────────────────────────────────────
    def _token(self) -> str:
        token = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="SCHWAB_CREDENTIALS",
            label="Schwab access token",
        )
        if not token:
            raise AdapterUnavailable(
                "SCHWAB_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret holding the Schwab access token",
            )
        return token

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api.schwabapi.com/trader/v1"),
            code="SCHWAB_CONFIG",
            label="Schwab trader baseUrl",
        )

    def _data_base(self) -> str:
        return validate_http_url(
            str(self.config.get("dataUrl") or "https://api.schwabapi.com/marketdata/v1"),
            code="SCHWAB_CONFIG",
            label="Schwab market-data baseUrl",
        )

    def _hash(self) -> str:
        value = str(self.config.get("accountId") or "").strip()
        if not value:
            raise AdapterUnavailable(
                "SCHWAB_ACCOUNT",
                "set accountId to the Schwab account HASH (the Trader API never uses the plain number)",
            )
        return value

    def _http(self, url: str, *, method: str = "GET", body: Optional[dict[str, Any]] = None,
              accept: str = "application/json") -> tuple[int, Any, str]:
        headers = {
            "Authorization": f"Bearer {self._token()}",
            "Accept": accept,
            "Content-Type": "application/json",
        }
        data = json.dumps(body, separators=(",", ":")).encode("utf-8") if body else None
        request = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(request, timeout=_TIMEOUT) as response:
                return response.status, response.headers, response.read(4_000_000).decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                parsed = json.loads(exc.read() or b"{}")
                errors = parsed.get("errors") if isinstance(parsed, dict) else None
                if errors:
                    detail = f": {errors[0].get('detail') if isinstance(errors[0], dict) else errors}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code in (401, 403):
                raise AdapterUnavailable("SCHWAB_UNAUTHORIZED", "Schwab rejected the access token") from exc
            if exc.code == 429:
                raise AdapterUnavailable("SCHWAB_RATE_LIMITED", "Schwab rate limit reached") from exc
            raise AdapterUnavailable("SCHWAB_HTTP", f"Schwab returned HTTP {exc.code}{detail}") from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("SCHWAB_UNREACHABLE", "Schwab is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("SCHWAB_TIMEOUT", "Schwab timed out") from exc

    def _request(self, path: str, *, method: str = "GET",
                 query: Optional[dict[str, Any]] = None,
                 body: Optional[dict[str, Any]] = None,
                 market_data: bool = False) -> Any:
        base = self._data_base() if market_data else self._base()
        url = f"{base}{path}"
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        _, _, text = self._http(url, method=method, body=body)
        if not text:
            return None
        try:
            return json.loads(text)
        except ValueError as exc:
            raise AdapterUnavailable("SCHWAB_BAD_JSON", "Schwab returned invalid JSON") from exc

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

    def _securities(self) -> dict[str, Any]:
        payload = self._request(f"/accounts/{self._hash()}", query={"fields": "positions"})
        node = payload
        if isinstance(payload, list) and payload:
            node = payload[0]
        if isinstance(node, dict) and isinstance(node.get("securitiesAccount"), dict):
            return node["securitiesAccount"]
        return node if isinstance(node, dict) else {}

    def account(self) -> dict[str, Any]:
        sec = self._securities()
        balances = sec.get("currentBalances") if isinstance(sec.get("currentBalances"), dict) else {}
        equity = _num(balances.get("liquidationValue") or balances.get("accountValue"))
        cash = _num(balances.get("cashBalance"))
        buying_power = _num(balances.get("buyingPower") or balances.get("cashAvailableForTrading"))
        return {
            "login": 0, "mode": "real", "server": "schwab", "company": "Charles Schwab",
            "currency": "USD", "balance": cash or equity, "equity": equity,
            "margin": _num(balances.get("maintenanceRequirement")), "marginFree": buying_power,
            "marginLevel": 0.0, "profit": 0.0, "leverage": 1.0, "marginMode": "margin",
            "tradeAllowed": not bool(sec.get("isClosingOnlyRestricted")), "expertAllowed": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for row in self._securities().get("positions") or []:
            if not isinstance(row, dict):
                continue
            long_qty = _num(row.get("longQuantity"))
            short_qty = _num(row.get("shortQuantity"))
            quantity = long_qty - short_qty
            if quantity == 0:
                continue
            instrument = row.get("instrument") if isinstance(row.get("instrument"), dict) else {}
            out.append({
                "ticket": str(instrument.get("symbol") or ""),
                "symbol": str(instrument.get("symbol") or ""),
                "type": "buy" if quantity > 0 else "sell",
                "volume": abs(quantity),
                "priceOpen": _num(row.get("averagePrice")),
                "priceCurrent": _num(row.get("marketValue")) / abs(quantity) if quantity else 0.0,
                "profit": _num(row.get("longOpenProfitLoss")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(instrument.get("assetType") or "schwab"),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        now = datetime.now(timezone.utc)
        payload = self._request(f"/accounts/{self._hash()}/orders", query={
            "fromEnteredTime": (now - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "toEnteredTime": now.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "maxResults": 3000,
        })
        out: list[dict[str, Any]] = []
        for row in payload if isinstance(payload, list) else []:
            if not isinstance(row, dict):
                continue
            legs = row.get("orderLegCollection") or []
            leg = legs[0] if legs and isinstance(legs[0], dict) else {}
            instrument = leg.get("instrument") if isinstance(leg.get("instrument"), dict) else {}
            out.append({
                "ticket": str(row.get("orderId") or ""),
                "symbol": str(instrument.get("symbol") or ""),
                "type": str(row.get("orderType") or ""),
                "volumeCurrent": _num(row.get("remainingQuantity")),
                "openPrice": _num(row.get("price")),
                "currentPrice": 0.0, "stopLoss": None, "takeProfit": None,
                "state": str(row.get("status") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("tag") or ""),
                "placedAt": 0,
                "clientOrderId": str(row.get("tag") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        ticker = str(symbol or "").strip().upper()
        if not ticker:
            raise AdapterUnavailable("SCHWAB_SYMBOL", "a symbol is required")
        payload = self._request("/quotes", query={"symbols": ticker, "fields": "quote"},
                                market_data=True)
        node = payload.get(ticker) if isinstance(payload, dict) else None
        quote = node.get("quote") if isinstance(node, dict) and isinstance(node.get("quote"), dict) else {}
        last = _num(quote.get("lastPrice") or quote.get("mark"))
        if last <= 0:
            raise AdapterUnavailable("SCHWAB_NO_QUOTE", f"Schwab has no quote for {ticker}")
        return {
            "symbol": ticker, "requestedSymbol": symbol,
            "bid": _num(quote.get("bidPrice"), last), "ask": _num(quote.get("askPrice"), last),
            "last": last, "spreadPoints": None, "digits": 2, "point": 0.01,
            "stopsLevelPoints": 0, "serverTimeMs": int(time.time() * 1000),
            "provider": "schwab",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": str(symbol or "").strip().upper(), "requestedSymbol": symbol,
            "description": str(self.config.get("assetType") or "EQUITY"), "path": "equity",
            "tradeMode": "full", "digits": 2, "point": 0.01, "tickSize": 0.01,
            "tickValue": 0.01, "currencyBase": "USD", "currencyProfit": "USD",
            "currencyMargin": "USD", "contractSize": 1.0, "volumeMin": 1.0,
            "volumeMax": 0.0, "volumeStep": 1.0, "notionalMin": 0.0,
            "stopsLevelPoints": 0, "freezeLevelPoints": 0, "spreadPoints": None,
            "sessionsAvailable": True, "sessionNote": "Schwab reports US sessions",
            "retrievedAt": time.time(), "provider": "schwab",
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
        extra: dict[str, Any] = {"venue": "schwab", "stopSupported": False}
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
        order_type = {"market": "MARKET", "limit": "LIMIT", "stop": "STOP"}[str(intent.order_type)]
        body: dict[str, Any] = {
            "orderType": order_type,
            "session": "NORMAL",
            "duration": "GOOD_TILL_CANCEL" if str(intent.time_in_force) == "gtc" else "DAY",
            "orderStrategyType": "SINGLE",
            "tag": client_order_id(intent.magic, intent.digest),
            "orderLegCollection": [{
                "instruction": "BUY" if intent.side == "buy" else "SELL",
                "quantity": int(round(volume)),
                "instrument": {
                    "symbol": str(intent.symbol).upper(),
                    "assetType": str(self.config.get("assetType") or "EQUITY").upper(),
                },
            }],
        }
        if order_type == "LIMIT":
            body["price"] = f"{price:.2f}"
        elif order_type == "STOP":
            body["stopPrice"] = f"{price:.2f}"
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
        url = f"{self._base()}/accounts/{self._hash()}/orders"
        _, headers, _ = self._http(url, method="POST", body=self._order_body(intent, volume, price))
        location = str(headers.get("Location") or "") if headers else ""
        order_id = location.rstrip("/").split("/")[-1] if location else ""
        if not order_id:
            raise AdapterUnavailable("SCHWAB_BAD_RESPONSE", "Schwab returned no order Location")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode="201", retcode_name="ACCEPTED", comment=tag, reasons=[],
            account=preview.get("account") or {}, clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = urllib.parse.quote(str(ticket))
        try:
            self._request(f"/accounts/{self._hash()}/orders/{order_id}", method="DELETE")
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
                    "reasons": [f"no Schwab position for {symbol!r}"]}
        quantity = float(position["volume"])
        close_quantity = min(quantity, float(volume)) if volume and volume > 0 else quantity
        side = "SELL" if position.get("type") == "buy" else "BUY"
        tag = client_order_id(int(self.config.get("magic") or 0), "close")
        body = {
            "orderType": "MARKET", "session": "NORMAL", "duration": "DAY",
            "orderStrategyType": "SINGLE", "tag": tag,
            "orderLegCollection": [{
                "instruction": side, "quantity": int(round(close_quantity)),
                "instrument": {"symbol": symbol,
                               "assetType": str(self.config.get("assetType") or "EQUITY").upper()},
            }],
        }
        _, headers, _ = self._http(f"{self._base()}/accounts/{self._hash()}/orders",
                                   method="POST", body=body)
        location = str(headers.get("Location") or "") if headers else ""
        order_id = location.rstrip("/").split("/")[-1] if location else ""
        return {
            "ok": bool(order_id), "ticket": symbol, "symbol": symbol,
            "side": "sell" if side == "SELL" else "buy", "volume": close_quantity,
            "requestedVolume": close_quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["Schwab returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        try:
            row = self._request(
                f"/accounts/{self._hash()}/orders/{urllib.parse.quote(str(ticket))}"
            )
        except AdapterUnavailable:
            return {"found": False}
        if not isinstance(row, dict):
            return {"found": False}
        return {"found": True, "ticket": str(ticket), "state": row.get("status"),
                "remainingVolume": _num(row.get("remainingQuantity"))}


__all__ = ["SchwabAdapter"]
