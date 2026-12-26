"""Optional multi-exchange WebSocket streaming powered by ``ccxt.pro``.

Plugs into :class:`harness.market.streaming.MarketStreamManager` for any
provider id shaped like ``ccxt:<exchange_id>`` (for example ``ccxt:bybit``,
``ccxt:okx``, ``ccxt:coinbase``, ``ccxt:hyperliquid``).

Design invariants:
  * **Optional dependency.** ``ccxt.pro`` is imported lazily. When absent,
    :func:`ccxt_pro_available` returns ``(False, ...)`` and the manager marks
    itself ``unavailable`` without breaking boot or other streams.
  * **Canonical events.** Trades, orderbooks and tickers normalize into the
    exact same ``MarketDataEvent`` / ``MarketMeta`` shape Binance produces, so
    Charts, the Orderflow engine and agent subscribers stay source-agnostic.
  * **Clean shutdown.** Every per-symbol watcher task and the underlying
    ``ccxt.pro`` client are cancelled/closed when the stop event fires.
"""

from __future__ import annotations

import asyncio
import importlib.util
import time
from typing import Any, Awaitable, Callable, Optional

from .models import MarketDataEvent, MarketMeta


def parse_ccxt_provider(provider: str) -> Optional[str]:
    """Return ``exchange_id`` for ``ccxt:<exchange_id>``, else ``None``."""
    raw = str(provider or "").strip().lower()
    if not raw.startswith("ccxt:"):
        return None
    exchange_id = raw[len("ccxt:"):].strip()
    return exchange_id or None


def ccxt_pro_available() -> tuple[bool, Optional[str]]:
    """Cheap host check for optional ``ccxt.pro`` streaming support."""
    if importlib.util.find_spec("ccxt") is None:
        return (
            False,
            "optional package `ccxt` is not installed (`pip install ccxt`)",
        )
    if importlib.util.find_spec("ccxt.pro") is None:
        return (
            False,
            "installed `ccxt` build does not include `ccxt.pro` WebSocket support",
        )
    return True, None


def load_ccxt_pro() -> Any:
    """Import ``ccxt.pro`` lazily or raise ``ImportError`` with clear text."""
    try:
        import ccxt.pro as ccxtpro  # type: ignore[import-not-found]  # noqa: PLC0415

        return ccxtpro
    except ImportError as exc:
        raise ImportError(
            "optional `ccxt.pro` WebSocket support is not installed; install with `pip install ccxt`"
        ) from exc


def _float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def _iso(ms: Any = None) -> str:
    if isinstance(ms, (int, float)):
        secs = ms / 1000.0
        return (
            time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(secs))
            + f".{int((secs % 1) * 1000):03d}Z"
        )
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime())


def _meta(exchange_id: str, symbol: str, data_type: str, event_ms: Any) -> MarketMeta:
    venue = exchange_id.upper()
    quote = symbol.split("/", 1)[1].split(":", 1)[0].upper() if "/" in symbol else None
    return MarketMeta(
        instrument_id=f"CRYPTO:{symbol}",
        symbol=symbol.upper(),
        asset_type="crypto",
        venue=venue,
        exchange=venue,
        currency=quote,
        event_time=_iso(event_ms),
        retrieved_at=_iso(),
        observation_source="provider_asof",
        provider=f"ccxt:{exchange_id}",
        source="ccxt-ws",
        data_type=data_type,
        freshness="realtime",
        quality="valid",
    )


def _attach_id(event: MarketDataEvent) -> MarketDataEvent:
    meta = event.meta
    seq = event.sequence if event.sequence is not None else meta.event_time
    event.event_id = f"{meta.provider}:{meta.symbol}:{event.event_type}:{seq}:{hash(str(sorted(event.payload.items()))) & 0xFFFFFFFF}"
    return event


def normalize_ccxt_trade(
    exchange_id: str, symbol: str, trade: dict[str, Any]
) -> Optional[MarketDataEvent]:
    """Normalize one CCXT trade dict into a canonical ``market.trade`` event."""
    if not isinstance(trade, dict):
        return None
    sym = str(trade.get("symbol") or symbol or "").upper()
    if not sym:
        return None
    ts = trade.get("timestamp")
    raw_id = trade.get("id")
    seq = int(raw_id) if isinstance(raw_id, int) else (int(ts) if isinstance(ts, (int, float)) else None)
    side = str(trade.get("side") or "").lower() or None
    event = MarketDataEvent(
        event_type="market.trade",
        meta=_meta(exchange_id, sym, "trade", ts),
        payload={
            "trade_id": raw_id,
            "price": _float(trade.get("price")),
            "quantity": _float(trade.get("amount")),
            "side": side,
            "side_inferred": side is None,
        },
        sequence=seq,
    )
    return _attach_id(event)


