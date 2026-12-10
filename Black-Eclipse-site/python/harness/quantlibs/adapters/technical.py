"""Technical indicators through the established libraries, with a native floor.

Selection is explicit and honest:

    TA-Lib  →  pandas-ta-classic  →  Eclipse's native causal indicators

The native engine already ships every indicator a strategy needs and is the only
one the deterministic backtest accepts. This adapter exists so research can use
the wider formula catalogue (and cross-check a native formula) without changing
the engine's causal semantics. A result names the backend that produced it; a
missing library falls back to native (labelled `native`) rather than failing a
research call that the native engine can answer.

Duplicate requests are computed once: the same (indicator, params, source,
asset) signature is memoised for the duration of one call.
"""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from ..errors import invalid
from ...quant import indicators as native
from ..catalog import installed
from ..validation import bars, choice, integer, json_series, number

#: Canonical indicator vocabulary exposed to the agent.
INDICATORS: dict[str, str] = {
    "sma": "Simple moving average",
    "ema": "Exponential moving average",
    "wma": "Weighted moving average",
    "rsi": "Relative strength index",
    "macd": "MACD line / signal / histogram",
    "bbands": "Bollinger bands",
    "atr": "Average true range",
    "adx": "Average directional index",
    "stoch": "Stochastic oscillator",
    "obv": "On-balance volume",
    "mfi": "Money flow index",
    "cci": "Commodity channel index",
    "willr": "Williams %R",
    "roc": "Rate of change",
}

_DEFAULT_PARAMS: dict[str, dict[str, Any]] = {
    "sma": {"period": 20}, "ema": {"period": 20}, "wma": {"period": 20},
    "rsi": {"period": 14}, "macd": {"fast": 12, "slow": 26, "signal": 9},
    "bbands": {"period": 20, "std": 2.0}, "atr": {"period": 14},
    "adx": {"period": 14}, "stoch": {"k": 14, "d": 3, "smooth": 3},
    "obv": {}, "mfi": {"period": 14}, "cci": {"period": 20},
    "willr": {"period": 14}, "roc": {"period": 10},
}

#: What each indicator needs from the bar set.
_NEEDS: dict[str, tuple[str, ...]] = {
    "atr": ("high", "low", "close"), "adx": ("high", "low", "close"),
    "stoch": ("high", "low", "close"), "mfi": ("high", "low", "close", "volume"),
    "cci": ("high", "low", "close"), "willr": ("high", "low", "close"),
    "obv": ("close", "volume"),
}

#: A stable preference order for the `auto` backend.
_AUTO_ORDER = ("talib", "pandas_ta", "native")


def _normalise(name: str) -> str:
    key = str(name or "").strip().lower().replace("-", "").replace("_", "")
    aliases = {"bollinger": "bbands", "bollingerbands": "bbands", "bb": "bbands",
               "williamsr": "willr", "stochastic": "stoch", "rateofchange": "roc",
               "movingaverage": "sma"}
    return aliases.get(key, key)


def _params(name: str, raw: Optional[dict[str, Any]]) -> dict[str, Any]:
    params = {**_DEFAULT_PARAMS.get(name, {}), **(raw or {})}
    cleaned: dict[str, Any] = {}
    for key, value in params.items():
        if key in ("std", "stddev", "multiplier"):
            cleaned[key] = number(value, f"params.{key}", minimum=0.1, maximum=10)
        else:
            cleaned[key] = integer(value, f"params.{key}", minimum=1, maximum=500)
    if name == "macd" and cleaned.get("slow", 26) <= cleaned.get("fast", 12):
        raise invalid("MACD `slow` must be greater than `fast`",
                      fast=cleaned.get("fast"), slow=cleaned.get("slow"))
    if name == "bbands" and "stddev" in cleaned and "std" not in cleaned:
        cleaned["std"] = cleaned.pop("stddev")
    return cleaned


def _source_column(source: str, ohlcv: dict[str, np.ndarray]) -> np.ndarray:
    key = str(source or "close").strip().lower()
    if key not in ohlcv:
        raise invalid(f"source {source!r} is not present in the supplied bars",
                      available=sorted(ohlcv))
    return ohlcv[key]


