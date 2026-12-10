"""Independent backtest engines for research cross-checks.

Eclipse's persisted experiments always run through the ONE deterministic engine
(`harness.quant.engine`). This adapter is deliberately separate: a researcher
can take the *same* signals and ask vectorbt, backtesting.py, bt or Backtrader
what they imply, then compare. Nothing here writes a persisted experiment and
nothing here is labelled Eclipse-verified.

Signals are validated boolean/0-1 arrays. The bridge derives a strict long-only
position path (enter on an entry, flatten on an exit, ignore repeated entries),
so every engine receives the same position semantics. Costs are explicit and
applied by the engine where it supports them; the returned assumptions list
what was and was not modelled.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import bars, boolean, choice, integer, number, series
from ..catalog import installed

_ENGINES = ("auto", "vectorbt", "backtesting", "bt", "backtrader", "native")
_AUTO_ORDER = ("vectorbt", "backtesting", "bt", "backtrader", "native")


def _signals(args: dict[str, Any], length: int) -> tuple[np.ndarray, np.ndarray]:
    entries = series(args.get("entries"), "entries", minimum=length)
    exits = series(args.get("exits"), "exits", minimum=length)
    if entries.size != length or exits.size != length:
        raise invalid("`entries` and `exits` must have the same length as `close`",
                      expected=length, entries=int(entries.size), exits=int(exits.size))
    if not np.all(np.isin(entries, (0, 1))) or not np.all(np.isin(exits, (0, 1))):
        raise invalid("`entries`/`exits` must contain only 0/1 (or true/false)")
    return entries.astype(bool), exits.astype(bool)


def _position(entries: np.ndarray, exits: np.ndarray) -> np.ndarray:
    position = np.zeros(entries.size, dtype=float)
    state = 0.0
    for i in range(entries.size):
        if state == 0.0 and entries[i]:
            state = 1.0
        elif state == 1.0 and exits[i]:
            state = 0.0
        position[i] = state
    return position


def _common_metrics(equity: np.ndarray, *, periods: int, trades: Optional[int] = None,
                    exposure: Optional[float] = None) -> dict[str, Any]:
    eq = np.asarray(equity, dtype=float)
    if eq.size < 2 or not np.all(np.isfinite(eq)) or np.any(eq <= 0):
        raise computation("the engine returned an invalid equity curve")
    rets = np.diff(eq) / eq[:-1]
    total = float(eq[-1] / eq[0] - 1.0)
    years = max(1e-9, (eq.size - 1) / periods)
    cagr = float((eq[-1] / eq[0]) ** (1.0 / years) - 1.0)
    vol = float(np.std(rets, ddof=1) * np.sqrt(periods)) if rets.size > 1 else None
    sharpe = (float(np.mean(rets) * periods / vol) if vol and vol > 0 else None)
    peak = np.maximum.accumulate(eq)
    dd = eq / peak - 1.0
    max_dd = float(np.min(dd))
    downside = rets[rets < 0]
    downside_vol = (float(np.std(downside, ddof=1) * np.sqrt(periods))
                    if downside.size > 1 else None)
    sortino = (float(np.mean(rets) * periods / downside_vol)
               if downside_vol and downside_vol > 0 else None)
    calmar = (float(cagr / abs(max_dd)) if max_dd < 0 else None)
    return {
        "totalReturn": total,
        "cagr": cagr,
        "volatility": vol,
        "sharpe": sharpe,
        "sortino": sortino,
        "calmar": calmar,
        "maxDrawdown": max_dd,
        "finalEquity": float(eq[-1]),
        "trades": trades,
        "exposure": exposure,
        "points": int(eq.size),
    }


def _native(close: np.ndarray, position: np.ndarray, *, commission: float,
            slippage: float, initial: float) -> dict[str, Any]:
    """A transparent vectorised approximation, not the persisted engine."""
    rets = np.zeros(close.size)
    rets[1:] = close[1:] / close[:-1] - 1.0
    turnover = np.abs(np.diff(np.concatenate([[0.0], position])))
    cost = turnover * (commission + slippage)
    # A signal at bar i is acted on at that bar's close, so the return it earns
    # starts at bar i+1 — the same convention vectorbt uses.
    strat = np.zeros(close.size)
    strat[1:] = position[:-1] * rets[1:] - cost[1:]
    equity = initial * np.cumprod(1.0 + strat)
    equity = np.concatenate([[initial], equity])
    entries = int(np.sum((position[1:] > 0.5) & (position[:-1] < 0.5)))
    return {"equity": equity, "engineMetrics": {}, "trades": entries}


def _vectorbt(close: np.ndarray, entries: np.ndarray, exits: np.ndarray, *,
              commission: float, slippage: float, initial: float) -> dict[str, Any]:
    module, spec, error = installed("vectorbt")
    if module is None:
        raise unavailable("vectorbt", capability="vectorised backtesting",
                          group="backtesting", package="vectorbt", reason=error or "")
    import pandas as pd  # noqa: PLC0415

    series_close = pd.Series(close)
    portfolio = module.Portfolio.from_signals(
        series_close,
        pd.Series(entries, index=series_close.index),
        pd.Series(exits, index=series_close.index),
        init_cash=initial, fees=commission, slippage=slippage,
        freq="1D", direction="longonly",
    )
    equity = np.asarray(portfolio.value(), dtype=float)
    trades = int(portfolio.trades.count())
    engine_metrics = {
        "totalReturn": float(portfolio.total_return()),
        "sharpe": float(portfolio.sharpe_ratio()),
        "maxDrawdown": float(portfolio.max_drawdown()),
    }
    return {"equity": equity, "engineMetrics": engine_metrics, "trades": trades}


def _backtesting(close: np.ndarray, high: np.ndarray, low: np.ndarray,
                 entries: np.ndarray, exits: np.ndarray, *, commission: float,
                 slippage: float, initial: float) -> dict[str, Any]:
    module, spec, error = installed("backtesting")
    if module is None:
        raise unavailable("backtesting", capability="rapid strategy backtesting",
                          group="backtesting", package="backtesting", reason=error or "")
    import pandas as pd  # noqa: PLC0415

    class _SignalStrategy(module.Strategy):
        def init(self) -> None:
            self.signal_entries = self.I(lambda: entries.astype(float), name="entry")
            self.signal_exits = self.I(lambda: exits.astype(float), name="exit")
            self.trade_count = 0

        def next(self) -> None:
            i = len(self.data) - 1
            if not self.position and self.signal_entries[i] > 0:
                self.buy()
                self.trade_count += 1
            elif self.position and self.signal_exits[i] > 0:
                self.position.close()

    frame = pd.DataFrame({
        "Open": close, "High": high, "Low": low, "Close": close,
        "Volume": np.full(close.size, 1.0),
    })
    result = module.Backtest(
        frame, _SignalStrategy, cash=initial, commission=commission,
        spread=max(0.0, slippage) / 2.0, exclusive_orders=True,
        finalize_trades=True, trade_on_close=True,
    ).run()
    equity = np.asarray(result["_equity_curve"]["Equity"], dtype=float)
    trades = int(result["_trades"].shape[0]) if hasattr(result["_trades"], "shape") else None
    engine_metrics = {}
    for key in ("Return [%]", "Sharpe Ratio", "Max. Drawdown [%]", "Win Rate [%]"):
        if key in result:
            engine_metrics[key] = float(result[key])
    return {"equity": equity, "engineMetrics": engine_metrics, "trades": trades}


def _bt(close: np.ndarray, entries: np.ndarray, exits: np.ndarray, *,
        commission: float, initial: float) -> dict[str, Any]:
    module, spec, error = installed("bt")
    if module is None:
        raise unavailable("bt", capability="asset-allocation backtesting",
                          group="backtesting", package="bt", reason=error or "")
    import pandas as pd  # noqa: PLC0415

    frame = pd.DataFrame({"Close": close},
                         index=pd.date_range("2000-01-03", periods=close.size, freq="B"))
    position = _position(entries, exits)
    target = pd.DataFrame({"Close": position}, index=frame.index)
    strategy = module.Strategy("signals", [
        module.algos.SelectAll(),
        module.algos.WeighTarget(target),
        module.algos.Rebalance(),
    ])
    result = module.Backtest(strategy, frame, initial_capital=initial,
                             commissions=lambda q, p: abs(q) * p * commission)
    result.run()
    equity = np.asarray(result.strategy.prices, dtype=float).ravel()
    engine_metrics: dict[str, Any] = {}
    return {"equity": equity, "engineMetrics": engine_metrics,
            "trades": None}


def _backtrader(close: np.ndarray, entries: np.ndarray, exits: np.ndarray, *,
                commission: float, initial: float) -> dict[str, Any]:
    module, spec, error = installed("backtrader")
    if module is None:
        raise unavailable("backtrader", capability="event-driven backtesting",
                          group="backtesting", package="backtrader", reason=error or "")
    import pandas as pd  # noqa: PLC0415

    frame = pd.DataFrame({
        "open": close, "high": close, "low": close, "close": close,
        "volume": np.full(close.size, 1.0),
        "openinterest": 0.0,
    }, index=pd.date_range("2000-01-03", periods=close.size, freq="B"))
    engine = module.Cerebro(stdstats=False)
    engine.broker.setcash(initial)
    engine.broker.setcommission(commission=commission)
    data = module.feeds.PandasData(dataname=frame)

    class _SignalStrategy(module.Strategy):
        params = (("entries", entries), ("exits", exits))

        def next(self) -> None:
            i = min(len(self) - 1, self.params.entries.size - 1)
            if not self.position and self.params.entries[i]:
                self.buy()
            elif self.position and self.params.exits[i]:
                self.close()

    engine.adddata(data)
    engine.addstrategy(_SignalStrategy)
    engine.addsizer(module.sizers.PercentSizer, percents=99.0)
    engine.addanalyzer(module.analyzers.TimeReturn, _name="timereturn")
    results = engine.run()
    strategy = results[0]
    daily = strategy.analyzers.timereturn.get_analysis()
    rets = np.asarray(list(daily.values()), dtype=float)
    equity = initial * np.cumprod(1.0 + rets) if rets.size else np.asarray([initial])
    equity = np.concatenate([[initial], equity[:-1]]) if equity.size else equity
    return {"equity": equity, "engineMetrics": {}, "trades": None}


def run(args: dict[str, Any]) -> dict[str, Any]:
    ohlcv = bars(args, minimum=20)
    close = ohlcv["close"]
    entries, exits = _signals(args, int(close.size))
    requested = choice(args.get("engine"), "engine", _ENGINES, default="auto")
    commission = number(args.get("commission"), "commission", minimum=0.0,
                        maximum=0.2, default=0.0005)
    slippage = number(args.get("slippage"), "slippage", minimum=0.0,
                      maximum=0.2, default=0.0)
    initial = number(args.get("initialCash"), "initialCash", minimum=1.0, default=100_000.0)
    periods = integer(args.get("periodsPerYear"), "periodsPerYear", minimum=1,
                      maximum=525_600, default=252)
    position = _position(entries, exits)
    exposure = float(np.mean(position))

    chain = _AUTO_ORDER if requested == "auto" else (requested,)
    failures: list[dict[str, Any]] = []
    for engine in chain:
        try:
            if engine == "native":
                raw = _native(close, position, commission=commission,
                              slippage=slippage, initial=initial)
            elif engine == "vectorbt":
                raw = _vectorbt(close, entries, exits, commission=commission,
                                slippage=slippage, initial=initial)
            elif engine == "backtesting":
                high = ohlcv.get("high", close)
                low = ohlcv.get("low", close)
                raw = _backtesting(close, high, low, entries, exits,
                                   commission=commission, slippage=slippage,
                                   initial=initial)
            elif engine == "bt":
                raw = _bt(close, entries, exits, commission=commission, initial=initial)
            else:
                raw = _backtrader(close, entries, exits, commission=commission,
                                  initial=initial)
            metrics = _common_metrics(raw["equity"], periods=periods,
                                      trades=raw.get("trades"), exposure=exposure)
            return {
                "operation": "backtest",
                "engine": engine,
                "engineRequested": requested,
                "signals": {"entries": int(entries.sum()), "exits": int(exits.sum()),
                            "exposure": exposure},
                "costs": {"commission": commission, "slippage": slippage},
                "metrics": metrics,
                "engineMetrics": raw.get("engineMetrics") or {},
                "equityCurve": [float(v) for v in np.asarray(raw["equity"]).ravel()],
                "assumptions": [
                    "Long-only, all-in position sizing; repeated entries while in a "
                    "position are ignored.",
                    "The position path is derived once and shared by every engine, so "
                    "differences are execution/lot semantics, not different signals.",
                    "Fees/slippage are only those the engine supports and that are "
                    "declared above; funding, borrow and taxes are not modelled.",
                    "Library results are research evidence. Persisted, Eclipse-verified "
                    "experiments must still run through the native engine.",
                ],
                "failures": failures,
            }
        except QuantLibraryError as exc:
            failures.append({"engine": engine, "error": exc.to_dict()})
        except Exception as exc:  # noqa: BLE001 - try the next engine, never fake one
            failures.append({"engine": engine,
                             "error": {"code": "ENGINE_FAILED",
                                       "message": f"{type(exc).__name__}: {exc}"}})
    raise computation("no backtest engine produced a result", failures=failures)


__all__ = ["run"]