def normalize_ccxt_orderbook(
    exchange_id: str, symbol: str, book: dict[str, Any]
) -> Optional[MarketDataEvent]:
    """Normalize one CCXT orderbook dict into ``market.orderbook``."""
    if not isinstance(book, dict):
        return None
    sym = str(book.get("symbol") or symbol or "").upper()
    if not sym:
        return None
    bids = [[_float(p), _float(q)] for p, q in (book.get("bids") or []) if len((p, q)) == 2]
    asks = [[_float(p), _float(q)] for p, q in (book.get("asks") or []) if len((p, q)) == 2]
    best_bid = bids[0][0] if bids else None
    best_ask = asks[0][0] if asks else None
    nonce = book.get("nonce")
    ts = book.get("timestamp")
    seq = int(nonce) if isinstance(nonce, int) else (int(ts) if isinstance(ts, (int, float)) else None)
    event = MarketDataEvent(
        event_type="market.orderbook",
        meta=_meta(exchange_id, sym, "orderbook", ts),
        payload={
            "bids": bids,
            "asks": asks,
            "best_bid": best_bid,
            "best_ask": best_ask,
            "spread": (best_ask - best_bid) if (best_bid is not None and best_ask is not None) else None,
            "sequence": seq,
            "book_state": "snapshot",
        },
        sequence=seq,
    )
    return _attach_id(event)


def normalize_ccxt_ticker(
    exchange_id: str, symbol: str, ticker: dict[str, Any]
) -> Optional[MarketDataEvent]:
    """Normalize one CCXT ticker dict into ``market.quote``."""
    if not isinstance(ticker, dict):
        return None
    sym = str(ticker.get("symbol") or symbol or "").upper()
    if not sym:
        return None
    ts = ticker.get("timestamp")
    seq = int(ts) if isinstance(ts, (int, float)) else None
    event = MarketDataEvent(
        event_type="market.quote",
        meta=_meta(exchange_id, sym, "quote", ts),
        payload={
            "price": _float(ticker.get("last") or ticker.get("close")),
            "change_pct": _float(ticker.get("percentage")),
            "change": _float(ticker.get("change")),
            "open": _float(ticker.get("open")),
            "high": _float(ticker.get("high")),
            "low": _float(ticker.get("low")),
            "volume": _float(ticker.get("baseVolume") or ticker.get("quoteVolume")),
            "bid": _float(ticker.get("bid")),
            "ask": _float(ticker.get("ask")),
        },
        sequence=seq,
    )
    return _attach_id(event)


def _create_client(exchange_id: str) -> Any:
    ccxtpro = load_ccxt_pro()
    if not hasattr(ccxtpro, exchange_id):
        raise ImportError(f"unknown ccxt.pro exchangeId {exchange_id!r}")
    cls = getattr(ccxtpro, exchange_id)
    return cls({"enableRateLimit": True})


async def _watch_symbol_trades(
    client: Any,
    exchange_id: str,
    symbol: str,
    stop: asyncio.Event,
    emit: Callable[[MarketDataEvent], Awaitable[None]],
) -> None:
    while not stop.is_set():
        trades = await client.watch_trades(symbol)
        for trade in trades or []:
            ev = normalize_ccxt_trade(exchange_id, symbol, trade)
            if ev is not None:
                await emit(ev)


async def _watch_symbol_orderbook(
    client: Any,
    exchange_id: str,
    symbol: str,
    stop: asyncio.Event,
    emit: Callable[[MarketDataEvent], Awaitable[None]],
) -> None:
    while not stop.is_set():
        book = await client.watch_order_book(symbol)
        ev = normalize_ccxt_orderbook(exchange_id, symbol, book)
        if ev is not None:
            await emit(ev)


async def _watch_symbol_ticker(
    client: Any,
    exchange_id: str,
    symbol: str,
    stop: asyncio.Event,
    emit: Callable[[MarketDataEvent], Awaitable[None]],
) -> None:
    while not stop.is_set():
        ticker = await client.watch_ticker(symbol)
        ev = normalize_ccxt_ticker(exchange_id, symbol, ticker)
        if ev is not None:
            await emit(ev)


async def run_ccxt_stream(
    exchange_id: str,
    symbols: list[str],
    events: tuple[str, ...],
    stop: asyncio.Event,
    emit: Callable[[MarketDataEvent], Awaitable[None]],
    *,
    client_factory: Optional[Callable[[str], Any]] = None,
) -> None:
    """Run ``ccxt.pro`` watchers for all requested symbols and event types."""
    client = (client_factory or _create_client)(exchange_id)
    tasks: list[asyncio.Task[Any]] = []
    try:
        want_trade = "trade" in events
        want_book = "orderbook" in events
        want_quote = "quote" in events or "ohlcv" in events
        for sym in symbols:
            if want_trade and hasattr(client, "watch_trades"):
                tasks.append(
                    asyncio.create_task(_watch_symbol_trades(client, exchange_id, sym, stop, emit))
                )
            if want_book and hasattr(client, "watch_order_book"):
                tasks.append(
                    asyncio.create_task(_watch_symbol_orderbook(client, exchange_id, sym, stop, emit))
                )
            if want_quote and hasattr(client, "watch_ticker"):
                tasks.append(
                    asyncio.create_task(_watch_symbol_ticker(client, exchange_id, sym, stop, emit))
                )
        if not tasks:
            return
        await asyncio.gather(*tasks)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        close = getattr(client, "close", None)
        if callable(close):
            try:
                res = close()
                if asyncio.iscoroutine(res):
                    await res
            except Exception:  # noqa: BLE001 - best-effort close
                pass


__all__ = [
    "ccxt_pro_available",
    "load_ccxt_pro",
    "normalize_ccxt_orderbook",
    "normalize_ccxt_ticker",
    "normalize_ccxt_trade",
    "parse_ccxt_provider",
    "run_ccxt_stream",
]
