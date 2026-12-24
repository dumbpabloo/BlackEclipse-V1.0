"""KuCoin spot adapter: reads AND real order execution.

Authentication (documented):
  * `KC-API-SIGN = base64(HMAC-SHA256(secret, timestamp + METHOD + endpoint + body))`
    where the body is the exact JSON sent for POST and empty for GET/DELETE;
  * `KC-API-PASSPHRASE = base64(HMAC-SHA256(secret, passphrase))`;
  * `KC-API-KEY-VERSION` names the key version (`2` or `3`), configurable.

Declared limits:

  * Spot only. `positions()` are non-zero balances (no margin/futures); a close is
    an opposite MARKET order, so a position ticket is the asset and a close needs
    the pair (`BTC-USDT`, resolved from `quoteAsset`).
  * A market BUY is sized in quote currency (`funds`), a market SELL in base
    (`size`); the adapter converts the base quantity at the preview price.
  * No attached stops (a spot entry refuses `stop_loss`/`take_profit`); a `stop`
    entry is a separate limit order. No websocket stream.
  * Ownership is `clientOid` (`eclipse-<magic>-…`), so the kill switch never
    cancels a manual order.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_KUCOIN
from .credentials import resolve_secret_value, validate_http_url
from .orders import (
    account_mode,
    build_preview,
    build_result,
    client_order_id,
    owns_order,
    quote_preference,
    step_volume,
)

_TIMEOUT = 15
_STOP_REASON = (
    "KuCoin spot has no attached stop/target; submit the entry, then a separate "
    "stop order on the filled position"
)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


def _fmt(value: float) -> str:
    text = f"{float(value):.10f}".rstrip("0").rstrip(".")
    return text or "0"


def sign_message(secret: str, plain: str) -> str:
    """KuCoin's signature: base64 of HMAC-SHA256 (not hex)."""
    digest = hmac.new(secret.encode("utf-8"), plain.encode("utf-8"), hashlib.sha256).digest()
    return base64.b64encode(digest).decode("ascii")


