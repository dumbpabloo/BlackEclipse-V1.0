"""moomoo (Futu) live adapter over a local **OpenD** gateway.

moomoo has no public REST order API. Its live path is the Futu OpenAPI: the
operator runs the OpenD daemon (downloaded from moomoo/Futu, logged into their
account) on loopback, and the `futu` Python SDK (`pip install futu-api`) talks to
it over protobuf. This adapter is therefore an **attach** kind, exactly like MT5:

  * `availability()` only reports whether the `futu` SDK imports on this host;
  * construction never connects; every read opens a short-lived context and
    closes it in `finally`;
  * a missing OpenD / logged-out account is a named `MOOMOO_*` refusal, never a
    guessed success.

Declared limits (nothing is invented):

  * Securities only (US/HK/CN/SG/JP/AU/CA). The account is chosen by `accountId`
    (recommended) or index 0; `trd_env` is `SIMULATE` for a demo connection and
    `REAL` for a live one (the service injects the connection mode).
  * Attached stop-loss/take-profit on a *securities* entry is refused
    (`STOP_UNSUPPORTED`); place the entry, then a separate stop order. A
    `stop` entry maps to OpenD's `STOP` order type with the trigger in
    `aux_price`.
  * Ownership uses the order `remark` (`eclipse-<magic>-…`); `cancel_all` only
    cancels orders whose remark carries the connection magic.
  * `get_market_snapshot` is the quote source; no websocket stream.

Config (all non-secret): `host` (default 127.0.0.1), `port` (default 11111),
`market` (default US), `securityFirm` (default FUTUINC), `accountId`, optional
`credentialRef` naming the trade-unlock password secret (only needed when OpenD
is not unlocked in its GUI).
"""

from __future__ import annotations

import importlib
import time
import urllib.parse
from typing import Any, Optional

from ..adapter import AdapterUnavailable, TradingAdapter
from ..model import KIND_MOOMOO_LIVE
from .credentials import resolve_secret_value
from .orders import build_preview, build_result, client_order_id, owns_order, step_volume

_MARKET_ATTR = {
    "US": "US", "HK": "HK", "CN": "CN", "SG": "SG",
    "JP": "JP", "AU": "AU", "CA": "CA",
}
_FIRM_ATTR = {
    "futusecurities": "FUTUSECURITIES",
    "futuinc": "FUTUINC",
    "moomoo": "MOOMOO",
    "futusg": "FUTUSG",
    "futuau": "FUTUAU",
    "futuca": "FUTUCA",
    "futujp": "FUTUJP",
    "moomoojp": "MOOMOOJP",
}
_STOP_REASON = (
    "a moomoo securities entry cannot carry an attached stop loss or take "
    "profit in one call; place the entry, then a separate stop order"
)
_NOT_MODIFY = (
    "moomoo securities positions have no position-level stop/target to edit; "
    "place or cancel a separate order instead"
)


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


def _records(data: Any) -> list[dict[str, Any]]:
    """futu returns a pandas DataFrame on success and a str on failure."""
    if data is None:
        return []
    if isinstance(data, list):
        return [row for row in data if isinstance(row, dict)]
    to_dict = getattr(data, "to_dict", None)
    if callable(to_dict):
        try:
            rows = to_dict("records")
        except Exception:  # noqa: BLE001 - a shape we cannot read is empty
            return []
        return [row for row in rows if isinstance(row, dict)]
    return []


def _first(data: Any) -> Optional[dict[str, Any]]:
    rows = _records(data)
    return rows[0] if rows else None


def _fail(data: Any, code: str, label: str) -> None:
    """OpenD returns a human string on error; turn it into a named refusal."""
    if isinstance(data, str):
        raise AdapterUnavailable(code, f"{label}: {data}")
    if data is None:
        raise AdapterUnavailable(code, label)


