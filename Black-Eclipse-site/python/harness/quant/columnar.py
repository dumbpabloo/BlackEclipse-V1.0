"""Columnar dataset storage with Parquet auto-detection and NumPy `.npz` fallback.

Stores multi-symbol OHLCV (+ optional bi-temporal ``knownAt``) series in a
compact columnar layout so cross-sectional factor panels and intraday bars can
be queried with symbol/date/``as_of`` predicate filtering without loading or
parsing giant gzipped JSON blobs.

* When ``pyarrow`` or ``fastparquet`` is installed, writes standard ``.parquet``.
* Otherwise falls back to zero-dependency compressed NumPy ``.npz`` columnar
  arrays with the exact same read/write/query contract.
"""

from __future__ import annotations

import importlib.util
import os
from typing import Any, Mapping, Optional, Sequence

import numpy as np

from .point_in_time import filter_point_in_time


def detect_columnar_backend() -> str:
    """Return ``'parquet'`` if a Parquet engine is installed, else ``'npz'``."""
    if importlib.util.find_spec("pyarrow") or importlib.util.find_spec("fastparquet"):
        return "parquet"
    return "npz"


def _flatten(series: Mapping[str, Sequence[Mapping[str, Any]]]) -> dict[str, list[Any]]:
    cols: dict[str, list[Any]] = {
        "symbol": [],
        "timestamp": [],
        "knownAt": [],
        "open": [],
        "high": [],
        "low": [],
        "close": [],
        "volume": [],
    }
    for symbol, rows in sorted(series.items()):
        for r in rows:
            ts = str(r.get("timestamp") or "")
            cols["symbol"].append(str(symbol))
            cols["timestamp"].append(ts)
            cols["knownAt"].append(str(r.get("knownAt") or ts))
            cols["open"].append(float(r.get("open", np.nan)))
            cols["high"].append(float(r.get("high", np.nan)))
            cols["low"].append(float(r.get("low", np.nan)))
            cols["close"].append(float(r.get("close", np.nan)))
            cols["volume"].append(float(r.get("volume", 0.0)))
    return cols


def write_columnar(
    path_stem: str,
    series: Mapping[str, Sequence[Mapping[str, Any]]],
    *,
    backend: Optional[str] = None,
) -> dict[str, Any]:
    """Write ``series`` in columnar format and return ``{path, backend, rows}``."""
    chosen = backend or detect_columnar_backend()
    cols = _flatten(series)
    n_rows = len(cols["symbol"])
    os.makedirs(os.path.dirname(os.path.abspath(path_stem)), exist_ok=True)

    if chosen == "parquet":
        import pandas as pd

        out_path = path_stem if path_stem.endswith(".parquet") else f"{path_stem}.parquet"
        df = pd.DataFrame(cols)
        df.to_parquet(out_path, index=False)
        return {"path": out_path, "backend": "parquet", "rows": n_rows}

    out_path = path_stem if path_stem.endswith(".npz") else f"{path_stem}.npz"
    np.savez_compressed(
        out_path,
        symbol=np.asarray(cols["symbol"], dtype=str),
        timestamp=np.asarray(cols["timestamp"], dtype=str),
        knownAt=np.asarray(cols["knownAt"], dtype=str),
        open=np.asarray(cols["open"], dtype=np.float64),
        high=np.asarray(cols["high"], dtype=np.float64),
        low=np.asarray(cols["low"], dtype=np.float64),
        close=np.asarray(cols["close"], dtype=np.float64),
        volume=np.asarray(cols["volume"], dtype=np.float64),
    )
    return {"path": out_path, "backend": "npz", "rows": n_rows}


def read_columnar(
    path: str,
    *,
    symbols: Optional[Sequence[str]] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    as_of: Optional[str] = None,
) -> dict[str, list[dict[str, Any]]]:
    """Read a columnar dataset with optional symbol, date-range, and ``as_of`` filters."""
    sym_set = {str(s) for s in symbols} if symbols else None

    if path.endswith(".parquet"):
        import pandas as pd

        df = pd.read_parquet(path)
        raw_rows = df.to_dict(orient="records")
    else:
        with np.load(path, allow_pickle=False) as data:
            syms = data["symbol"]
            tss = data["timestamp"]
            knowns = data["knownAt"]
            opens = data["open"]
            highs = data["high"]
            lows = data["low"]
            closes = data["close"]
            vols = data["volume"]

            mask = np.ones(len(syms), dtype=bool)
            if sym_set is not None:
                mask &= np.isin(syms, list(sym_set))
            if start:
                mask &= tss >= str(start)
            if end:
                mask &= tss <= str(end)

            idxs = np.nonzero(mask)[0]
            raw_rows = [
                {
                    "symbol": str(syms[i]),
                    "timestamp": str(tss[i]),
                    "knownAt": str(knowns[i]),
                    "open": float(opens[i]),
                    "high": float(highs[i]),
                    "low": float(lows[i]),
                    "close": float(closes[i]),
                    "volume": float(vols[i]),
                }
                for i in idxs
            ]

    if sym_set is not None:
        raw_rows = [r for r in raw_rows if str(r["symbol"]) in sym_set]
    if start:
        raw_rows = [r for r in raw_rows if str(r["timestamp"]) >= str(start)]
    if end:
        raw_rows = [r for r in raw_rows if str(r["timestamp"]) <= str(end)]
    if as_of:
        raw_rows = filter_point_in_time(raw_rows, as_of=as_of)

    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in raw_rows:
        grouped.setdefault(str(row["symbol"]), []).append(row)
    return grouped


__all__ = ["detect_columnar_backend", "read_columnar", "write_columnar"]