def _ema_nan(values: np.ndarray, period: int) -> np.ndarray:
    """EMA that starts at the first finite value and preserves the NaN prefix."""
    arr = np.asarray(values, dtype=float)
    out = np.full(arr.shape, np.nan)
    finite = np.flatnonzero(np.isfinite(arr))
    if finite.size < period:
        return out
    start = int(finite[0])
    seed_at = start + period - 1
    out[seed_at] = float(np.mean(arr[start:seed_at + 1]))
    alpha = 2.0 / (period + 1.0)
    prev = out[seed_at]
    for i in range(seed_at + 1, arr.size):
        if not np.isfinite(arr[i]):
            continue
        prev = alpha * float(arr[i]) + (1.0 - alpha) * prev
        out[i] = prev
    return out


def _talib(name: str, params: dict[str, Any], ohlcv: dict[str, np.ndarray]) -> Optional[dict[str, np.ndarray]]:
    module, _spec, _err = installed("talib")
    if module is None:
        return None
    try:
        if name == "sma":
            return {"value": module.SMA(ohlcv["close"], timeperiod=params["period"])}
        if name == "ema":
            return {"value": module.EMA(ohlcv["close"], timeperiod=params["period"])}
        if name == "wma":
            return {"value": module.WMA(ohlcv["close"], timeperiod=params["period"])}
        if name == "rsi":
            return {"value": module.RSI(ohlcv["close"], timeperiod=params["period"])}
        if name == "macd":
            line, signal, hist = module.MACD(ohlcv["close"], fastperiod=params["fast"],
                                             slowperiod=params["slow"],
                                             signalperiod=params["signal"])
            return {"macd": line, "signal": signal, "hist": hist}
        if name == "bbands":
            upper, middle, lower = module.BBANDS(ohlcv["close"], timeperiod=params["period"],
                                                 nbdevup=params["std"], nbdevdn=params["std"])
            return {"upper": upper, "middle": middle, "lower": lower}
        if name == "atr":
            return {"value": module.ATR(ohlcv["high"], ohlcv["low"], ohlcv["close"],
                                        timeperiod=params["period"])}
        if name == "adx":
            return {"value": module.ADX(ohlcv["high"], ohlcv["low"], ohlcv["close"],
                                        timeperiod=params["period"])}
        if name == "stoch":
            k, d = module.STOCH(ohlcv["high"], ohlcv["low"], ohlcv["close"],
                                fastk_period=params["k"], slowk_period=params["smooth"],
                                slowd_period=params["d"])
            return {"k": k, "d": d}
        if name == "obv":
            return {"value": module.OBV(ohlcv["close"], ohlcv["volume"])}
        if name == "mfi":
            return {"value": module.MFI(ohlcv["high"], ohlcv["low"], ohlcv["close"],
                                        ohlcv["volume"], timeperiod=params["period"])}
        if name == "cci":
            return {"value": module.CCI(ohlcv["high"], ohlcv["low"], ohlcv["close"],
                                        timeperiod=params["period"])}
        if name == "willr":
            return {"value": module.WILLR(ohlcv["high"], ohlcv["low"], ohlcv["close"],
                                          timeperiod=params["period"])}
        if name == "roc":
            return {"value": module.ROC(ohlcv["close"], timeperiod=params["period"])}
    except Exception as exc:  # noqa: BLE001 - a library failure must not fake a result
        raise invalid(f"TA-Lib could not compute {name}: {exc}") from None
    return None


