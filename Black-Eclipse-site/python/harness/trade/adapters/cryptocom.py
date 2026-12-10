"""Crypto.com Exchange v1 adapter (spot).

Every call is an HTTP `POST /exchange/v1/{method}` with a JSON body
`{id, method, params, nonce[, api_key, sig]}`. Private methods add a signature
(documented):

  * sort every `params` key and concatenate `key + value` with no delimiters
    (recursing into nested objects/lists);
  * `sig = hex(HMAC-SHA256(secret, method + id + api_key + paramString + nonce))`.

Declared limits:

  * Spot only; `positions()` are non-zero wallet balances with the instrument
    `BASE_QUOTE` quoted in underscore form (`BTC_USDT`). A close is an opposite
    MARKET order, so a position ticket is the base asset.
  * All numbers are sent as strings (the exchange requires it).
  * Attached stop-loss/take-profit on one entry is refused (`STOP_UNSUPPORTED`);
    place a separate `STOP_LIMIT` order after the entry.
  * Ownership is `client_oid` (`eclipse-<magic>-…`); the kill switch only cancels
    Eclipse orders. No websocket stream.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import urllib.error
import urllib.request
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_CRYPTOCOM
from .credentials import parse_key_pair, resolve_secret_value, validate_http_url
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
    "Crypto.com spot has no attached stop/target on one entry; submit the entry, "
    "then a separate STOP_LIMIT order"
)

_id_counter = 0


def _next_id() -> int:
    global _id_counter
    _id_counter += 1
    return int(time.time() * 1000) * 1000 + (_id_counter % 1000)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


def _fmt(value: float) -> str:
    text = f"{float(value):.10f}".rstrip("0").rstrip(".")
    return text or "0"


def param_string(value: Any, level: int = 0, max_level: int = 3) -> str:
    """Crypto.com's signing parameter string: sorted key+value, no delimiters."""
    if level >= max_level:
        return str(value)
    if isinstance(value, dict):
        out = ""
        for key in sorted(value):
            out += str(key)
            child = value[key]
            if child is None:
                out += "null"
            elif isinstance(child, (dict, list)):
                out += param_string(child, level + 1)
            else:
                out += str(child)
        return out
    if isinstance(value, list):
        return "".join(param_string(item, level + 1) for item in value)
    return str(value)


def sign_request(
    secret: str, method: str, request_id: Any, api_key: str, params: dict[str, Any], nonce: Any
) -> str:
    payload = f"{method}{request_id}{api_key}{param_string(params)}{nonce}"
    return hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()