class MoomooLiveAdapter(TradingAdapter):
    kind = KIND_MOOMOO_LIVE

    # ── dependency / context helpers ────────────────────────────────────────
    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        try:
            importlib.import_module("futu")
        except Exception:  # noqa: BLE001 - any import failure is "not installed"
            return False, "the `futu` SDK is not installed (pip install futu-api)"
        return True, None

    def _futu(self) -> Any:
        try:
            return importlib.import_module("futu")
        except Exception as exc:  # noqa: BLE001
            raise AdapterUnavailable(
                "MOOMOO_SDK_MISSING",
                "the `futu` SDK is not installed (pip install futu-api)",
            ) from exc

    def _market(self, futu: Any) -> Any:
        key = str(self.config.get("market") or "US").strip().upper()
        attr = _MARKET_ATTR.get(key, "US")
        return getattr(futu.TrdMarket, attr, futu.TrdMarket.US)

    def _firm(self, futu: Any) -> Any:
        key = str(self.config.get("securityFirm") or "FUTUINC").strip().lower()
        attr = _FIRM_ATTR.get(key, "FUTUINC")
        return getattr(futu.SecurityFirm, attr, futu.SecurityFirm.FUTUINC)

    def _env(self, futu: Any) -> Any:
        mode = str(self.config.get("mode") or "demo").strip().lower()
        return futu.TrdEnv.REAL if mode == "live" else futu.TrdEnv.SIMULATE

    def _acc_id(self) -> int:
        try:
            return int(self.config.get("accountId") or 0)
        except (TypeError, ValueError):
            return 0

    def _endpoint(self) -> urllib.parse.ParseResult:
        """`host`/`port` win; an `http://host:port` baseUrl is the fallback."""
        raw = str(self.config.get("baseUrl") or "").strip()
        if raw:
            if "://" not in raw:
                raw = f"http://{raw}"
            try:
                return urllib.parse.urlparse(raw)
            except ValueError:
                return urllib.parse.ParseResult("", "", "", "", "", "")
        return urllib.parse.ParseResult("", "", "", "", "", "")

    def _host(self) -> str:
        explicit = str(self.config.get("host") or "").strip()
        if explicit:
            return explicit
        return self._endpoint().hostname or "127.0.0.1"

    def _port(self) -> int:
        explicit = self.config.get("port")
        try:
            port = int(explicit) if explicit not in (None, "") else (
                self._endpoint().port or 11111
            )
        except (TypeError, ValueError):
            port = 11111
        return port if 0 < port < 65536 else 11111

    def _trade_ctx(self) -> tuple[Any, Any]:
        futu = self._futu()
        try:
            ctx = futu.OpenSecTradeContext(
                filter_trdmarket=self._market(futu),
                host=self._host(),
                port=self._port(),
                security_firm=self._firm(futu),
            )
        except Exception as exc:  # noqa: BLE001 - OpenD down is a named refusal
            raise AdapterUnavailable(
                "MOOMOO_OPEND_UNREACHABLE",
                f"could not open moomoo OpenD at {self._host()}:{self._port()}: {exc}",
            ) from exc
        return futu, ctx

    def _quote_ctx(self) -> tuple[Any, Any]:
        futu = self._futu()
        try:
            ctx = futu.OpenQuoteContext(host=self._host(), port=self._port())
        except Exception as exc:  # noqa: BLE001
            raise AdapterUnavailable(
                "MOOMOO_OPEND_UNREACHABLE",
                f"could not open the moomoo quote gateway at {self._host()}:{self._port()}: {exc}",
            ) from exc
        return futu, ctx

    def _unlock(self, futu: Any, ctx: Any) -> None:
        """Live trading must be unlocked; a GUI-unlocked OpenD needs no secret."""
        ref = str(self.config.get("credentialRef") or "").strip()
        if not ref:
            return
        value = resolve_secret_value(
            ref, code="MOOMOO_UNLOCK_SECRET", label="moomoo trade-unlock password"
        )
        if not value:
            return
        ret, data = ctx.unlock_trade(value)
        if ret != futu.RET_OK:
            _fail(data, "MOOMOO_UNLOCK_FAILED", "OpenD refused the trade unlock")

    def _call(self, ctx: Any, code: str, label: str, method: str, **kwargs: Any) -> Any:
        ret, data = getattr(ctx, method)(**kwargs)
        futu = self._futu()
        if ret != futu.RET_OK:
            _fail(data, code, label)
        return data

    # ── reads ───────────────────────────────────────────────────────────────
    def probe(self) -> dict[str, Any]:
        try:
            account = self.account()
        except AdapterUnavailable as exc:
            return {
                "available": True, "connected": False, "code": exc.code,
                "reason": exc.reason,
                "terminal": {"api": "moomoo OpenD", "host": self._host(), "port": self._port()},
                "account": None, "warnings": [],
            }
        return {
            "available": True, "connected": True, "code": None, "reason": None,
            "terminal": {"api": "moomoo OpenD", "host": self._host(), "port": self._port()},
            "account": account, "warnings": [],
        }

    def account(self) -> dict[str, Any]:
        futu, ctx = self._trade_ctx()
        try:
            self._unlock(futu, ctx)
            env = self._env(futu)
            data = self._call(ctx, "MOOMOO_ACCOUNT", "account read failed", "accinfo_query",
                              trd_env=env, acc_id=self._acc_id())
        finally:
            ctx.close()
        row = _first(data) or {}
        total = _num(row.get("total_assets") or row.get("net_cash_power") or row.get("cash"))
        cash = _num(row.get("cash"))
        power = _num(row.get("power") or row.get("max_power_short"))
        return {
            "login": self._acc_id(),
            "mode": "real" if str(self.config.get("mode")).lower() == "live" else "demo",
            "server": "futu-opend",
            "company": "moomoo",
            "currency": str(row.get("currency") or "USD"),
            "balance": cash if cash else total,
            "equity": total,
            "margin": max(0.0, _num(row.get("market_val"))),
            "marginFree": power if power else cash,
            "marginLevel": 0.0,
            "profit": _num(row.get("unrealized_pl")),
            "leverage": 1.0,
            "marginMode": "cash",
            "tradeAllowed": True,
            "expertAllowed": True,
        }

    def positions(self) -> list[dict[str, Any]]:
        futu, ctx = self._trade_ctx()
        try:
            data = self._call(ctx, "MOOMOO_POSITIONS", "position read failed",
                              "position_list_query", trd_env=self._env(futu),
                              acc_id=self._acc_id())
        finally:
            ctx.close()
        out: list[dict[str, Any]] = []
        for row in _records(data):
            quantity = _num(row.get("qty"))
            if quantity == 0:
                continue
            short = str(row.get("position_side") or "").upper() == "SHORT"
            cost = _num(row.get("average_cost") or row.get("cost_price") or row.get("diluted_cost"))
            out.append({
                "ticket": str(row.get("position_id") or row.get("code") or ""),
                "symbol": str(row.get("code") or ""),
                "type": "sell" if short else "buy",
                "volume": abs(quantity),
                "priceOpen": cost,
                "priceCurrent": _num(row.get("nominal_price")),
                "profit": _num(row.get("pl_val")),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("stock_name") or "moomoo"),
            })
        return out

    def orders(self) -> list[dict[str, Any]]:
        futu, ctx = self._trade_ctx()
        try:
            data = self._call(ctx, "MOOMOO_ORDERS", "order read failed", "order_list_query",
                              trd_env=self._env(futu), acc_id=self._acc_id())
        finally:
            ctx.close()
        out: list[dict[str, Any]] = []
        for row in _records(data):
            quantity = _num(row.get("qty"))
            dealt = _num(row.get("dealt_qty"))
            out.append({
                "ticket": str(row.get("order_id") or ""),
                "symbol": str(row.get("code") or ""),
                "type": str(row.get("order_type") or ""),
                "volumeCurrent": max(0.0, quantity - dealt),
                "openPrice": _num(row.get("price")),
                "currentPrice": _num(row.get("dealt_avg_price")),
                "stopLoss": None,
                "takeProfit": None,
                "state": str(row.get("order_status") or ""),
                "magic": int(self.config.get("magic") or 0),
                "comment": str(row.get("remark") or ""),
                "placedAt": _num(row.get("create_time")),
                "clientOrderId": str(row.get("remark") or ""),
            })
        return out

    def deals_since(self, since_ms: int) -> list[dict[str, Any]]:
        futu, ctx = self._trade_ctx()
        try:
            data = self._call(ctx, "MOOMOO_DEALS", "deal read failed", "deal_list_query",
                              trd_env=self._env(futu), acc_id=self._acc_id())
        finally:
            ctx.close()
        out: list[dict[str, Any]] = []
        for row in _records(data):
            created = str(row.get("create_time") or "")
            parsed = 0
            for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
                try:
                    parsed = int(time.mktime(time.strptime(created, fmt)) * 1000)
                    break
                except (ValueError, OverflowError):
                    continue
            if parsed and parsed < int(since_ms or 0):
                continue
            out.append({
                "ticket": str(row.get("deal_id") or ""),
                "symbol": str(row.get("code") or ""),
                "side": "buy" if str(row.get("trd_side") or "").upper() == "BUY" else "sell",
                "volume": _num(row.get("qty")),
                "price": _num(row.get("price")),
                "time": parsed,
                "clientOrderId": str(row.get("order_id") or ""),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        code = str(symbol or "").strip().upper()
        if not code:
            raise AdapterUnavailable("MOOMOO_SYMBOL", "a code is required (e.g. US.AAPL)")
        futu, ctx = self._quote_ctx()
        try:
            ret, data = ctx.get_market_snapshot([code])
        finally:
            ctx.close()
        if ret != futu.RET_OK:
            _fail(data, "MOOMOO_NO_QUOTE", f"no snapshot for {code}")
        row = _first(data) or {}
        last = _num(row.get("last_price"))
        bid = _num(row.get("bid_price"), last)
        ask = _num(row.get("ask_price"), last)
        return {
            "symbol": code,
            "requestedSymbol": symbol,
            "bid": bid,
            "ask": ask,
            "last": last,
            "spreadPoints": None,
            "digits": 2,
            "point": 0.01,
            "stopsLevelPoints": 0,
            "serverTimeMs": int(time.time() * 1000),
            "provider": "moomoo",
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        code = str(symbol or "").strip().upper()
        if not code:
            raise AdapterUnavailable("MOOMOO_SYMBOL", "a code is required")
        return {
            "symbol": code,
            "requestedSymbol": symbol,
            "description": str(self.config.get("market") or "US"),
            "path": "securities",
            "tradeMode": "full",
            "digits": 2,
            "point": 0.01,
            "tickSize": 0.01,
            "tickValue": 0.01,
            "currencyBase": "USD",
            "currencyProfit": "USD",
            "currencyMargin": "USD",
            "contractSize": 1.0,
            "volumeMin": 1.0,
            "volumeMax": 0.0,
            "volumeStep": 1.0,
            "notionalMin": 0.0,
            "stopsLevelPoints": 0,
            "freezeLevelPoints": 0,
            "spreadPoints": None,
            "sessionsAvailable": True,
            "sessionNote": "moomoo reports sessions through OpenD",
            "retrievedAt": time.time(),
            "provider": "moomoo",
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
        extra: dict[str, Any] = {"venue": "moomoo", "stopSupported": False}
        if intent.stop_loss is not None or intent.take_profit is not None:
            reasons.append(_STOP_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
        return build_preview(
            intent, account=account, quote=quote, volume=volume, price=price,
            contract_size=1.0, margin=max(0.0, volume * price),
            open_positions=len(self.positions()), reasons=reasons,
            digits=int(info.get("digits") or 2), volume_step=step,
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
                reasons=preview.get("reasons") or [],
                account=preview.get("account") or {},
            )
        volume = float(preview["volume"])
        tag = client_order_id(intent.magic, intent.digest)
        futu, ctx = self._trade_ctx()
        try:
            self._unlock(futu, ctx)
            order_type = {
                "market": futu.OrderType.MARKET,
                "limit": futu.OrderType.NORMAL,
                "stop": futu.OrderType.STOP,
            }[str(intent.order_type)]
            kwargs: dict[str, Any] = dict(
                price=float(preview["price"]),
                qty=volume,
                code=str(intent.symbol).upper(),
                trd_side=futu.TrdSide.BUY if intent.side == "buy" else futu.TrdSide.SELL,
                order_type=order_type,
                trd_env=self._env(futu),
                acc_id=self._acc_id(),
                remark=tag,
                time_in_force=(
                    futu.TimeInForce.DAY
                    if str(intent.time_in_force) == "day"
                    else futu.TimeInForce.GTC
                ),
            )
            if str(intent.order_type) == "stop":
                kwargs["aux_price"] = float(intent.price)
            ret, data = ctx.place_order(**kwargs)
        finally:
            ctx.close()
        if ret != futu.RET_OK:
            _fail(data, "MOOMOO_ORDER", "moomoo refused the order")
        row = _first(data) or {}
        if not row.get("order_id"):
            raise AdapterUnavailable("MOOMOO_BAD_RESPONSE", "moomoo returned no order id")
        status = str(row.get("order_status") or "SUBMITTED").upper()
        filled = _num(row.get("dealt_qty"))
        return build_result(
            ok=True, status="FILLED" if filled else "placed",
            symbol=row.get("code") or intent.symbol, side=intent.side,
            order_type=intent.order_type, volume=volume,
            fill_volume=filled or None,
            price=_num(row.get("dealt_avg_price")) or preview["price"],
            ticket=str(row.get("order_id")), retcode=status, retcode_name=status,
            comment=str(row.get("remark") or tag), reasons=[],
            account=preview.get("account") or {}, clientOrderId=tag,
        )

    def cancel_order(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        futu, ctx = self._trade_ctx()
        try:
            ret, data = ctx.modify_order(
                modify_order_op=futu.ModifyOrderOp.CANCEL,
                order_id=order_id, qty=0, price=0,
                trd_env=self._env(futu), acc_id=self._acc_id(),
            )
        finally:
            ctx.close()
        if ret != futu.RET_OK:
            reason = str(data) if isinstance(data, str) else "cancel failed"
            return {
                "ok": False, "ticket": order_id, "retcodeName": "ORDER_NOT_FOUND",
                "reasons": [reason],
            }
        return {"ok": True, "ticket": order_id, "retcode": 200,
                "retcodeName": "CANCELLED", "reasons": []}

    def cancel_all(self, magic: int) -> dict[str, Any]:
        results: list[dict[str, Any]] = []
        for row in self.orders():
            if not owns_order(row.get("comment"), magic):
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
        code = str(ticket or "").strip().upper()
        position = next(
            (row for row in self.positions()
             if code in (str(row.get("ticket")), str(row.get("symbol")))),
            None,
        )
        if position is None:
            return {"ok": False, "ticket": code, "retcode": 404,
                    "retcodeName": "POSITION_NOT_FOUND",
                    "reasons": [f"no moomoo position {code!r}"]}
        quantity = float(position["volume"])
        close_volume = min(quantity, float(volume)) if volume and volume > 0 else quantity
        side = "sell" if str(position.get("type")) == "buy" else "buy"
        futu, ctx = self._trade_ctx()
        try:
            self._unlock(futu, ctx)
            ret, data = ctx.place_order(
                price=0.0, qty=close_volume,
                code=str(position.get("symbol")),
                trd_side=futu.TrdSide.SELL if side == "sell" else futu.TrdSide.BUY,
                order_type=futu.OrderType.MARKET,
                trd_env=self._env(futu), acc_id=self._acc_id(),
                remark=client_order_id(int(self.config.get("magic") or 0), "close"),
            )
        finally:
            ctx.close()
        if ret != futu.RET_OK:
            _fail(data, "MOOMOO_CLOSE", "moomoo refused the close")
        row = _first(data) or {}
        return {
            "ok": True, "ticket": str(row.get("order_id") or code),
            "symbol": position.get("symbol"), "side": side,
            "volume": _num(row.get("dealt_qty")) or close_volume,
            "requestedVolume": close_volume,
            "price": _num(row.get("dealt_avg_price")),
            "retcodeName": "CLOSED" if _num(row.get("dealt_qty")) else "CLOSING",
            "reasons": [],
        }

    def order_status(self, ticket: Any) -> dict[str, Any]:
        order_id = str(ticket)
        for row in self.orders():
            if str(row.get("ticket")) == order_id:
                return {
                    "found": True,
                    "ticket": order_id,
                    "state": row.get("state"),
                    "stateName": row.get("state"),
                    "remainingVolume": _num(row.get("volumeCurrent")),
                    "avgPrice": _num(row.get("currentPrice")),
                }
        return {"found": False}

    def modify_position(
        self, ticket: Any, stop_loss: float | None = None,
        take_profit: float | None = None,
    ) -> dict[str, Any]:
        return {"ok": False, "ticket": ticket, "retcode": None,
                "retcodeName": "MODIFY_NOT_SUPPORTED", "reasons": [_NOT_MODIFY]}

    def modify_order(
        self, ticket: Any, price: float | None = None,
        stop_loss: float | None = None, take_profit: float | None = None,
    ) -> dict[str, Any]:
        futu, ctx = self._trade_ctx()
        try:
            ret, data = ctx.modify_order(
                modify_order_op=futu.ModifyOrderOp.NORMAL,
                order_id=str(ticket), qty=0,
                price=float(price or 0),
                trd_env=self._env(futu), acc_id=self._acc_id(),
            )
        finally:
            ctx.close()
        if ret != futu.RET_OK:
            return {"ok": False, "ticket": ticket, "retcodeName": "ORDER_MODIFY_FAILED",
                    "reasons": [str(data) if isinstance(data, str) else "modify failed"]}
        return {"ok": True, "ticket": ticket, "retcodeName": "MODIFIED", "reasons": []}


__all__ = ["MoomooLiveAdapter"]
