"""Resolve a backtest dataset from the Market Data Gateway or a declared source.

The engine never calls a provider: this adapter asks the gateway (which routes,
paces, normalizes and quality-checks) for a normalized `HistoricalPriceSeries`
per symbol/timeframe and packs the results into the engine's `MarketDataset`.

A caller may instead NAME an operator-declared dataset (Settings -> Data
Sources, `custom_dataset_records`). That path is exclusive: it never mixes with
the market providers and there is no fallback, so a result is always built on
the data the caller actually asked for. See `custom_source.py`.

An unavailable symbol/timeframe is an honest, typed error — never a fabricated
series. Confirmation timeframes that the providers cannot supply are simply
absent (the engine then warns and disables the indicators that needed them).
"""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timezone
from typing import Any, Optional

from ..market.errors import MarketError
from .custom_source import fetch_custom_series, normalize_data_source
from .data import BarSeries, DataFinding, MarketDataset, series_from_historical, series_from_rows
from .errors import InvalidSymbol, MissingData, StaleData, UnsupportedTimeframe
from .strategy import StrategySpec
from .symbols import split_symbol

#: How old the newest bar may be, relative to the requested window end, before a
#: backtest refuses to run. Seven days covers a long weekend plus a holiday; any
#: larger gap means the series does not describe the window the caller asked for.
MAX_DATA_AGE_DAYS = float(os.environ.get("HARNESS_QUANT_MAX_DATA_AGE_DAYS", "7") or 7)