class CryptocomAdapter(TradingAdapter):
    kind = KIND_CRYPTOCOM

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── credentials / http ──────────────────────────────────────────────────
    def _credentials(self) -> tuple[str, str]:
        raw = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="CRYPTOCOM_CREDENTIALS",
            label="Crypto.com API key/secret",
        )
        if not raw:
            raise AdapterUnavailable(
                "CRYPTOCOM_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret containing `KEY:SECRET`",
            )
        return parse_key_pair(raw)

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api.crypto.com/exchange/v1"),
            code="CRYPTOCOM_CONFIG",
            label="Crypto.com baseUrl",
        )

    def _request(self, method: str, params: Optional[dict[str, Any]] = None,
                 *, private: bool = True) -> Any:
        body: dict[str, Any] = {
            "id": _next_id(),
            "method": method,
            "params": dict(params or {}),
            "nonce": int(time.time() * 1000),
        }
        if private:
            key, secret = self._credentials()
            body["api_key"] = key
            body["sig"] = sign_request(
                secret, method, body["id"], key, body["params"], body["nonce"]
            )
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
        request = urllib.request.Request(
            f"{self._base()}/{method}",
            data=data,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=_TIMEOUT) as response:
                text = response.read(4_000_000)
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                parsed = json.loads(exc.read() or b"{}")
                if isinstance(parsed, dict) and parsed.get("message"):
                    detail = f": {parsed.get('message')}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code == 401:
                raise AdapterUnavailable("CRYPTOCOM_UNAUTHORIZED", "Crypto.com rejected the API key") from exc
            if exc.code == 429:
                raise AdapterUnavailable("CRYPTOCOM_RATE_LIMITED", "Crypto.com rate limit reached") from exc
            raise AdapterUnavailable(
                "CRYPTOCOM_HTTP", f"Crypto.com returned HTTP {exc.code}{detail}"
            ) from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("CRYPTOCOM_UNREACHABLE", "Crypto.com is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("CRYPTOCOM_TIMEOUT", "Crypto.com timed out") from exc
        try:
            payload = json.loads(text or b"null")
        except ValueError as exc:
            raise AdapterUnavailable("CRYPTOCOM_BAD_JSON", "Crypto.com returned invalid JSON") from exc
        code = payload.get("code") if isinstance(payload, dict) else None
        if code not in (None, 0):
            raise AdapterUnavailable(
                "CRYPTOCOM_API_ERROR",
                f"Crypto.com error {code}: {payload.get('message') or 'unknown'}",
            )
        return payload.get("result") if isinstance(payload, dict) else payload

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

    def _accounts(self) -> list[dict[str, Any]]:
        result = self._request("private/get-account-summary")
        rows = result.get("accounts") if isinstance(result, dict) else None
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    def account(self) -> dict[str, Any]:
        rows = self._accounts()
        preferred = str(self.config.get("currency") or "USDT").upper()
        match = next(
            (row for row in rows if str(row.get("currency")).upper() == preferred), None
        )
        if match is not None:
            balance = _num(match.get("balance"))
            available = _num(match.get("available"))
        else:
            balance = sum(_num(row.get("balance")) for row in rows)
            available = sum(_num(row.get("available")) for row in rows)
        return {
            "login": 0,
            "mode": "real",
            "server": "cryptocom",
            "company": "Crypto.com",
            "currency": preferred,
            "balance": balance,
            "equity": balance,
            "margin": 0.0,
            "marginFree": available,
            "marginLevel": 0.0,
            "profit": 0.0,
            "leverage": 1.0,
            "marginMode": "spot",
            "tradeAllowed": True,
            "expertAllowed": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for row in self._accounts():
            quantity = _num(row.get("balance"))
            if quantity == 0:
                continue
            out.append({
                "ticket": str(row.get("currency") or "").upper(),
                "symbol": str(row.get("currency") or "").upper(),
                "side": "buy",
                "volume": quantity,
                "openPrice": 0.0,
                "currentPrice": 0.0,
                "stopLoss": None,
                "takeProfit": None,
                "profit": 0.0,
                "swap": 0.0,
                "magic": int(self.config.get("magic") or 0),
                "comment": "cryptocom spot balance (not marked to market)",
                "openedAt": int(time.time() * 1000),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        result = self._request("private/get-open-orders")
        rows = result.get("data") if isinstance(result, dict) else None
        out: list[dict[str, Any]] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            quantity = _num(row.get("quantity"))
            filled = _num(row.get("cumulative_quantity"))
            out.append({
                "ticket": str(row.get("order_id") or ""),
                "symbol": str(row.get("instrument_name") or "").upper(),
                "type": str(row.get("type") or ""),
                "volumeCurrent": max(0.0, quantity - filled),
                "openPrice": _num(row.get("price")),
                "currentPrice": _num(row.get("avg_price")),
                "stopLoss": None,
                "takeProfit": None,
                "state": str(row.get("status") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("client_oid") or ""),
                "placedAt": int(_num(row.get("create_time"))),
                "clientOrderId": str(row.get("client_oid") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        instrument = str(symbol or "").strip().upper()
        if not instrument:
            raise AdapterUnavailable("CRYPTOCOM_SYMBOL", "a symbol is required (e.g. BTC_USDT)")
        result = self._request(
            "public/get-tickers", {"instrument_name": instrument}, private=False
        )
        rows = result.get("data") if isinstance(result, dict) else None
        row = rows[0] if rows and isinstance(rows[0], dict) else None
        if row is None or row.get("k") in (None, ""):
            raise AdapterUnavailable("CRYPTOCOM_NO_QUOTE", f"Crypto.com has no quote for {instrument}")
        last = _num(row.get("k"))
        return {
            "symbol": instrument, "requestedSymbol": symbol,
            "bid": _num(row.get("b"), last), "ask": _num(row.get("a"), last),
            "last": last, "spreadPoints": None, "digits": 8, "point": 0.00000001,
            "stopsLevelPoints": 0, "serverTimeMs": int(time.time() * 1000),
            "provider": "cryptocom",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        instrument = str(symbol or "").strip().upper()
        if not instrument:
            raise AdapterUnavailable("CRYPTOCOM_SYMBOL", "a symbol is required")
        result = self._request("public/get-instruments", {}, private=False)
        rows = result.get("data") if isinstance(result, dict) else None
        row = next(
            (item for item in rows or []
             if isinstance(item, dict) and str(item.get("instrument_name")).upper() == instrument),
            None,
        )
        if row is None:
            raise AdapterUnavailable("CRYPTOCOM_NO_SYMBOL", f"Crypto.com lists no {instrument!r}")
        return {
            "symbol": instrument, "requestedSymbol": symbol,
            "description": f"{row.get('base_currency')}/{row.get('quote_currency')}",
            "path": "spot",
            "tradeMode": "full" if row.get("tradable", True) else "disabled",
            "digits": 8, "point": _num(row.get("price_tick_size")) or 0.00000001,
            "tickSize": _num(row.get("price_tick_size")),
            "tickValue": _num(row.get("price_tick_size")),
            "currencyBase": str(row.get("base_currency") or ""),
            "currencyProfit": str(row.get("quote_currency") or ""),
            "currencyMargin": str(row.get("quote_currency") or ""),
            "contractSize": 1.0, "volumeMin": _num(row.get("min_quantity")),
            "volumeMax": 0.0, "volumeStep": _num(row.get("quantity_increment")),
            "notionalMin": 0.0, "stopsLevelPoints": 0, "freezeLevelPoints": 0,
            "spreadPoints": None, "sessionsAvailable": True,
            "sessionNote": "Crypto.com spot trades continuously",
            "retrievedAt": time.time(), "provider": "cryptocom",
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
            else (_num(quote.get("ask")) if intent.side == "buy" else _num(quote.get("bid")))
        )
        extra: dict[str, Any] = {"venue": "cryptocom", "stopSupported": False}
        if intent.order_type == "stop":
            reasons.append(
                "Crypto.com places stop entries as a separate STOP_LIMIT order; "
                "submit a limit/market entry and a dedicated stop order instead"
            )
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        if intent.stop_loss is not None or intent.take_profit is not None:
            reasons.append(_STOP_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        if info.get("tradeMode") != "full":
            reasons.append(f"Crypto.com reports {intent.symbol} as not tradable")
        return build_preview(
            intent, account=account, quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self.positions()), reasons=reasons,
            digits=int(info.get("digits") or 8), volume_step=step,
            volume_min=_num(info.get("volumeMin")), volume_max=_num(info.get("volumeMax")),
            extra=extra,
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
        params: dict[str, Any] = {
            "instrument_name": str(intent.symbol).upper(),
            "side": "BUY" if intent.side == "buy" else "SELL",
            "type": "LIMIT" if intent.order_type in ("limit", "stop") else "MARKET",
            "quantity": _fmt(volume),
            "client_oid": tag,
        }
        if intent.order_type in ("limit", "stop"):
            params["price"] = _fmt(price)
        result = self._request("private/create-order", params)
        order_id = str((result or {}).get("order_id") or "") if isinstance(result, dict) else ""
        if not order_id:
            raise AdapterUnavailable("CRYPTOCOM_BAD_RESPONSE", "Crypto.com returned no order id")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode="0", retcode_name="ACCEPTED", comment=tag, reasons=[],
            account=preview.get("account") or {}, clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        instrument = next(
            (row.get("symbol") for row in self.orders() if str(row.get("ticket")) == order_id),
            None,
        )
        if instrument is None:
            return {"ok": False, "ticket": order_id, "retcodeName": "ORDER_NOT_FOUND",
                    "reasons": [f"Crypto.com has no open order {order_id}"]}
        try:
            self._request("private/cancel-order",
                          {"instrument_name": instrument, "order_id": order_id})
        except AdapterUnavailable as exc:
            return {"ok": False, "ticket": order_id, "retcodeName": "CANCEL_FAILED",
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
        asset = str(ticket or "").strip().upper()
        if not asset:
            return {"ok": False, "ticket": ticket, "retcodeName": "INVALID_SYMBOL",
                    "reasons": ["pass the base asset (e.g. BTC) to close a spot balance"]}
        quote = quote_preference(self.config, ("USDT", "USD", "USDC", "BTC", "ETH"))[0]
        instrument = f"{asset}_{quote}"
        available = next(
            (_num(row.get("available")) for row in self._accounts()
             if str(row.get("currency")).upper() == asset),
            0.0,
        )
        quantity = float(volume) if volume and volume > 0 else available
        if quantity <= 0:
            return {"ok": False, "ticket": instrument, "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"Crypto.com reports no available {asset} balance to close"]}
        result = self._request("private/create-order", {
            "instrument_name": instrument, "side": "SELL", "type": "MARKET",
            "quantity": _fmt(quantity),
            "client_oid": client_order_id(int(self.config.get("magic") or 0), "close"),
        })
        order_id = str((result or {}).get("order_id") or "") if isinstance(result, dict) else ""
        return {
            "ok": bool(order_id), "ticket": instrument, "symbol": instrument, "side": "sell",
            "volume": quantity, "requestedVolume": quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["Crypto.com returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        result = self._request("private/get-order-detail", {"order_id": order_id})
        row = result if isinstance(result, dict) else {}
        if not row or not row.get("order_id"):
            return {"found": False}
        return {
            "found": True, "ticket": order_id, "state": row.get("status"),
            "filledVolume": _num(row.get("cumulative_quantity")),
            "avgPrice": _num(row.get("avg_price")),
        }


__all__ = ["CryptocomAdapter", "param_string", "sign_request"]
