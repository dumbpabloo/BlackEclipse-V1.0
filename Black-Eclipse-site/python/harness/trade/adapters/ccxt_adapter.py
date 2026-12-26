"""Generic read-only crypto exchange adapter powered by CCXT.

Unlocks 100+ centralized exchanges, DEXs, and prediction markets beyond
Eclipse's 14 native crypto adapters without maintaining a separate 25-30 KB
signing/REST module per venue.

Design & safety invariants:
  * **Optional dependency.** `ccxt` is imported lazily. When it is not
    installed, `availability()` returns `(False, ...)` and boot is unaffected.
  * **Read + approval-gated execution (`TradingAdapter`).** This adapter
    reports `account`, `positions`, `orders`, `quote`, `symbol_info`, and
    `deals_since`, and implements `submit_order` / `cancel_order` through the
    same single-use approval chain as the native exchange adapters
    (`execution=True` in the registry).
  * **Keyless public mode works.** When `credentialRef` is omitted, `probe()`,
    `quote()`, and `symbol_info()` still work against public endpoints; private
    reads refuse honestly with `CCXT_AUTH_REQUIRED`.
  * **Honest errors.** Missing exchange IDs, unsupported sandbox mode, missing
    credentials, bad symbols, rate limits, and auth failures surface as named
    `AdapterUnavailable` errors. Secrets are never logged or returned.

Config keys:
  * `exchangeId` (required): CCXT exchange id (e.g. `hyperliquid`, `phemex`,
    `htx`, `poloniex`, `okx`, `bybit`).
  * `credentialRef` (optional): env var or `secret://...` ref holding
    `KEY:SECRET`, `KEY:SECRET:PASSPHRASE`, or a JSON object with
    `apiKey`/`secret` and optional `password`/`uid`.
  * `sandbox` (optional bool): enable CCXT sandbox/testnet mode when supported.
  * `defaultType` (optional): `spot`, `swap`, `future`, or `option`.
"""

from __future__ import annotations

import importlib.util
import json
from typing import Any, Optional

from ..adapter import AdapterUnavailable, BrokerAdapter, TradingAdapter
from ..model import KIND_CCXT
from .credentials import resolve_secret_value
from .orders import build_preview, build_result, client_order_id, owns_order