def _parse_moment(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    text = str(value).strip().replace("Z", "+00:00")
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        try:
            moment = datetime.strptime(text[:10], "%Y-%m-%d")
        except ValueError:
            return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def _assert_fresh(
    series: BarSeries,
    *,
    symbol: str,
    interval: str,
    end: Optional[str],
    data_source: Optional[dict[str, Any]],
    allow_stale: bool = False,
    max_data_age_days: Optional[float] = None,
) -> None:
    """Refuse a series that does not reach the requested window.

    The vault/cache is a source, not an authority. A 2023 series returned for a
    2026 run must fail loudly instead of producing a confidently wrong equity
    curve. Operator-declared custom datasets and synthetic fixtures are exempt:
    they are explicitly labelled by the caller and documented as such.
    When `allow_stale=True` is explicitly opted in, the series is allowed but
    stamped with a `stale` warning finding so callers and reports label it.
    """
    if not series.length or data_source:
        return
    if (series.source or "").lower() == "synthetic":
        return
    newest = _parse_moment(series.timestamps[-1])
    if newest is None:
        return
    now = datetime.now(timezone.utc)
    deadline = _parse_moment(end) or now
    # A future end cannot require future bars; the observability limit is now.
    if deadline > now:
        deadline = now
    limit = float(max_data_age_days) if max_data_age_days is not None else MAX_DATA_AGE_DAYS
    age_days = (deadline - newest).total_seconds() / 86400.0
    if age_days <= limit:
        return
    detail = {
        "symbol": symbol,
        "interval": interval,
        "newestBar": series.timestamps[-1],
        "requestedEnd": deadline.date().isoformat(),
        "ageDays": round(age_days, 1),
        "maxAgeDays": limit,
    }
    if allow_stale:
        series.findings.append(DataFinding("stale", "warning", detail))
        return
    raise StaleData(
        f"{symbol} {interval} data ends {series.timestamps[-1][:10]}, "
        f"{age_days:.0f} days before the requested window end "
        f"({deadline.date().isoformat()}). Refusing to backtest stale data "
        f"(limit {limit:.0f} days). Refresh the provider / history "
        f"cache, choose a window ending on or before that date, pass "
        f"allowStaleData=true to run with a stale-data warning, or pin an "
        f"explicit dataSource.",
        detail=detail,
    )


async def fetch_series(
    gateway,
    symbol: str,
    *,
    interval: str,
    start: Optional[str] = None,
    end: Optional[str] = None,
    adjusted: bool = True,
    data_source: Optional[dict[str, Any]] = None,
    bridge: Any = None,
    market: Optional[str] = None,
    allow_stale: bool = False,
    max_data_age_days: Optional[float] = None,
    session_id: Optional[str] = None,
    store: Any = None,
) -> BarSeries:
    symbol, explicit_market = split_symbol(symbol)
    market = market or explicit_market
    # A named operator dataset or local file is the ONLY source for this series.
    # No gateway call, no cache lookup, no fallback.
    if data_source:
        source = normalize_data_source(data_source)
        from .local_datasets import is_local_data_source, load_local_series  # noqa: PLC0415

        if is_local_data_source(source):
            return load_local_series(
                source, symbol, interval, start=start, end=end,
                session_id=session_id, agent_memory_store=store,
            )
        return await fetch_custom_series(
            bridge, source, symbol, interval, start=start, end=end
        )

    # The DURABLE cache comes first: history the runtime has already paid for
    # is kept on this machine, so a repeat run is served from it and the whole
    # stack (the backtest, the regimes, the Monte-Carlo and the trade-log
    # analysis) reads the SAME local bars.
    # If cached bars are stale, fall through to the live gateway to refresh
    # instead of aborting on our own cache.
    stale_cache_error: Optional[StaleData] = None
    cache = getattr(gateway, "history_cache", None)
    if cache is not None and getattr(cache, "available", False):
        cached = cache.lookup(symbol, interval, adjusted=adjusted,
                              start=start, end=end)
        if cached:
            series = series_from_rows(symbol, interval, cached, source="cache")
            if series.length:
                try:
                    _assert_fresh(series, symbol=symbol, interval=interval,
                                  end=end, data_source=data_source,
                                  allow_stale=allow_stale,
                                  max_data_age_days=max_data_age_days)
                    return series
                except StaleData as exc:
                    stale_cache_error = exc

    result = await gateway.get_historical_prices(
        symbol, market, start=start, end=end, interval=interval, adjusted=adjusted
    )
    if (
        isinstance(result, MarketError)
        and market is None
        and result.code == "INVALID_REQUEST"
        and "ambiguous" in str(result.message).lower()
    ):
        # A bare multi-listed ticker is genuinely ambiguous, and the gateway is
        # right not to guess. For a quant backtest the strategy universe is the
        # caller's declaration, so a US retry is the one explicit, reported
        # disambiguation — never a silent pick inside the resolver.
        market = "US"
        result = await gateway.get_historical_prices(
            symbol, market, start=start, end=end, interval=interval, adjusted=adjusted
        )
    if isinstance(result, MarketError):
        if stale_cache_error is not None:
            raise stale_cache_error
        if result.code in ("DATA_NOT_AVAILABLE", "INVALID_REQUEST"):
            raise InvalidSymbol(
                f"no {interval} data for {symbol}: {result.message}",
                detail={"symbol": symbol, "interval": interval, "provider": result.provider},
            )
        raise MissingData(
            f"could not load {interval} data for {symbol}: {result.message}",
            detail={"symbol": symbol, "interval": interval, "code": result.code},
        )
    market_store = getattr(gateway, "market_store", None)
    if market_store is not None:
        try:
            market_store.save_snapshot("historical", result)
        except Exception:  # noqa: BLE001 - provenance persistence is best-effort
            pass
    series = series_from_historical(result)
    if series.length == 0:
        raise MissingData(f"{symbol} returned no bars at {interval}",
                          detail={"symbol": symbol, "interval": interval})
    _assert_fresh(series, symbol=symbol, interval=interval,
                  end=end, data_source=data_source,
                  allow_stale=allow_stale,
                  max_data_age_days=max_data_age_days)
    # Keep what we just fetched, so the next request for this window is a hit.
    if cache is not None and getattr(cache, "available", False):
        bars = getattr(result, "bars", None) or []
        if bars:
            provider = str(getattr(result, "provider", "") or "unknown")
            cache.store(symbol, interval, provider, adjusted,
                        [_bar_row(bar) for bar in bars])
    return series


def _bar_row(bar: Any) -> dict[str, Any]:
    """A bar as the durable store wants it, whether it is a model or a dict."""
    if isinstance(bar, dict):
        return {k: bar.get(k) for k in
                ("timestamp", "open", "high", "low", "close", "volume", "vwap")}
    return {k: getattr(bar, k, None) for k in
            ("timestamp", "open", "high", "low", "close", "volume", "vwap")}


async def resolve_dataset(
    gateway,
    symbols: list[str],
    *,
    primary: str = "1d",
    confirmation: Optional[list[str]] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    adjusted: bool = True,
    data_source: Optional[dict[str, Any]] = None,
    bridge: Any = None,
    allow_stale: bool = False,
    max_data_age_days: Optional[float] = None,
    session_id: Optional[str] = None,
    store: Any = None,
) -> MarketDataset:
    confirmation = confirmation or []
    for tf in confirmation:
        from .data import INTERVAL_SECONDS

        if tf not in INTERVAL_SECONDS:
            raise UnsupportedTimeframe(f"unsupported confirmation timeframe {tf!r}")
    series: dict[str, BarSeries] = {}
    higher: dict[tuple[str, str], BarSeries] = {}
    for raw_symbol in symbols:
        symbol, market = split_symbol(raw_symbol)
        series[symbol] = await fetch_series(
            gateway, symbol, interval=primary, start=start, end=end, adjusted=adjusted,
            data_source=data_source, bridge=bridge, market=market,
            allow_stale=allow_stale, max_data_age_days=max_data_age_days,
            session_id=session_id, store=store,
        )
        for tf in confirmation:
            try:
                higher[(symbol, tf)] = await fetch_series(
                    gateway, symbol, interval=tf, start=start, end=end, adjusted=adjusted,
                    data_source=data_source, bridge=bridge, market=market,
                    allow_stale=allow_stale, max_data_age_days=max_data_age_days,
                    session_id=session_id, store=store,
                )
            except (MissingData, InvalidSymbol):
                # Confirmation data is optional; the engine warns when it is absent.
                continue
    return MarketDataset(series=series, higher=higher)


def broker_dataset_for_ctx(
    ctx: Any,
    store: Any,
    strategy: StrategySpec,
    *,
    symbols: Optional[list[str]] = None,
    connection_id: str = "",
    start: Optional[str] = None,
    end: Optional[str] = None,
    count: int = 500,
) -> MarketDataset:
    """Build a backtest dataset from the connected broker's own bars.

    Explicit broker fallback when the market-data providers carry no history
    for a broker-traded symbol (e.g. spot `XAUUSD`). Real broker history only,
    never a proxy or synthetic series.
    """
    brokers = getattr(ctx, "brokers", None)
    if brokers is None:
        try:
            from ..trade.bootstrap import get_service  # noqa: PLC0415

            brokers = get_service()
        except Exception:  # noqa: BLE001
            brokers = None
    if brokers is None:
        raise MissingData("no broker layer is available for broker-history fallback")
    try:
        connections = brokers.list_connections()
    except Exception as exc:  # noqa: BLE001
        raise MissingData(f"could not list broker connections: {exc}") from exc
    chosen = None
    requested = str(connection_id or "").strip()
    if requested:
        chosen = next((c for c in connections if str(c.get("id")) == requested), None)
    if chosen is None:
        chosen = next((c for c in connections if c.get("status") == "connected"), None)
    if chosen is None and connections:
        chosen = connections[0]
    if chosen is None:
        raise MissingData("no broker connection is available for broker-history fallback")
    from .live import LiveStrategyService  # noqa: PLC0415

    live = LiveStrategyService(store, broker=brokers)
    wanted = symbols if symbols is not None else list(strategy.universe.symbols or [])
    if isinstance(wanted, str):
        wanted = [wanted]
    cleaned = [str(s).strip().upper() for s in wanted if str(s).strip()]
    if not cleaned:
        raise MissingData("no symbols to load from the broker")
    return live.broker_dataset(
        connection_id=str(chosen.get("id")), spec=strategy, symbols=cleaned,
        start=start, end=end, count=count,
    )


async def dataset_from_strategy(
    gateway,
    strategy: StrategySpec,
    *,
    start: Optional[str] = None,
    end: Optional[str] = None,
    symbols: Optional[list[str]] = None,
    adjusted: bool = True,
    data_source: Optional[dict[str, Any]] = None,
    bridge: Any = None,
    allow_stale: bool = False,
    max_data_age_days: Optional[float] = None,
    session_id: Optional[str] = None,
    store: Any = None,
) -> MarketDataset:
    selected = [s.upper() for s in (symbols or strategy.universe.symbols)]
    # An explicit call argument wins; otherwise a strategy may PIN its source in
    # `metadata.dataSource` so a saved strategy reproduces on its own data.
    source = data_source if data_source is not None else strategy.metadata.get("dataSource")
    return await resolve_dataset(
        gateway, selected, primary=strategy.timeframes.primary,
        confirmation=strategy.timeframes.confirmation, start=start, end=end,
        adjusted=adjusted, data_source=source, bridge=bridge,
        allow_stale=allow_stale, max_data_age_days=max_data_age_days,
        session_id=session_id, store=store,
    )


def mark_broker_source(result: Any) -> None:
    """Label a result whose bars came from the connected broker's own history."""
    metadata = getattr(result, "metadata", None)
    if isinstance(metadata, dict):
        metadata["dataSource"] = {
            "kind": "broker", "label": "connected broker history",
            "provenance": "broker", "verified": True,
        }
    warnings = getattr(result, "warnings", None)
    if isinstance(warnings, list):
        warnings.append({
            "code": "BROKER_DATA_SOURCE", "severity": "warning",
            "message": "Bars came from the connected broker's own MT5 history, "
                       "not the market-data providers.",
        })


async def dataset_with_broker_fallback(
    ctx: Any,
    gateway: Any,
    store: Any,
    strategy: StrategySpec,
    args: dict[str, Any],
    source: Optional[dict[str, Any]],
    bridge: Any = None,
) -> tuple[MarketDataset, bool]:
    """Gateway dataset first; fall back to connected broker bars when absent."""
    try:
        dataset = await dataset_from_strategy(
            gateway, strategy, start=args.get("start"), end=args.get("end"),
            symbols=args.get("symbols"), data_source=source, bridge=bridge,
            allow_stale=bool(args.get("allowStaleData") or args.get("allow_stale_data") or False),
            max_data_age_days=args.get("maxDataAgeDays") or args.get("max_data_age_days"),
            session_id=getattr(ctx, "session_id", None),
            store=getattr(store, "_store", store),
        )
        return dataset, False
    except (MissingData, InvalidSymbol) as market_error:
        if source is not None:
            raise
        try:
            dataset = await asyncio.to_thread(
                broker_dataset_for_ctx, ctx, store, strategy,
                symbols=args.get("symbols"),
                connection_id=str(args.get("connectionId") or ""),
                start=args.get("start"), end=args.get("end"),
            )
        except (MissingData, InvalidSymbol):
            raise market_error
        return dataset, True


__all__ = [
    "broker_dataset_for_ctx", "dataset_from_strategy",
    "dataset_with_broker_fallback", "fetch_series", "mark_broker_source",
    "resolve_dataset",
]
