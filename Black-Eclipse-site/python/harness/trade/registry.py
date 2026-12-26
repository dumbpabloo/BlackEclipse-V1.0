"""Broker-kind registry: the one place a new broker is declared.

A kind is a descriptor plus a factory. The descriptor is what the UI and the
agent can see; the factory is only called when a saved connection is actually
used. `list_kinds()` reports dependency availability without touching a broker.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from .adapter import BrokerAdapter
from .model import (
    KIND_ALPACA,
    KIND_WEBULL,
    KIND_MOOMOO,
    KIND_BINANCE,
    KIND_MEXC,
    KIND_KUCOIN,
    KIND_CRYPTOCOM,
    KIND_BITFINEX,
    KIND_CCXT,
    KIND_BITGET,
    KIND_BITSTAMP,
    KIND_BYBIT,
    KIND_COINBASE,
    KIND_COINCHECK,
    KIND_DERIBIT,
    KIND_GATEIO,
    KIND_IBKR,
    KIND_KRAKEN,
    KIND_MT4_BRIDGE,
    KIND_MT5,
    KIND_CQG,
    KIND_RITHMIC,
    KIND_MOOMOO_LIVE,
    KIND_OANDA,
    KIND_OKX,
    KIND_TRADING212,
    KIND_TRADIER,
    KIND_SCHWAB,
    KIND_TASTYTRADE,
    KIND_ZERODHA,
    KIND_DHAN,
    KIND_UPSTOX,
    KIND_FYERS,
    BrokerKind,
)

_FACTORIES: dict[str, Callable[[dict[str, Any]], BrokerAdapter]] = {}
_KINDS: dict[str, BrokerKind] = {}


def register_kind(
    kind: BrokerKind,
    factory: Callable[[dict[str, Any]], BrokerAdapter],
    *,
    replace: bool = False,
) -> None:
    if kind.id in _KINDS and not replace:
        raise ValueError(f"broker kind {kind.id!r} is already registered")
    # The kind descriptor is the single capability surface the UI/agent reads.
    # Mirror the adapter's declared environment discriminator onto it so a kind
    # that cannot prove demo/live advertises `liveEnvironment: null`.
    if not getattr(kind, "live_environment", ""):
        declared = getattr(factory, "ENVIRONMENT_DISCRIMINATOR", None) or ""
        try:
            kind.live_environment = str(declared)
        except Exception:  # noqa: BLE001 - a frozen/odd descriptor keeps empty
            pass
    _KINDS[kind.id] = kind
    _FACTORIES[kind.id] = factory


def get_kind(kind_id: str) -> BrokerKind:
    kind = _KINDS.get(str(kind_id or "").strip().lower())
    if kind is None:
        raise KeyError(
            f"unknown broker kind {kind_id!r}; Eclipse knows "
            f"{', '.join(sorted(_KINDS)) or 'none'}"
        )
    return kind


def list_kinds() -> list[dict[str, Any]]:
    """Every kind plus whether its dependency is installed on this host."""
    out: list[dict[str, Any]] = []
    for kind in _KINDS.values():
        payload = kind.to_dict()
        factory = _FACTORIES[kind.id]
        try:
            available, reason = factory({}).availability()
        except Exception as exc:  # noqa: BLE001 - availability must never raise
            available, reason = False, f"availability check failed: {exc}"
        payload["available"] = bool(available)
        payload["unavailableReason"] = None if available else (reason or "unavailable")
        out.append(payload)
    return out


def make_adapter(kind_id: str, config: Optional[dict[str, Any]] = None) -> BrokerAdapter:
    kind = get_kind(kind_id)
    return _FACTORIES[kind.id](dict(config or {}))


def _register_builtins() -> None:
    from .adapters.alpaca import AlpacaAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.paper_us import MoomooPaperAdapter, WebullPaperAdapter  # noqa: PLC0415
    from .adapters.bitfinex import BitfinexAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.ccxt_adapter import CcxtAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.bitget import BitgetAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.bitstamp import BitstampAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.bybit import BybitAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.coinbase import CoinbaseAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.coincheck import CoincheckAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.deribit import DeribitAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.binance import BinanceAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.mexc import MexcAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.kucoin import KucoinAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.cryptocom import CryptocomAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.gateio import GateioAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.ibkr import IBKRAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.kraken import KrakenAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.mt4_bridge import MT4BridgeAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.mt5 import MT5Adapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.futures_gateway import CqgAdapter, RithmicAdapter  # noqa: PLC0415
    from .adapters.moomoo_opend import MoomooLiveAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.oanda import OandaAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.okx import OkxAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.trading212 import Trading212Adapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.tradier import TradierAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.schwab import SchwabAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.tastytrade import TastytradeAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.zerodha import ZerodhaAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.dhan import DhanAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.upstox import UpstoxAdapter  # noqa: PLC0415 - avoids import cycles
    from .adapters.fyers import FyersAdapter  # noqa: PLC0415 - avoids import cycles

    register_kind(
        BrokerKind(
            id=KIND_WEBULL,
            label="Webull (paper)",
            auth="none",
            modes=("demo",),
            asset_classes=("stocks", "etf", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo",),
            notes=(
                "Paper-first Webull: a deterministic, offline paper book with the "
                "same preview/submit/cancel/kill-switch surface. Quotes come from "
                "the connection's declared `prices`; state persists under "
                "HARNESS_PAPER_DIR. Live Webull needs partner credentials and the "
                "official order API, so live is refused here."
            ),
        ),
        WebullPaperAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_MOOMOO,
            label="moomoo (paper)",
            auth="none",
            modes=("demo",),
            asset_classes=("stocks", "etf", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo",),
            notes=(
                "Paper-first moomoo: the same offline paper book and execution "
                "surface as Webull paper. Live moomoo requires partner credentials "
                "and its OpenAPI, so live is refused here."
            ),
        ),
        MoomooPaperAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_MOOMOO_LIVE,
            label="moomoo (live / OpenD)",
            auth="attach",
            modes=("demo", "live"),
            asset_classes=("stocks", "etf", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "Live moomoo via a local OpenD gateway (`pip install futu-api`, then "
                "run and log into OpenD on loopback). A demo connection uses the "
                "OpenD simulate account; live uses the real account and must be "
                "unlocked (click Unlock in OpenD, or set credentialRef to the "
                "trade-password secret). Attached stops are refused on securities "
                "entries; a stop entry maps to OpenD's STOP order type. Ownership "
                "is the order remark `eclipse-<magic>`; no stream."
            ),
        ),
        MoomooLiveAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_ALPACA,
            label="Alpaca",
            auth="credentials",
            modes=("demo", "live"),
            asset_classes=("stocks", "etf", "crypto"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "US equities/ETFs/crypto via Alpaca's REST API. Configure a "
                "credentialRef (a secret NAME) containing KEY:SECRET. Market, "
                "limit and stop entries; bracket/OTO; cancel, replace and "
                "close-by-symbol. A paper host is the demo account. Journal P&L "
                "is FIFO-computed from filled orders."
            ),
        ),
        AlpacaAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_IBKR,
            label="Interactive Brokers",
            auth="credentials",
            modes=("demo", "live"),
            asset_classes=("stocks", "etf", "options", "futures", "fx"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "Execution via the local Client Portal Gateway (CPAPI). "
                "credentialRef names the gateway session cookie. Market/limit/stop "
                "orders, cancel, price replace and close-by-conid. The gateway's "
                "confirmation question is answered once; a second question is "
                "refused. Bracket legs and cancel-all have no CPAPI order tag and "
                "are named refusals. Journal P&L is FIFO-computed from executions."
            ),
        ),
        IBKRAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_MT4_BRIDGE,
            label="MetaTrader 4 (bridge)",
            auth="bridge",
            modes=("demo", "live"),
            asset_classes=("fx", "cfd", "futures", "stocks", "metals"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "Attaches to a local HTTP bridge that already runs next to MT4; "
                "Eclipse never stores a password. Reads use GET /account, "
                "/positions, /orders, /quote, /deals; writes use POST /orders, "
                "/orders/{t}/cancel, /orders/{t}/modify, /positions/{t}/close, "
                "/positions/{t}/modify and GET /orders/{t}/status. A bridge that "
                "does not implement a write returns BRIDGE_EXECUTION_UNSUPPORTED."
            ),
        ),
        MT4BridgeAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_CQG,
            label="CQG (futures gateway)",
            auth="bridge",
            modes=("demo", "live"),
            asset_classes=("futures", "cfd", "fx", "metals", "stocks"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "CQG futures over an operator-run local HTTP gateway bridge; Eclipse "
                "speaks the MT4-bridge JSON contract and never stores a CQG/FIX "
                "session key. Set `bridgeUrl` (loopback) and optional "
                "`bridgeSecretRef`. A bridge that does not implement a write returns "
                "BRIDGE_EXECUTION_UNSUPPORTED. No stream."
            ),
        ),
        CqgAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_RITHMIC,
            label="Rithmic (futures gateway)",
            auth="bridge",
            modes=("demo", "live"),
            asset_classes=("futures", "cfd", "fx", "metals", "stocks"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "Rithmic futures over an operator-run local HTTP gateway bridge, "
                "reusing the MT4-bridge JSON contract; Eclipse never stores an "
                "R|API/FIX session key. Set `bridgeUrl` (loopback) and optional "
                "`bridgeSecretRef`. A missing write endpoint is a named "
                "BRIDGE_EXECUTION_UNSUPPORTED refusal. No stream."
            ),
        ),
        RithmicAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_MT5,
            label="MetaTrader 5",
            auth="attach",
            modes=("demo", "live"),
            asset_classes=("fx", "cfd", "futures", "stocks", "crypto", "metals"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "Attaches to a running, logged-in terminal64.exe over local IPC. "
                "New connections launch a closed terminal automatically "
                "(autoLaunchTerminal defaults to true) and wait for login and "
                "Algo Trading readiness; set it false for attach-only. "
                "Demo execution is always available; live execution requires a "
                "time-boxed arm, a positive maxMargin and a non-zero magic."
            ),
        ),
        MT5Adapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_TRADING212,
            label="Trading212",
            auth="credentials",
            modes=("demo", "live"),
            asset_classes=("stocks", "etf"),
            # No `quote`: the public API has no quote endpoint, so the capability
            # is declared absent rather than faked.
            capabilities=("account", "positions", "orders"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "Equities/ETFs via Trading212's public REST API. Market and limit "
                "orders (signed quantity), cancel and close-by-ticker. No quote "
                "endpoint: a market order needs an explicit price reference in the "
                "intent, and no attached stop/target or scoped cancel-all exists "
                "(named refusals). credentialRef names the env var or secret "
                "holding the API key."
            ),
        ),
        Trading212Adapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_ZERODHA,
            label="Zerodha Kite",
            auth="credentials",
            modes=("live",),
            asset_classes=("stocks", "etf", "futures", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "NSE/BSE equities and F&O via Kite Connect's REST API. "
                "MARKET/LIMIT/SL-M orders, modify, cancel and close-from-net, "
                "tagged eclipse-<magic> (trimmed to Kite's 20-char limit). "
                "Quotes take EXCHANGE:SYMBOL; a bare ticker is ambiguous and "
                "refused. Brackets and ticker stream are not implemented. "
                "credentialRef names `API_KEY:ACCESS_TOKEN`."
            ),
        ),
        ZerodhaAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_DHAN,
            label="Dhan",
            auth="credentials",
            modes=("live",),
            asset_classes=("stocks", "etf", "futures", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "DhanHQ v2 REST (India). Symbol is the **Security ID** (or symbolMap "
                "target); `exchangeSegment` defaults to NSE_EQ. `access-token` header; "
                "`clientId` is the Dhan client id. Market/limit/stop-loss orders, "
                "cancel and close-by-security-id; correlationId is the Eclipse "
                "ownership tag. `productType` defaults to CNC (delivery). No attached "
                "stop/target on one entry. No stream."
            ),
        ),
        DhanAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_UPSTOX,
            label="Upstox",
            auth="credentials",
            modes=("live",),
            asset_classes=("stocks", "etf", "futures", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Upstox Developer API v2 (India). Symbol is the **instrument_token** "
                "(NSE_EQ|ISIN). OAuth Bearer token; `productType` defaults to D "
                "(delivery) or I (intraday). Market/limit/SL-M orders, cancel and "
                "close-by-instrument; `tag` is the Eclipse ownership tag (≤20 chars). "
                "No attached stop/target on one entry. No stream."
            ),
        ),
        UpstoxAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_FYERS,
            label="FYERS",
            auth="credentials",
            modes=("live",),
            asset_classes=("stocks", "etf", "futures", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "FYERS API v3 (India). Symbol is `NSE:SBIN-EQ`; Authorization is "
                "`app_id:access_token`. Market/limit/SL-M orders via "
                "`/orders/sync`, cancel with DELETE, close-by-symbol; `orderTag` is "
                "the Eclipse ownership tag (≤30 chars). `productType` defaults to "
                "CNC. FYERS reports many errors as HTTP 200 + `{\"s\":\"error\"}`, so "
                "the envelope is checked. No attached stop/target on one entry. No stream."
            ),
        ),
        FyersAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_TRADIER,
            label="Tradier",
            auth="credentials",
            modes=("live", "demo"),
            asset_classes=("stocks", "etf", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "US equities/ETFs/options via Tradier's brokerage REST API. "
                "Market/limit/stop orders, cancel, price replace and "
                "close-by-symbol; options use the 100x multiplier. Ownership is "
                "the order tag. Brackets and a scoped cancel-all are named "
                "refusals. Sandbox is a baseUrl, not a mode flag. credentialRef "
                "names the access token."
            ),
        ),
        TradierAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_SCHWAB,
            label="Charles Schwab",
            auth="oauth",
            modes=("live",),
            asset_classes=("stocks", "etf", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Schwab Trader API with OAuth Bearer access tokens (30 min; refresh "
                "outside Eclipse). `accountId` is the account HASH, never the number. "
                "Market/limit/stop orders, cancel and close-by-symbol; `tag` is the "
                "Eclipse ownership tag. Equities are whole shares only. Quotes use "
                "the market-data base (`dataUrl`). No attached stop/target on one "
                "entry (a bracket needs TRIGGER/OCO). No stream."
            ),
        ),
        SchwabAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_TASTYTRADE,
            label="tastytrade",
            auth="oauth",
            modes=("live",),
            asset_classes=("stocks", "etf", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "tastytrade Open API with OAuth Bearer tokens and a required "
                "`User-Agent`. The legacy `POST /sessions` login is gone, so no "
                "password is stored. `accountId` is the account number. "
                "Market/limit/stop orders, cancel and close-by-symbol; "
                "`external-identifier` is the Eclipse ownership tag. `assetType` "
                "defaults to Equity. Sandbox is a separate host. No attached "
                "stop/target on one entry. No stream."
            ),
        ),
        TastytradeAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_OKX,
            label="OKX",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "OKX spot/perpetuals via the v5 REST API. Market/limit entries, "
                "cancel, amend, attached SL/TP on derivatives (not spot), "
                "reduce-only close, and positions by posId. clOrdId is the "
                "Eclipse ownership tag. HMAC-signed; credentialRef names "
                "`API_KEY:SECRET:PASSPHRASE`. No ticker stream."
            ),
        ),
        OkxAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_BINANCE,
            label="Binance (spot)",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Binance spot via v3 REST. Market/limit/stop-limit entries, "
                "cancel, and close-by-pair (an asset ticket resolves to the "
                "venue's pair via symbolMap/quoteAsset). `positions` are non-zero "
                "spot balances, not margin positions. newClientOrderId is the "
                "Eclipse ownership tag; attached SL/TP is refused on spot. "
                "credentialRef names `KEY:SECRET`. No stream."
            ),
        ),
        BinanceAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_MEXC,
            label="MEXC (spot)",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "MEXC Spot v3 via https://api.mexc.com (Binance-compatible). "
                "Market/limit entries, cancel and close-by-pair; `positions` are "
                "non-zero spot balances. newClientOrderId is the Eclipse ownership "
                "tag. MEXC spot has no attached stop/target or stop-loss-limit "
                "entry, so a stop is refused. Credential is `KEY:SECRET`. No stream."
            ),
        ),
        MexcAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_KUCOIN,
            label="KuCoin (spot)",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "KuCoin spot via https://api.kucoin.com. Market/limit entries, "
                "cancel and close-by-pair; `positions` are non-zero balances. "
                "Market buys are sized in quote (`funds`), sells in base (`size`). "
                "clientOid is the Eclipse ownership tag. No attached stop/target on "
                "a spot entry. Credential is `KEY:SECRET:PASSPHRASE`; `keyVersion` "
                "selects header version 2 or 3. No stream."
            ),
        ),
        KucoinAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_CRYPTOCOM,
            label="Crypto.com Exchange (spot)",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Crypto.com Exchange v1 (POST /exchange/v1/{method}). Instruments "
                "are `BASE_QUOTE` (BTC_USDT); `positions` are non-zero balances. "
                "All numbers are sent as strings. client_oid is the Eclipse "
                "ownership tag; attached stops are refused (use a separate "
                "STOP_LIMIT). Credential is `KEY:SECRET`. No stream."
            ),
        ),
        CryptocomAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_KRAKEN,
            label="Kraken",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Kraken spot via the private/public REST API. Market/limit/"
                "stop-loss entries, cancel, and close-by-pair (asset tickets "
                "resolve through symbolMap/quoteAsset). userref carries the "
                "Eclipse magic; attached SL/TP is refused on spot. "
                "`positions` are non-zero spot balances. Credential is "
                "`KEY:SECRET` (base64 secret). No stream."
            ),
        ),
        KrakenAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_COINBASE,
            label="Coinbase Exchange",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Coinbase Exchange via REST. Limit/market/stop entries with "
                "client_oid as the ownership tag, cancel, status and "
                "close-by-product (asset tickets resolve through "
                "symbolMap/quoteAsset). `positions` are non-zero spot balances. "
                "Attached SL/TP is refused on spot. Credential is "
                "`KEY:SECRET:PASSPHRASE`. No stream."
            ),
        ),
        CoinbaseAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_BYBIT,
            label="Bybit (unified)",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto", "derivatives"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Bybit v5 REST: unified wallet, linear positions, real-time "
                "orders, spot tickers. Create/cancel/amend orders, attached "
                "TP/SL on derivatives, reduce-only close and trading-stop "
                "updates. orderLinkId is the Eclipse ownership tag. Credential "
                "is `KEY:SECRET`. No stream."
            ),
        ),
        BybitAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_DERIBIT,
            label="Deribit (derivatives)",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto", "derivatives", "options"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Deribit v2 JSON-RPC over GET: account summary per currency, "
                "positions, open orders and instrument tickers. Buy/sell market "
                "or limit with stop_loss/take_profit, edit, cancel, reduce-only "
                "close and order state. The order label is the Eclipse ownership "
                "tag. Credential is `CLIENT_ID:CLIENT_SECRET`. No stream."
            ),
        ),
        DeribitAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_OANDA,
            label="OANDA v20 (FX/CFD)",
            auth="credentials",
            modes=("demo", "live"),
            asset_classes=("fx", "cfd", "metals"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("demo", "live"),
            notes=(
                "OANDA v20 REST: account summary (NAV, margin), openPositions "
                "(long and short halves reported separately), pendingOrders and "
                "pricing. Market/limit/stop with attached takeProfitOnFill/"
                "stopLossOnFill, replace, cancel and full/partial close. Tickets "
                "name the instrument and side (EUR_USD:LONG). The practice host "
                "is the demo account. Credential is a bearer token. No stream."
            ),
        ),
        OandaAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_BITGET,
            label="Bitget v2",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto", "derivatives"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Bitget v2 REST: spot balances, USDT-margined positions, "
                "unfilled spot orders and tickers. Place/cancel/modify orders, "
                "attached TP/SL on derivatives, reduce-only close and TPSL "
                "legs. clientOid is the Eclipse ownership tag. Credential is "
                "`KEY:SECRET:PASSPHRASE`. No stream."
            ),
        ),
        BitgetAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_GATEIO,
            label="Gate.io v4",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto", "derivatives"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Gate.io v4 REST: spot balances, USDT-settled perpetuals, open "
                "orders and tickers. Spot and futures orders, cancel, amend, "
                "futures close and price-trigger rules; attached SL/TP is refused "
                "on spot. The `t-eclipse-...` text is the ownership tag. "
                "Credential is `KEY:SECRET`. No stream."
            ),
        ),
        GateioAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_BITSTAMP,
            label="Bitstamp v2",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Bitstamp v2 REST: balances, open orders, tickers. Buy/sell "
                "market/limit/stop orders, cancel, status and close-by-market "
                "(asset tickets resolve through symbolMap/quoteAsset). A market "
                "buy is sized in quote currency. No client-order id, so a scoped "
                "cancel-all is OWNERSHIP_UNAVAILABLE. Credential is "
                "`KEY:SECRET:CUSTOMER_ID`. No stream."
            ),
        ),
        BitstampAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_COINCHECK,
            label="Coincheck",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto",),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Coincheck REST: balances, open orders, tickers. Limit/market "
                "orders with an optional stop_loss_rate, cancel, status and "
                "close-by-asset (BTC resolves to the venue's btc_jpy pair; the "
                "JPY quote balance is not a position). Coincheck exposes no "
                "client-order tag, so cancel-all is OWNERSHIP_UNAVAILABLE. "
                "Credential is `KEY:SECRET`. No stream."
            ),
        ),
        CoincheckAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_BITFINEX,
            label="Bitfinex v2",
            auth="credentials",
            modes=("live",),
            asset_classes=("crypto", "derivatives"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=True,
            execution_modes=("live",),
            notes=(
                "Bitfinex v2 REST: wallets, positions, orders and tickers. "
                "Submit/cancel/update orders, attached stop via price_aux_limit, "
                "close a position with an opposite market order and read status. "
                "cid carries the Eclipse ownership tag. Positional v2 arrays are "
                "read by documented index. Credential is `KEY:SECRET`. No stream."
            ),
        ),
        BitfinexAdapter,
    )

    register_kind(
        BrokerKind(
            id=KIND_CCXT,
            label="CCXT (100+ crypto exchanges)",
            auth="credentials",
            modes=("demo", "live"),
            asset_classes=("crypto", "derivatives"),
            capabilities=("account", "positions", "orders", "quote"),
            execution=False,
            execution_modes=(),
            notes=(
                "Optional generic read-only adapter powered by `ccxt` (`pip install ccxt`). "
                "Supports 100+ CEXs, DEXs, and prediction markets via `exchangeId` "
                "(e.g. `hyperliquid`, `phemex`, `htx`, `poloniex`). Keyless public mode "
                "works for `probe`, `quote`, and `symbol_info`; add `credentialRef` "
                "(`KEY:SECRET[:PASSPHRASE]` or JSON) for private reads. Read-only in this "
                "phase (`execution=False`)."
            ),
        ),
        CcxtAdapter,
    )


_register_builtins()

__all__ = ["get_kind", "list_kinds", "make_adapter", "register_kind"]