def _num(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return number if number == number else fallback


def _load_ccxt() -> Any:
    """Import `ccxt` lazily, or raise a clear `AdapterUnavailable`."""
    try:
        import ccxt  # type: ignore[import-not-found]  # noqa: PLC0415

        return ccxt
    except ImportError as exc:
        raise AdapterUnavailable(
            "CCXT_NOT_INSTALLED",
            "the optional `ccxt` package is not installed; install it with `pip install ccxt`",
        ) from exc


def list_supported_exchanges() -> list[str]:
    """Return all exchange IDs advertised by the installed `ccxt` package."""
    try:
        ccxt = _load_ccxt()
    except AdapterUnavailable:
        return []
    return list(getattr(ccxt, "exchanges", ()) or ())


def parse_ccxt_credentials(raw: str) -> dict[str, str]:
    """Parse `KEY:SECRET[:PASSPHRASE]` or JSON credentials for CCXT."""
    text = (raw or "").strip()
    if not text:
        raise AdapterUnavailable("CCXT_CREDENTIAL", "the credential value is empty")
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except ValueError as exc:
            raise AdapterUnavailable(
                "CCXT_CREDENTIAL", "the credential JSON is invalid"
            ) from exc
        if not isinstance(data, dict):
            raise AdapterUnavailable(
                "CCXT_CREDENTIAL", "the credential JSON must be an object"
            )
        api_key = str(data.get("apiKey") or data.get("key") or data.get("keyId") or "").strip()
        secret = str(data.get("secret") or data.get("secretKey") or data.get("apiSecret") or "").strip()
        if not api_key or not secret:
            raise AdapterUnavailable(
                "CCXT_CREDENTIAL",
                "the credential JSON needs `apiKey` (or `key`) and `secret`",
            )
        out: dict[str, str] = {"apiKey": api_key, "secret": secret}
        password = str(data.get("password") or data.get("passphrase") or "").strip()
        uid = str(data.get("uid") or data.get("customerId") or "").strip()
        if password:
            out["password"] = password
        if uid:
            out["uid"] = uid
        return out

    parts = [part.strip() for part in text.split(":")]
    if len(parts) < 2 or not parts[0] or not parts[1]:
        raise AdapterUnavailable(
            "CCXT_CREDENTIAL",
            "the credential must be `KEY:SECRET`, `KEY:SECRET:PASSPHRASE`, or a JSON object",
        )
    out = {"apiKey": parts[0], "secret": parts[1]}
    if len(parts) >= 3 and parts[2]:
        out["password"] = ":".join(parts[2:])
    return out


#: Explicit per-exchange execution allowlist. A CCXT exchange is strictly
#: read-only unless it appears here AND its observed API URL matches a known
#: sandbox/live host. Empty by default so no venue silently gains live trading
#: before per-venue parity tests and operator sign-off.
EXECUTION_ALLOWLIST: dict[str, dict[str, tuple[str, ...]]] = {}

_STOP_UNSUPPORTED_REASON = (
    "CCXT generic execution refuses attached stop_loss/take_profit so no venue "
    "drops a stop silently; submit the entry and place a separate stop order"
)


class CcxtAdapter(TradingAdapter):
    """Generic adapter supporting any exchange in `ccxt.exchanges`.

    Reads work on all 100+ CCXT venues. Execution methods are guarded by
    `EXECUTION_ALLOWLIST`, `ENVIRONMENT_DISCRIMINATOR`, `clientOrderId`
    ownership tags, and `STOP_UNSUPPORTED` refusals.
    """

    kind = KIND_CCXT
    ENVIRONMENT_DISCRIMINATOR = "ccxt:urls.api"

    def __init__(self, config: Optional[dict[str, Any]] = None) -> None:
        super().__init__(config)
        self._client: Any = None

    @classmethod
    def availability(cls) -> tuple[bool, Optional[str]]:
        if importlib.util.find_spec("ccxt") is None:
            return (
                False,
                "optional package `ccxt` is not installed (`pip install ccxt`)",
            )
        return True, None

    def _exchange_id(self) -> str:
        raw = str(self.config.get("exchangeId") or "").strip().lower()
        if not raw:
            raise AdapterUnavailable(
                "CCXT_EXCHANGE_REQUIRED",
                "connection config must specify `exchangeId` (e.g. `hyperliquid`, `okx`, `bybit`)",
            )
        return raw

    def _has_credentials(self) -> bool:
        return bool(str(self.config.get("credentialRef") or "").strip())

    def _require_credentials(self) -> None:
        if not self._has_credentials():
            raise AdapterUnavailable(
                "CCXT_AUTH_REQUIRED",
                f"CCXT venue {self._exchange_id()!r} requires `credentialRef` for private account reads",
            )

    def _build_client(self, *, require_auth: bool = False) -> Any:
        if require_auth:
            self._require_credentials()
        if self._client is not None:
            return self._client

        ccxt = _load_ccxt()
        exchange_id = self._exchange_id()
        if not hasattr(ccxt, exchange_id):
            raise AdapterUnavailable(
                "CCXT_EXCHANGE_UNKNOWN",
                f"unknown CCXT exchangeId {exchange_id!r}",
                detail={"exchangeId": exchange_id},
            )
        cls = getattr(ccxt, exchange_id)
        params: dict[str, Any] = {"enableRateLimit": True}
        default_type = str(self.config.get("defaultType") or "").strip().lower()
        if default_type:
            params["options"] = {"defaultType": default_type}
        base_url = str(self.config.get("baseUrl") or "").strip()
        if base_url:
            params["urls"] = {"api": base_url}

        cred_ref = str(self.config.get("credentialRef") or "").strip()
        if cred_ref:
            raw_secret = resolve_secret_value(
                cred_ref, code="CCXT_CREDENTIAL", label=f"CCXT ({exchange_id}) credential"
            )
            params.update(parse_ccxt_credentials(raw_secret or ""))

        client = cls(params)
        if bool(self.config.get("sandbox")):
            if not hasattr(client, "set_sandbox_mode"):
                raise AdapterUnavailable(
                    "CCXT_SANDBOX_UNSUPPORTED",
                    f"CCXT exchange {exchange_id!r} does not expose sandbox mode",
                )
            try:
                client.set_sandbox_mode(True)
            except Exception as exc:  # noqa: BLE001 - venue may refuse sandbox
                raise AdapterUnavailable(
                    "CCXT_SANDBOX_UNSUPPORTED",
                    f"CCXT exchange {exchange_id!r} refused sandbox mode: {exc}",
                ) from exc

        self._client = client
        return client

    def _map_error(self, exc: Exception, action: str) -> AdapterUnavailable:
        name = type(exc).__name__
        code_map = {
            "AuthenticationError": "CCXT_AUTH_FAILED",
            "PermissionDenied": "CCXT_PERMISSION_DENIED",
            "RateLimitExceeded": "CCXT_RATE_LIMIT",
            "DDoSProtection": "CCXT_RATE_LIMIT",
            "NetworkError": "CCXT_NETWORK_ERROR",
            "RequestTimeout": "CCXT_TIMEOUT",
            "ExchangeNotAvailable": "CCXT_UNAVAILABLE",
            "BadSymbol": "CCXT_BAD_SYMBOL",
            "NotSupported": "CCXT_NOT_SUPPORTED",
        }
        code = code_map.get(name, "CCXT_ERROR")
        return AdapterUnavailable(
            code,
            f"CCXT {self._exchange_id()} {action} failed ({name}): {exc}",
        )

    def _call(self, action: str, fn_name: str, *args: Any, require_auth: bool = False, **kwargs: Any) -> Any:
        client = self._build_client(require_auth=require_auth)
        fn = getattr(client, fn_name, None)
        if not callable(fn):
            raise AdapterUnavailable(
                "CCXT_NOT_SUPPORTED",
                f"CCXT {self._exchange_id()} does not support `{fn_name}`",
            )
        try:
            return fn(*args, **kwargs)
        except AdapterUnavailable:
            raise
        except Exception as exc:  # noqa: BLE001 - normalized to AdapterUnavailable
            raise self._map_error(exc, action) from exc

    def probe(self) -> dict[str, Any]:
        exchange_id = self._exchange_id()
        client = self._build_client(require_auth=False)
        markets = self._call("load_markets", "load_markets")
        authenticated = False
        if self._has_credentials():
            self._call("fetch_balance", "fetch_balance", require_auth=True)
            authenticated = True
        return {
            "ok": True,
            "kind": self.kind,
            "exchangeId": exchange_id,
            "mode": "demo" if bool(self.config.get("sandbox")) else "live",
            "authenticated": authenticated,
            "marketsCount": len(markets) if isinstance(markets, dict) else 0,
            "has": {
                cap: bool((getattr(client, "has", None) or {}).get(cap))
                for cap in ("fetchBalance", "fetchPositions", "fetchOpenOrders", "fetchTicker", "fetchMyTrades")
            },
        }

    def account(self) -> dict[str, Any]:
        exchange_id = self._exchange_id()
        bal = self._call("fetch_balance", "fetch_balance", require_auth=True)
        total_map = bal.get("total") if isinstance(bal, dict) else {}
        free_map = bal.get("free") if isinstance(bal, dict) else {}
        quote_asset = str(self.config.get("quoteAsset") or "USDT").strip().upper()
        balance = _num((total_map or {}).get(quote_asset))
        free = _num((free_map or {}).get(quote_asset))
        return {
            "kind": self.kind,
            "exchangeId": exchange_id,
            "mode": "demo" if bool(self.config.get("sandbox")) else "live",
            "currency": quote_asset,
            "balance": balance,
            "equity": balance,
            "marginFree": free,
            "balances": {
                str(asset): _num(amt)
                for asset, amt in (total_map or {}).items()
                if _num(amt) != 0.0
            },
        }

    def positions(self) -> list[dict[str, Any]]:
        client = self._build_client(require_auth=True)
        if bool((getattr(client, "has", None) or {}).get("fetchPositions")):
            raw = self._call("fetch_positions", "fetch_positions", require_auth=True)
            out: list[dict[str, Any]] = []
            for item in raw or []:
                if not isinstance(item, dict):
                    continue
                qty = _num(item.get("contracts") or item.get("amount"))
                if qty == 0.0:
                    continue
                out.append({
                    "ticket": str(item.get("id") or item.get("symbol") or ""),
                    "symbol": str(item.get("symbol") or ""),
                    "side": str(item.get("side") or ("long" if qty > 0 else "short")).lower(),
                    "volume": abs(qty),
                    "entryPrice": _num(item.get("entryPrice")),
                    "currentPrice": _num(item.get("markPrice") or item.get("last")),
                    "profit": _num(item.get("unrealizedPnl")),
                })
            return out

        bal = self._call("fetch_balance", "fetch_balance", require_auth=True)
        total_map = bal.get("total") if isinstance(bal, dict) else {}
        return [
            {
                "ticket": str(asset),
                "symbol": str(asset),
                "side": "long",
                "volume": _num(amt),
                "entryPrice": 0.0,
                "currentPrice": 0.0,
                "profit": 0.0,
            }
            for asset, amt in (total_map or {}).items()
            if _num(amt) > 0.0
        ]

    def orders(self) -> list[dict[str, Any]]:
        raw = self._call("fetch_open_orders", "fetch_open_orders", require_auth=True)
        out: list[dict[str, Any]] = []
        for item in raw or []:
            if not isinstance(item, dict):
                continue
            out.append({
                "ticket": str(item.get("id") or ""),
                "symbol": str(item.get("symbol") or ""),
                "side": str(item.get("side") or "").lower(),
                "type": str(item.get("type") or "").lower(),
                "volume": _num(item.get("amount")),
                "filled": _num(item.get("filled")),
                "price": _num(item.get("price")),
                "status": str(item.get("status") or ""),
                "timestamp": item.get("timestamp"),
            })
        return out

    def quote(self, symbol: str) -> dict[str, Any]:
        sym = str(symbol or "").strip()
        if not sym:
            raise AdapterUnavailable("CCXT_BAD_SYMBOL", "symbol is required")
        ticker = self._call("fetch_ticker", "fetch_ticker", sym, require_auth=False)
        bid = _num(ticker.get("bid"))
        ask = _num(ticker.get("ask"))
        last = _num(ticker.get("last") or ticker.get("close"))
        return {
            "symbol": str(ticker.get("symbol") or sym),
            "bid": bid or last,
            "ask": ask or last,
            "last": last,
            "time": ticker.get("timestamp"),
            "exchangeId": self._exchange_id(),
        }

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        sym = str(symbol or "").strip()
        if not sym:
            raise AdapterUnavailable("CCXT_BAD_SYMBOL", "symbol is required")
        client = self._build_client(require_auth=False)
        markets = self._call("load_markets", "load_markets", require_auth=False)
        market = (markets or {}).get(sym) if isinstance(markets, dict) else None
        if not isinstance(market, dict):
            raise AdapterUnavailable(
                "CCXT_BAD_SYMBOL",
                f"symbol {sym!r} was not found on CCXT exchange {self._exchange_id()!r}",
            )
        limits = market.get("limits") or {}
        precision = market.get("precision") or {}
        return {
            "symbol": str(market.get("symbol") or sym),
            "base": str(market.get("base") or ""),
            "quote": str(market.get("quote") or ""),
            "active": bool(market.get("active", True)),
            "type": str(market.get("type") or ""),
            "minAmount": _num((limits.get("amount") or {}).get("min")),
            "pricePrecision": precision.get("price"),
            "amountPrecision": precision.get("amount"),
            "exchangeId": self._exchange_id(),
        }

    def deals_since(self, since_ms: int) -> list[dict[str, Any]]:
        client = self._build_client(require_auth=True)
        if not bool((getattr(client, "has", None) or {}).get("fetchMyTrades")):
            return []
        raw = self._call(
            "fetch_my_trades",
            "fetch_my_trades",
            since=int(since_ms or 0) or None,
            require_auth=True,
        )
        out: list[dict[str, Any]] = []
        for item in raw or []:
            if not isinstance(item, dict):
                continue
            fee = item.get("fee") or {}
            out.append({
                "id": str(item.get("id") or ""),
                "orderId": str(item.get("order") or ""),
                "symbol": str(item.get("symbol") or ""),
                "side": str(item.get("side") or "").lower(),
                "volume": _num(item.get("amount")),
                "price": _num(item.get("price")),
                "cost": _num(item.get("cost")),
                "fee": _num(fee.get("cost")),
                "feeCurrency": str(fee.get("currency") or ""),
                "time": item.get("timestamp"),
            })
        return out

    def _require_execution_allowlist(self) -> str:
        exchange_id = self._exchange_id()
        if exchange_id not in EXECUTION_ALLOWLIST:
            raise AdapterUnavailable(
                "CCXT_EXECUTION_NOT_ALLOWLISTED",
                f"CCXT exchange {exchange_id!r} is read-only (not in EXECUTION_ALLOWLIST)",
            )
        return exchange_id

    def execution_environment(self, account: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        """Derive demo/live from the venue's resolved API URL host, never `mode`."""
        exchange_id = self._exchange_id()
        host_map = EXECUTION_ALLOWLIST.get(exchange_id)
        if not host_map:
            return {
                "environment": "unknown",
                "observed": False,
                "discriminator": self.ENVIRONMENT_DISCRIMINATOR,
                "reason": f"{exchange_id!r} is not in EXECUTION_ALLOWLIST",
            }
        client = self._build_client(require_auth=False)
        urls = getattr(client, "urls", None) or {}
        api_url = urls.get("api")
        if isinstance(api_url, dict):
            api_url = next((v for v in api_url.values() if isinstance(v, str)), "")
        api_text = str(api_url or "").lower()
        for host in host_map.get("demo", ()):
            if host.lower() in api_text:
                return {
                    "environment": "demo",
                    "observed": True,
                    "discriminator": self.ENVIRONMENT_DISCRIMINATOR,
                    "evidence": {"url": api_text},
                }
        for host in host_map.get("live", ()):
            if host.lower() in api_text:
                return {
                    "environment": "real",
                    "observed": True,
                    "discriminator": self.ENVIRONMENT_DISCRIMINATOR,
                    "evidence": {"url": api_text},
                }
        return {
            "environment": "unknown",
            "observed": False,
            "discriminator": self.ENVIRONMENT_DISCRIMINATOR,
            "reason": f"resolved API URL {api_text!r} did not match verified demo/live hosts",
        }

    def order_preview(self, intent: Any) -> dict[str, Any]:
        exchange_id = self._require_execution_allowlist()
        symbol = str(getattr(intent, "symbol", ""))
        side = str(getattr(intent, "side", "")).lower()
        order_type = str(getattr(intent, "order_type", "market")).lower()
        volume = _num(getattr(intent, "volume", 0.0))
        price = _num(getattr(intent, "price", 0.0))
        reasons: list[str] = []
        extra: dict[str, Any] = {"venue": f"ccxt:{exchange_id}"}
        if getattr(intent, "stop_loss", None) or getattr(intent, "take_profit", None):
            reasons.append(_STOP_UNSUPPORTED_REASON)
            extra["retcodeName"] = "STOP_UNSUPPORTED"
            return build_preview(
                intent,
                account={},
                quote={},
                volume=volume,
                price=price,
                reasons=reasons,
                extra=extra,
            )
        env = self.execution_environment()
        if not env.get("observed"):
            reasons.append(env.get("reason") or "live/demo environment could not be verified")
        quote = self.quote(symbol) if symbol else {}
        account = self.account()
        return build_preview(
            intent,
            account=account,
            quote=quote,
            volume=volume,
            price=price,
            reasons=reasons,
            extra=extra,
        )

    def submit_order(self, intent: Any) -> dict[str, Any]:
        self._require_execution_allowlist()
        symbol = str(getattr(intent, "symbol", ""))
        order_type = str(getattr(intent, "order_type", "market")).lower()
        side = str(getattr(intent, "side", "")).lower()
        amount = _num(getattr(intent, "volume", 0.0))
        price = _num(getattr(intent, "price", 0.0))
        preview = self.order_preview(intent)
        if not preview.get("ok"):
            return build_result(
                ok=False,
                status="rejected",
                symbol=symbol,
                side=side,
                order_type=order_type,
                volume=amount,
                price=price,
                retcode_name=str(preview.get("retcodeName") or "REJECTED"),
                comment="; ".join(preview.get("reasons") or ()),
                reasons=preview.get("reasons") or (),
            )
        magic = int(self.config.get("magic") or 0)
        tag = client_order_id(magic, f"{symbol}-{side}-{amount:g}")
        raw = self._call(
            "create_order",
            "create_order",
            symbol,
            order_type,
            side,
            amount,
            price or None,
            {"clientOrderId": tag},
            require_auth=True,
        )
        return build_result(
            ok=True,
            status="accepted",
            symbol=symbol,
            side=side,
            order_type=order_type,
            volume=amount,
            price=_num((raw or {}).get("price") or price),
            ticket=str((raw or {}).get("id") or ""),
            comment=tag,
        )

    def cancel_order(self, ticket: Any, symbol: Optional[str] = None) -> dict[str, Any]:
        self._require_execution_allowlist()
        raw = self._call("cancel_order", "cancel_order", str(ticket), symbol, require_auth=True)
        return {"ok": True, "order": str((raw or {}).get("id") or ticket)}

    def cancel_all(self, magic: int) -> dict[str, Any]:
        """Cancel only working orders tagged with Eclipse's `magic` prefix."""
        self._require_execution_allowlist()
        raw_orders = self._call("fetch_open_orders", "fetch_open_orders", require_auth=True) or []
        cancelled: list[str] = []
        skipped = 0
        for item in raw_orders:
            if not isinstance(item, dict):
                continue
            cid = item.get("clientOrderId") or (item.get("info") or {}).get("clientOrderId")
            if not owns_order(cid, magic):
                skipped += 1
                continue
            oid = str(item.get("id") or "")
            if not oid:
                continue
            self._call(
                "cancel_order",
                "cancel_order",
                oid,
                item.get("symbol"),
                require_auth=True,
            )
            cancelled.append(oid)
        return {"ok": True, "cancelled": cancelled, "skipped": skipped}

    def close(self) -> None:
        client = self._client
        self._client = None
        if client is not None and hasattr(client, "close"):
            try:
                client.close()
            except Exception:  # noqa: BLE001 - best-effort close
                pass


__all__ = [
    "EXECUTION_ALLOWLIST",
    "CcxtAdapter",
    "list_supported_exchanges",
    "parse_ccxt_credentials",
]