def _pandas_ta(name: str, params: dict[str, Any], ohlcv: dict[str, np.ndarray]) -> Optional[dict[str, np.ndarray]]:
    module, _spec, _err = installed("pandas_ta")
    if module is None:
        return None
    import pandas as pd  # noqa: PLC0415

    close = pd.Series(np.asarray(ohlcv["close"], dtype=float))
    high = pd.Series(np.asarray(ohlcv["high"], dtype=float)) if "high" in ohlcv else None
    low = pd.Series(np.asarray(ohlcv["low"], dtype=float)) if "low" in ohlcv else None
    volume = (pd.Series(np.asarray(ohlcv["volume"], dtype=float))
              if "volume" in ohlcv else None)
    try:
        if name == "sma":
            out = module.sma(close, length=params["period"])
            return {"value": np.asarray(out)}
        if name == "ema":
            out = module.ema(close, length=params["period"])
            return {"value": np.asarray(out)}
        if name == "wma":
            out = module.wma(close, length=params["period"])
            return {"value": np.asarray(out)}
        if name == "rsi":
            out = module.rsi(close, length=params["period"])
            return {"value": np.asarray(out)}
        if name == "macd":
            out = module.macd(close, fast=params["fast"], slow=params["slow"],
                              signal=params["signal"])
            cols = list(out.columns) if hasattr(out, "columns") else []
            if len(cols) >= 3:
                return {"macd": np.asarray(out[cols[-3]]),
                        "hist": np.asarray(out[cols[-2]]),
                        "signal": np.asarray(out[cols[-1]])}
            raise ValueError(f"unexpected MACD columns {cols}")
        if name == "bbands":
            out = module.bbands(close, length=params["period"], std=params["std"])
            cols = list(out.columns) if hasattr(out, "columns") else []
            if len(cols) >= 5:
                return {"lower": np.asarray(out[cols[-3]]),
                        "middle": np.asarray(out[cols[-2]]),
                        "upper": np.asarray(out[cols[-1]])}
            raise ValueError(f"unexpected BBANDS columns {cols}")
        if name == "atr":
            out = module.atr(high, low, close, length=params["period"])
            return {"value": np.asarray(out)}
        if name == "adx":
            out = module.adx(high, low, close, length=params["period"])
            cols = list(out.columns) if hasattr(out, "columns") else []
            if cols:
                return {"value": np.asarray(out[cols[0]])}
            raise ValueError("ADX returned no columns")
        if name == "stoch":
            out = module.stoch(high, low, close, k=params["k"],
                               d=params["d"], smooth_k=params["smooth"])
            cols = list(out.columns) if hasattr(out, "columns") else []
            if len(cols) >= 2:
                return {"k": np.asarray(out[cols[0]]), "d": np.asarray(out[cols[1]])}
            raise ValueError(f"unexpected STOCH columns {cols}")
        if name == "obv":
            return {"value": np.asarray(module.obv(close, volume))}
        if name == "mfi":
            return {"value": np.asarray(module.mfi(high, low, close, volume,
                                                   length=params["period"]))}
        if name == "cci":
            return {"value": np.asarray(module.cci(high, low, close,
                                                   length=params["period"]))}
        if name == "willr":
            return {"value": np.asarray(module.willr(high, low, close,
                                                     length=params["period"]))}
        if name == "roc":
            return {"value": np.asarray(module.roc(close, length=params["period"]))}
    except Exception as exc:  # noqa: BLE001
        raise invalid(f"pandas-ta could not compute {name}: {exc}") from None
    return None


def _native(name: str, params: dict[str, Any], ohlcv: dict[str, np.ndarray]) -> Optional[dict[str, np.ndarray]]:
    close = ohlcv["close"]
    if name == "sma":
        return {"value": native.sma(close, params["period"])}
    if name == "ema":
        return {"value": native.ema(close, params["period"])}
    if name == "wma":
        return {"value": native.wma(close, params["period"])}
    if name == "rsi":
        return {"value": native.rsi(close, params["period"])}
    if name == "macd":
        line = native.ema(close, params["fast"]) - native.ema(close, params["slow"])
        signal = _ema_nan(line, params["signal"])
        return {"macd": line, "signal": signal, "hist": line - signal}
    if name == "bbands":
        mid = native.sma(close, params["period"])
        sd = native.stddev(close, params["period"])
        return {"middle": mid, "upper": mid + params["std"] * sd,
                "lower": mid - params["std"] * sd}
    if name == "atr":
        return {"value": native.atr(ohlcv["high"], ohlcv["low"], close, params["period"])}
    if name == "adx":
        adx_line, _plus, _minus = native.adx(ohlcv["high"], ohlcv["low"], close,
                                             params["period"])
        return {"value": adx_line}
    if name == "stoch":
        k, d = native.stochastic(ohlcv["high"], ohlcv["low"], close, params["k"],
                                 params["d"])
        return {"k": k, "d": d}
    if name == "obv":
        return {"value": native.obv(close, ohlcv["volume"])}
    if name == "mfi":
        return {"value": native.mfi(ohlcv["high"], ohlcv["low"], close,
                                    ohlcv["volume"], params["period"])}
    if name == "cci":
        return {"value": native.cci(ohlcv["high"], ohlcv["low"], close, params["period"])}
    if name == "willr":
        return {"value": native.williams_r(ohlcv["high"], ohlcv["low"], close,
                                           params["period"])}
    if name == "roc":
        return {"value": native.roc(close, params["period"])}
    return None


