"""Fyers (India) adapter — FYERS API v3.

Authentication is `Authorization: app_id:access_token` (both on every request).
Fyers trades by symbol (`NSE:SBIN-EQ`), so an Eclipse symbol is that string.
Orders are `POST /orders/sync` (immediate ack); cancel is
`DELETE /orders/sync` with `{"id": <orderId>}`.

Declared limits:

  * Reads: funds, net positions, the order book, and quote LTP.
  * `type` maps market→2, limit→1, stop→3 (SL-M, trigger in `stopPrice`); an
    attached stop/target on one entry is refused.
  * `orderTag` carries the Eclipse ownership (`eclipse-<magic>`, ≤30 chars).
  * Product defaults to `CNC`; set `productType` to `INTRADAY`/`MARGIN`.
  * FYERS returns `{"s":"error"}` with HTTP 200 for many failures, so the
    envelope is checked, not just the status code.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_FYERS
from .credentials import resolve_secret_value, validate_http_url
from .orders import build_preview, build_result, client_order_id, owns_order, step_volume

_TIMEOUT = 15
_STOP_REASON = (
    "Fyers places an attached stop/target as a separate order; submit the entry, "
    "then an SL order on the filled position"
)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


class FyersAdapter(TradingAdapter):
    kind = KIND_FYERS

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── config / http ───────────────────────────────────────────────────────
    def _credentials(self) -> tuple[str, str]:
        raw = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="FYERS_CREDENTIALS",
            label="Fyers app_id:access_token",
        )
        if not raw:
            raise AdapterUnavailable(
                "FYERS_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret holding `APP_ID:ACCESS_TOKEN`",
            )
        client_id = str(self.config.get("clientId") or "").strip()
        if client_id:
            return client_id, raw.strip()
        app_id, sep, token = raw.strip().partition(":")
        if not (sep and app_id and token):
            raise AdapterUnavailable(
                "FYERS_CREDENTIALS",
                "set clientId (app id) or make the credential `APP_ID:ACCESS_TOKEN`",
            )
        return app_id.strip(), token.strip()

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api-t1.fyers.in/api/v3"),
            code="FYERS_CONFIG",
            label="Fyers baseUrl",
        )

    def _request(self, path: str, *, method: str = "GET",
                 query: Optional[dict[str, Any]] = None,
                 body: Optional[dict[str, Any]] = None) -> Any:
        app_id, token = self._credentials()
        url = f"{self._base()}{path}"
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        headers = {
            "Authorization": f"{app_id}:{token}",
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
                if isinstance(parsed, dict):
                    detail = f": {parsed.get('message') or ''}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code in (401, 403):
                raise AdapterUnavailable("FYERS_UNAUTHORIZED", "Fyers rejected the token") from exc
            if exc.code == 429:
                raise AdapterUnavailable("FYERS_RATE_LIMITED", "Fyers rate limit reached") from exc
            raise AdapterUnavailable("FYERS_HTTP", f"Fyers returned HTTP {exc.code}{detail}") from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("FYERS_UNREACHABLE", "Fyers is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("FYERS_TIMEOUT", "Fyers timed out") from exc
        try:
            payload = json.loads(text or b"null")
        except ValueError as exc:
            raise AdapterUnavailable("FYERS_BAD_JSON", "Fyers returned invalid JSON") from exc
        if isinstance(payload, dict) and str(payload.get("s")).lower() == "error":
            raise AdapterUnavailable(
                "FYERS_API_ERROR",
                f"Fyers error {payload.get('code')}: {payload.get('message') or 'unknown'}",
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
        payload = self._request("/funds")
        rows = payload.get("fund_limit") if isinstance(payload, dict) else None
        available = 0.0
        for row in rows or []:
            if isinstance(row, dict) and "available" in str(row.get("title") or "").lower():
                available += _num(row.get("equityAmount"))
        return {
            "login": 0, "mode": "real", "server": "fyers", "company": "FYERS",
            "currency": "INR", "balance": available, "equity": available,
            "margin": 0.0, "marginFree": available, "marginLevel": 0.0,
            "profit": 0.0, "leverage": 1.0, "marginMode": "cash",
            "tradeAllowed": True, "expertAllowed": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        payload = self._request("/positions")
        rows = payload.get("netPositions") if isinstance(payload, dict) else None
        out: list[dict[str, Any]] = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            quantity = _num(row.get("netQty"))
            if quantity == 0:
                continue
            out.append({
                "ticket": str(row.get("symbol") or ""),
                "symbol": str(row.get("symbol") or ""),
                "type": "buy" if quantity > 0 else "sell",
                "volume": abs(quantity),
                "priceOpen": _num(row.get("avgPrice")),
                "priceCurrent": _num(row.get("ltp")),
                "profit": _num(row.get("pl")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("productType") or "fyers"),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        payload = self._request("/orders")
        rows = payload.get("orderBook") if isinstance(payload, dict) else None
        out: list[dict[str, Any]] = []
        for row in rows or []:
            if not isinstance(row, dict):
                continue
            out.append({
                "ticket": str(row.get("id") or ""),
                "symbol": str(row.get("symbol") or ""),
                "type": str(row.get("orderType") or ""),
                "volumeCurrent": _num(row.get("qty")) - _num(row.get("filledQty")),
                "openPrice": _num(row.get("limitPrice")),
                "currentPrice": _num(row.get("tradedPrice")),
                "stopLoss": None, "takeProfit": None,
                "state": str(row.get("status") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("orderTag") or ""),
                "placedAt": 0,
                "clientOrderId": str(row.get("orderTag") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        ticker = str(symbol or "").strip()
        if not ticker:
            raise AdapterUnavailable("FYERS_SYMBOL", "a symbol is required (e.g. NSE:SBIN-EQ)")
        payload = self._request("/data/quotes", query={"symbols": ticker})
        rows = payload.get("d") if isinstance(payload, dict) else None
        row = rows[0] if rows and isinstance(rows[0], dict) else {}
        values = row.get("v") if isinstance(row.get("v"), dict) else {}
        last = _num(values.get("lp"))
        if last <= 0:
            raise AdapterUnavailable("FYERS_NO_QUOTE", f"Fyers has no LTP for {ticker}")
        return {
            "symbol": ticker, "requestedSymbol": symbol,
            "bid": _num(values.get("bid"), last), "ask": _num(values.get("ask"), last),
            "last": last, "spreadPoints": None, "digits": 2, "point": 0.01,
            "stopsLevelPoints": 0, "serverTimeMs": int(time.time() * 1000),
            "provider": "fyers",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": str(symbol or "").strip(), "requestedSymbol": symbol,
            "description": str(symbol or "").split(":")[0], "path": "equity",
            "tradeMode": "full", "digits": 2, "point": 0.05, "tickSize": 0.05,
            "tickValue": 0.05, "currencyBase": "INR", "currencyProfit": "INR",
            "currencyMargin": "INR", "contractSize": 1.0, "volumeMin": 1.0,
            "volumeMax": 0.0, "volumeStep": 1.0, "notionalMin": 0.0,
            "stopsLevelPoints": 0, "freezeLevelPoints": 0, "spreadPoints": None,
            "sessionsAvailable": True, "sessionNote": "Fyers reports NSE/BSE sessions",
            "retrievedAt": time.time(), "provider": "fyers",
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
        extra: dict[str, Any] = {"venue": "fyers", "stopSupported": False}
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
        tag = client_order_id(intent.magic, intent.digest)[:30]
        fyers_type = {"market": 2, "limit": 1, "stop": 3}[str(intent.order_type)]
        body: dict[str, Any] = {
            "symbol": str(intent.symbol).strip(),
            "qty": int(round(volume)),
            "type": fyers_type,
            "side": 1 if intent.side == "buy" else -1,
            "productType": str(self.config.get("productType") or "CNC").upper(),
            "limitPrice": price if fyers_type == 1 else 0,
            "stopPrice": price if fyers_type == 3 else 0,
            "disclosedQty": 0,
            "validity": "DAY",
            "offlineOrder": False,
            "orderTag": tag,
            "isSliceOrder": False,
        }
        payload = self._request("/orders/sync", method="POST", body=body)
        order_id = str((payload or {}).get("id") or "") if isinstance(payload, dict) else ""
        if not order_id:
            raise AdapterUnavailable("FYERS_BAD_RESPONSE", "Fyers returned no order id")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode=str((payload or {}).get("code") or ""),
            retcode_name="ACCEPTED", comment=tag, reasons=[],
            account=preview.get("account") or {}, clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        try:
            self._request("/orders/sync", method="DELETE", body={"id": order_id})
        except AdapterUnavailable as exc:
            return {"ok": False, "ticket": order_id, "retcodeName": "ORDER_NOT_FOUND",
                    "reasons": [exc.reason]}
        return {"ok": True, "ticket": order_id, "retcode": 1103,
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
        symbol = str(ticket or "").strip()
        position = next(
            (row for row in self.positions() if str(row.get("ticket")) == symbol), None
        )
        if position is None:
            return {"ok": False, "ticket": symbol, "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"no Fyers position for {symbol!r}"]}
        quantity = float(position["volume"])
        close_quantity = min(quantity, float(volume)) if volume and volume > 0 else quantity
        side = "sell" if position.get("type") == "buy" else "buy"
        payload = self._request("/orders/sync", method="POST", body={
            "symbol": symbol, "qty": int(round(close_quantity)), "type": 2,
            "side": -1 if side == "sell" else 1,
            "productType": str(self.config.get("productType") or "CNC").upper(),
            "limitPrice": 0, "stopPrice": 0, "disclosedQty": 0, "validity": "DAY",
            "offlineOrder": False,
            "orderTag": client_order_id(int(self.config.get("magic") or 0), "close")[:30],
            "isSliceOrder": False,
        })
        order_id = str((payload or {}).get("id") or "") if isinstance(payload, dict) else ""
        return {
            "ok": bool(order_id), "ticket": symbol, "symbol": symbol, "side": side,
            "volume": close_quantity, "requestedVolume": close_quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["Fyers returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        for row in self.orders():
            if str(row.get("ticket")) == order_id:
                return {"found": True, "ticket": order_id, "state": row.get("state"),
                        "remainingVolume": _num(row.get("volumeCurrent"))}
        return {"found": False}


__all__ = ["FyersAdapter"]