class KucoinAdapter(TradingAdapter):
    ENVIRONMENT_DISCRIMINATOR = "base-url"
    kind = KIND_KUCOIN

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        return True, None

    # ── credentials / http ──────────────────────────────────────────────────
    def _credentials(self) -> tuple[str, str, str]:
        raw = resolve_secret_value(
            str(self.config.get("credentialRef") or ""),
            code="KUCOIN_CREDENTIALS",
            label="KuCoin key:secret:passphrase",
        )
        if not raw:
            raise AdapterUnavailable(
                "KUCOIN_CREDENTIALS",
                "set credentialRef to the NAME of an env var/secret holding "
                "`KEY:SECRET:PASSPHRASE`",
            )
        key, sep1, rest = raw.strip().partition(":")
        secret, sep2, passphrase = rest.partition(":")
        if not (sep1 and sep2 and key.strip() and secret.strip() and passphrase.strip()):
            raise AdapterUnavailable(
                "KUCOIN_CREDENTIALS", "the KuCoin credential must be `KEY:SECRET:PASSPHRASE`"
            )
        return key.strip(), secret.strip(), passphrase.strip()

    def _base(self) -> str:
        return validate_http_url(
            str(self.config.get("baseUrl") or "https://api.kucoin.com"),
            code="KUCOIN_CONFIG",
            label="KuCoin baseUrl",
        )

    def _request(
        self,
        path: str,
        *,
        method: str = "GET",
        params: Optional[dict[str, Any]] = None,
        body: Optional[dict[str, Any]] = None,
        signed: bool = True,
    ) -> Any:
        method = method.upper()
        query = urllib.parse.urlencode(
            {k: v for k, v in (params or {}).items() if v is not None}
        )
        endpoint = path + (f"?{query}" if query else "")
        body_text = json.dumps(body, separators=(",", ":")) if body else ""
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if signed:
            key, secret, passphrase = self._credentials()
            timestamp = str(int(time.time() * 1000))
            signature = sign_message(secret, timestamp + method + endpoint + body_text)
            headers.update({
                "KC-API-KEY": key,
                "KC-API-SIGN": signature,
                "KC-API-TIMESTAMP": timestamp,
                "KC-API-PASSPHRASE": sign_message(secret, passphrase),
                "KC-API-KEY-VERSION": str(self.config.get("keyVersion") or "2"),
            })
        data_bytes = body_text.encode("utf-8") if body_text else None
        request = urllib.request.Request(
            f"{self._base()}{endpoint}", data=data_bytes, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=_TIMEOUT) as response:
                text = response.read(4_000_000)
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                parsed = json.loads(exc.read() or b"{}")
                if isinstance(parsed, dict) and parsed.get("msg"):
                    detail = f": {parsed.get('msg')}"
            except Exception:  # noqa: BLE001 - the body is advisory
                detail = ""
            if exc.code in (401, 403):
                raise AdapterUnavailable("KUCOIN_UNAUTHORIZED", "KuCoin rejected the API key") from exc
            if exc.code == 429:
                raise AdapterUnavailable("KUCOIN_RATE_LIMITED", "KuCoin rate limit reached") from exc
            raise AdapterUnavailable("KUCOIN_HTTP", f"KuCoin returned HTTP {exc.code}{detail}") from exc
        except urllib.error.URLError as exc:
            raise AdapterUnavailable("KUCOIN_UNREACHABLE", "KuCoin is unreachable") from exc
        except TimeoutError as exc:
            raise AdapterUnavailable("KUCOIN_TIMEOUT", "KuCoin timed out") from exc
        try:
            payload = json.loads(text or b"null")
        except ValueError as exc:
            raise AdapterUnavailable("KUCOIN_BAD_JSON", "KuCoin returned invalid JSON") from exc
        code = str(payload.get("code")) if isinstance(payload, dict) else ""
        if code and code != "200000":
            raise AdapterUnavailable(
                "KUCOIN_API_ERROR",
                f"KuCoin error {code}: {payload.get('msg') or 'unknown'}",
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

    def _accounts(self) -> list[dict[str, Any]]:
        data = self._request("/api/v1/accounts")
        return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []

    def account(self) -> dict[str, Any]:
        rows = self._accounts()
        total = 0.0
        available = 0.0
        for row in rows:
            total += _num(row.get("balance"))
            available += _num(row.get("available"))
        return {
            "login": 0,
            "mode": account_mode(self._base()),
            "server": "kucoin",
            "company": "KuCoin",
            "currency": "USD",
            "balance": total,
            "equity": total,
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
                "comment": "kucoin spot balance (not marked to market)",
                "openedAt": int(time.time() * 1000),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        data = self._request("/api/v1/orders", params={"status": "active"})
        rows = data.get("items") if isinstance(data, dict) else None
        out: list[dict[str, Any]] = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict):
                continue
            out.append({
                "ticket": str(row.get("id") or ""),
                "symbol": str(row.get("symbol") or "").upper(),
                "type": str(row.get("type") or ""),
                "volumeCurrent": _num(row.get("size")) - _num(row.get("dealSize")),
                "openPrice": _num(row.get("price")),
                "currentPrice": 0.0,
                "stopLoss": None,
                "takeProfit": None,
                "state": str(row.get("isActive")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("clientOid") or ""),
                "placedAt": int(_num(row.get("createdAt"))),
                "clientOrderId": str(row.get("clientOid") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        pair = str(symbol or "").strip().upper()
        if not pair:
            raise AdapterUnavailable("KUCOIN_SYMBOL", "a symbol is required (e.g. BTC-USDT)")
        data = self._request(
            "/api/v1/market/orderbook/level1", params={"symbol": pair}, signed=False
        )
        if not isinstance(data, dict) or data.get("price") in (None, ""):
            raise AdapterUnavailable("KUCOIN_NO_QUOTE", f"KuCoin has no quote for {pair}")
        last = _num(data.get("price"))
        return {
            "symbol": pair, "requestedSymbol": symbol,
            "bid": _num(data.get("bestBid"), last), "ask": _num(data.get("bestAsk"), last),
            "last": last, "spreadPoints": None, "digits": 8, "point": 0.00000001,
            "stopsLevelPoints": 0, "serverTimeMs": int(time.time() * 1000),
            "provider": "kucoin",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        pair = str(symbol or "").strip().upper()
        if not pair:
            raise AdapterUnavailable("KUCOIN_SYMBOL", "a symbol is required")
        data = self._request("/api/v2/symbols", params={"symbol": pair}, signed=False)
        rows = data if isinstance(data, list) else []
        row = rows[0] if rows and isinstance(rows[0], dict) else None
        if row is None:
            raise AdapterUnavailable("KUCOIN_NO_SYMBOL", f"KuCoin lists no symbol {pair!r}")
        return {
            "symbol": str(row.get("symbol") or pair).upper(),
            "requestedSymbol": symbol,
            "description": f"{row.get('baseCurrency')}/{row.get('quoteCurrency')}",
            "path": "spot",
            "tradeMode": "full" if row.get("enableTrading") else "disabled",
            "digits": 8, "point": _num(row.get("priceIncrement")) or 0.00000001,
            "tickSize": _num(row.get("priceIncrement")),
            "tickValue": _num(row.get("priceIncrement")),
            "currencyBase": str(row.get("baseCurrency") or ""),
            "currencyProfit": str(row.get("quoteCurrency") or ""),
            "currencyMargin": str(row.get("quoteCurrency") or ""),
            "contractSize": 1.0, "volumeMin": _num(row.get("baseMinSize")),
            "volumeMax": _num(row.get("baseMaxSize")),
            "volumeStep": _num(row.get("baseIncrement")),
            "notionalMin": _num(row.get("quoteMinSize")),
            "stopsLevelPoints": 0, "freezeLevelPoints": 0, "spreadPoints": None,
            "sessionsAvailable": True, "sessionNote": "KuCoin spot trades continuously",
            "retrievedAt": time.time(), "provider": "kucoin",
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
        extra: dict[str, Any] = {"venue": "kucoin", "stopSupported": False}
        if intent.order_type == "stop":
            reasons.append(
                "KuCoin places stop entries through its separate stop-order API; "
                "submit a limit entry or a dedicated stop order instead"
            )
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        if intent.stop_loss is not None or intent.take_profit is not None:
            reasons.append(_STOP_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        if info.get("tradeMode") != "full":
            reasons.append(f"KuCoin reports {intent.symbol} as not tradable")
        return build_preview(
            intent, account=account, quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self.positions()), reasons=reasons,
            digits=int(info.get("digits") or 8), volume_step=step,
            volume_min=_num(info.get("volumeMin")), volume_max=_num(info.get("volumeMax")),
            extra=extra,
        )

    def _order_body(self, intent: Any, volume: float, price: float) -> dict[str, Any]:
        order_type = str(intent.order_type)
        body: dict[str, Any] = {
            "clientOid": client_order_id(intent.magic, intent.digest),
            "side": str(intent.side).lower(),
            "symbol": str(intent.symbol).upper(),
            "type": "limit" if order_type in ("limit", "stop") else "market",
        }
        if order_type in ("limit", "stop"):
            body["price"] = _fmt(price)
            body["size"] = _fmt(volume)
        elif intent.side == "buy":
            body["funds"] = _fmt(volume * price)
        else:
            body["size"] = _fmt(volume)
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
        data = self._request(
            "/api/v1/orders", method="POST", body=self._order_body(intent, volume, price)
        )
        order_id = str((data or {}).get("orderId") or "") if isinstance(data, dict) else ""
        if not order_id:
            raise AdapterUnavailable("KUCOIN_BAD_RESPONSE", "KuCoin returned no order id")
        return build_result(
            ok=True, status="placed", symbol=intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume, price=price, ticket=order_id,
            retcode="200000", retcode_name="ACCEPTED",
            comment=client_order_id(intent.magic, intent.digest), reasons=[],
            account=preview.get("account") or {},
            clientOrderId=client_order_id(intent.magic, intent.digest),
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        try:
            self._request(f"/api/v1/orders/{order_id}", method="DELETE")
        except AdapterUnavailable as exc:
            return {"ok": False, "ticket": order_id, "retcode": None,
                    "retcodeName": "ORDER_NOT_FOUND", "reasons": [exc.reason]}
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
        pair = f"{asset}-{quote}"
        available = next(
            (_num(row.get("available")) for row in self._accounts()
             if str(row.get("currency")).upper() == asset),
            0.0,
        )
        quantity = float(volume) if volume and volume > 0 else available
        if quantity <= 0:
            return {"ok": False, "ticket": pair, "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"KuCoin reports no available {asset} balance to close"]}
        data = self._request(
            "/api/v1/orders", method="POST",
            body={
                "clientOid": client_order_id(int(self.config.get("magic") or 0), "close"),
                "side": "sell", "symbol": pair, "type": "market", "size": _fmt(quantity),
            },
        )
        order_id = str((data or {}).get("orderId") or "") if isinstance(data, dict) else ""
        return {
            "ok": bool(order_id), "ticket": pair, "symbol": pair, "side": "sell",
            "volume": quantity, "requestedVolume": quantity, "orderTicket": order_id,
            "retcodeName": "CLOSING" if order_id else "REJECTED",
            "reasons": [] if order_id else ["KuCoin returned no close order id"],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        for row in self.orders():
            if str(row.get("ticket")) == order_id:
                return {"found": True, "ticket": order_id, "state": row.get("state"),
                        "remainingVolume": _num(row.get("volumeCurrent"))}
        return {"found": False}


__all__ = ["KucoinAdapter", "sign_message"]