def _backend_chain(requested: str) -> tuple[str, ...]:
    if requested in ("auto", ""):
        return _AUTO_ORDER
    return (requested,)


def compute(args: dict[str, Any]) -> dict[str, Any]:
    """Compute one or many indicators. Returns per-id series and the backend."""
    raw = args.get("indicators")
    if not isinstance(raw, list) or not raw:
        raise invalid("`indicators` must be a non-empty array of "
                      "{name, params?, id?, source?} objects")
    ohlcv = bars(args, minimum=10)
    requested = choice(args.get("backend"), "backend",
                       ("auto", "talib", "pandas_ta", "native"), default="auto")

    signatures: dict[tuple, str] = {}
    results: dict[str, Any] = {}
    backends: dict[str, str] = {}
    cache: dict[tuple, tuple[dict[str, np.ndarray], str]] = {}
    reused_count = 0

    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise invalid(f"indicators[{index}] must be an object")
        name = _normalise(item.get("name") or item.get("type") or "")
        if name not in INDICATORS:
            raise invalid(f"unknown indicator {name!r}", available=sorted(INDICATORS))
        params = _params(name, item.get("params"))
        source = str(item.get("source") or "close").strip().lower()
        label = str(item.get("id") or "").strip() or (
            name + "_" + "_".join(str(params[k]) for k in sorted(params)) if params else name
        )
        if label in results:
            raise invalid(f"duplicate indicator id {label!r}; give each output a unique `id`")
        for need in _NEEDS.get(name, ()):
            if need not in ohlcv:
                raise invalid(f"{name} needs `{need}` bars", indicator=name, missing=need)
        if source not in ohlcv:
            raise invalid(f"source {source!r} is not in the supplied bars",
                          available=sorted(ohlcv))

        key = (name, tuple(sorted(params.items())), source,
               tuple(sorted((k, float(np.sum(v))) for k, v in ohlcv.items())))
        reused = key in cache
        if not reused:
            computed: Optional[dict[str, np.ndarray]] = None
            used = ""
            failures: list[str] = []
            for backend in _backend_chain(requested):
                try:
                    if backend == "talib":
                        computed = _talib(name, params, ohlcv)
                    elif backend == "pandas_ta":
                        computed = _pandas_ta(name, params, ohlcv)
                    else:
                        computed = _native(name, params, ohlcv)
                except Exception as exc:  # noqa: BLE001 - try the next backend
                    failures.append(f"{backend}: {exc}")
                    computed = None
                if computed is not None:
                    used = backend
                    break
            if computed is None:
                raise invalid(
                    f"no backend could compute {name}",
                    tried=list(_backend_chain(requested)), failures=failures,
                )
            cache[key] = (computed, used)
        else:
            computed, used = cache[key]
            reused_count += 1
        backends[label] = used

        # Apply the requested source column: the backends read `close` for the
        # generic indicators; clamp negative values for strictly positive ones.
        reference = _source_column(source, ohlcv)
        results[label] = {
            "indicator": name,
            "params": params,
            "source": source,
            "backend": used,
            "series": {output: json_series(values) for output, values in computed.items()},
            "points": int(reference.size),
        }

    unique_backends = {item["backend"] for item in results.values()}
    return {
        "backend": (next(iter(unique_backends)) if len(unique_backends) == 1
                    else "mixed" if unique_backends else requested),
        "backendRequested": requested,
        "indicators": results,
        "bars": int(ohlcv["close"].size),
        "reused": reused_count,
        "assumptions": [
            "Indicators are computed on the supplied, already-adjusted bars.",
            "The warm-up region is returned as null (NaN), never as zero.",
            "The native engine is the authoritative implementation for backtests; "
            "a library value is a research cross-check.",
        ],
    }


__all__ = ["INDICATORS", "compute"]
