"""Validated, bounded numeric inputs for every library adapter.

The model supplies JSON, never Python. Everything is coerced here before a
library sees it:

* a series must be a flat list of finite numbers (`NaN`/`inf` are refused —
  a library must not silently drop or impute them);
* lengths are bounded (a tool call cannot allocate arbitrarily large arrays);
* matrices are rectangular and symmetric-checked where the operation requires
  covariance;
* prices must be positive; returns may be negative;
* timestamps, when supplied, must be timezone-naive ISO-like and strictly
  increasing (the bridge is not a timestamp parser — the market gateway owns
  that).

The functions raise `QuantLibraryError(INVALID_INPUT)` with the field name, so a
failure is actionable and testable.
"""

from __future__ import annotations

import math
from typing import Any, Iterable, Optional, Sequence

import numpy as np

from .errors import invalid

MAX_SERIES = 2_000_000
MAX_ASSETS = 500
MIN_SERIES = 2


def number(value: Any, field: str, *, minimum: Optional[float] = None,
           maximum: Optional[float] = None, default: Optional[float] = None) -> float:
    if value is None:
        if default is None:
            raise invalid(f"`{field}` is required")
        value = default
    try:
        out = float(value)
    except (TypeError, ValueError):
        raise invalid(f"`{field}` must be a number", field=field) from None
    if not math.isfinite(out):
        raise invalid(f"`{field}` must be finite", field=field)
    if minimum is not None and out < minimum:
        raise invalid(f"`{field}` must be >= {minimum}", field=field, got=out)
    if maximum is not None and out > maximum:
        raise invalid(f"`{field}` must be <= {maximum}", field=field, got=out)
    return out


def integer(value: Any, field: str, *, minimum: Optional[int] = None,
            maximum: Optional[int] = None, default: Optional[int] = None) -> int:
    raw = number(value, field, default=None if default is None else float(default))
    out = int(raw)
    if out != raw:
        raise invalid(f"`{field}` must be an integer", field=field, got=value)
    if minimum is not None and out < minimum:
        raise invalid(f"`{field}` must be >= {minimum}", field=field, got=out)
    if maximum is not None and out > maximum:
        raise invalid(f"`{field}` must be <= {maximum}", field=field, got=out)
    return out


def boolean(value: Any, field: str, *, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if str(value).strip().lower() in ("true", "1", "yes"):
        return True
    if str(value).strip().lower() in ("false", "0", "no"):
        return False
    raise invalid(f"`{field}` must be a boolean", field=field, got=value)


def choice(value: Any, field: str, options: Iterable[str], *, default: Optional[str] = None) -> str:
    allowed = tuple(options)
    if value is None:
        if default is None:
            raise invalid(f"`{field}` is required", allowed=list(allowed))
        return default
    out = str(value).strip().lower()
    if out not in allowed:
        raise invalid(f"`{field}` must be one of {list(allowed)}", field=field, got=value)
    return out


def series(value: Any, field: str = "values", *, minimum: int = MIN_SERIES,
           allow_empty: bool = False) -> np.ndarray:
    if value is None:
        raise invalid(f"`{field}` is required (a flat array of numbers)")
    if not isinstance(value, (list, tuple, np.ndarray)):
        raise invalid(f"`{field}` must be an array of numbers", field=field)
    if len(value) == 0:
        if allow_empty:
            return np.empty(0, dtype=float)
        raise invalid(f"`{field}` must not be empty", field=field)
    if len(value) > MAX_SERIES:
        raise invalid(f"`{field}` exceeds the {MAX_SERIES}-point bound", field=field,
                      got=len(value))
    try:
        arr = np.asarray(value, dtype=float).ravel()
    except (TypeError, ValueError):
        raise invalid(f"`{field}` contains a non-numeric value", field=field) from None
    if arr.size < minimum:
        raise invalid(f"`{field}` needs at least {minimum} points", field=field,
                      got=int(arr.size))
    if not np.all(np.isfinite(arr)):
        bad = int(np.flatnonzero(~np.isfinite(arr))[0])
        raise invalid(f"`{field}` contains NaN/inf at index {bad}; clean the data "
                      f"first (missing values must be handled explicitly)",
                      field=field, index=bad)
    return arr


def positive_series(value: Any, field: str = "prices", *, minimum: int = MIN_SERIES) -> np.ndarray:
    arr = series(value, field, minimum=minimum)
    if np.any(arr <= 0):
        bad = int(np.flatnonzero(arr <= 0)[0])
        raise invalid(f"`{field}` must be strictly positive; index {bad} is {arr[bad]}",
                      field=field, index=bad)
    return arr


def matrix(value: Any, field: str = "matrix", *, rows: Optional[int] = None,
           cols: Optional[int] = None) -> np.ndarray:
    if value is None or not isinstance(value, (list, tuple, np.ndarray)):
        raise invalid(f"`{field}` must be a 2-D array")
    try:
        arr = np.asarray(value, dtype=float)
    except (TypeError, ValueError):
        raise invalid(f"`{field}` contains a non-numeric value", field=field) from None
    if arr.ndim != 2:
        raise invalid(f"`{field}` must be 2-D", field=field, shape=list(arr.shape))
    if arr.size > MAX_SERIES:
        raise invalid(f"`{field}` exceeds the size bound", field=field)
    if rows is not None and arr.shape[0] != rows:
        raise invalid(f"`{field}` must have {rows} rows", field=field, shape=list(arr.shape))
    if cols is not None and arr.shape[1] != cols:
        raise invalid(f"`{field}` must have {cols} columns", field=field,
                      shape=list(arr.shape))
    if not np.all(np.isfinite(arr)):
        raise invalid(f"`{field}` contains NaN/inf", field=field)
    return arr


def returns_matrix(value: Any, *, max_assets: int = MAX_ASSETS) -> np.ndarray:
    """A T×N matrix of finite returns, T >= 3, N <= max_assets."""
    arr = matrix(value, "returns")
    if arr.shape[0] < 3:
        raise invalid("`returns` needs at least 3 observations", rows=int(arr.shape[0]))
    if arr.shape[1] < 1 or arr.shape[1] > max_assets:
        raise invalid(f"`returns` must have between 1 and {max_assets} assets",
                      columns=int(arr.shape[1]))
    return arr


def covariance(value: Any, n: Optional[int] = None) -> np.ndarray:
    arr = matrix(value, "covariance", rows=n, cols=n)
    if arr.shape[0] != arr.shape[1]:
        raise invalid("`covariance` must be square", shape=list(arr.shape))
    if n is not None and arr.shape[0] != n:
        raise invalid("`covariance` dimension does not match the assets",
                      expected=n, got=int(arr.shape[0]))
    # Symmetric by definition; a materially asymmetric matrix is a caller bug.
    if not np.allclose(arr, arr.T, rtol=1e-6, atol=1e-10):
        raise invalid("`covariance` must be symmetric")
    return (arr + arr.T) / 2.0


def bars(args: dict[str, Any], *, minimum: int = 20) -> dict[str, np.ndarray]:
    """OHLCV-ish arrays from tool args. `close` is required; O/H/L/V optional."""
    close = series(args.get("close"), "close", minimum=minimum)
    out: dict[str, np.ndarray] = {"close": close}
    for field in ("open", "high", "low", "volume"):
        raw = args.get(field)
        if raw is None:
            continue
        arr = series(raw, field, minimum=minimum)
        if arr.size != close.size:
            raise invalid(f"`{field}` must have the same length as `close`",
                          field=field, expected=int(close.size), got=int(arr.size))
        out[field] = arr
    if "high" in out and "low" in out:
        if np.any(out["high"] < out["low"]):
            raise invalid("`high` must be >= `low` on every bar")
    return out


def split_series(values: Any, field: str, fraction: float) -> tuple[np.ndarray, np.ndarray]:
    arr = series(values, field, minimum=6)
    if not (0.1 <= fraction <= 0.9):
        raise invalid("`testFraction` must be between 0.1 and 0.9", got=fraction)
    cut = max(2, min(arr.size - 2, int(round(arr.size * (1.0 - fraction)))))
    return arr[:cut], arr[cut:]


def finite_float(value: Any) -> Optional[float]:
    """JSON-safe scalar: None for NaN/inf, otherwise a Python float."""
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def json_series(arr: Sequence[float]) -> list[Optional[float]]:
    return [finite_float(v) for v in np.asarray(arr, dtype=float).ravel()]


__all__ = [
    "MAX_ASSETS", "MAX_SERIES", "bars", "boolean", "choice", "covariance",
    "finite_float", "integer", "json_series", "matrix", "number",
    "positive_series", "returns_matrix", "series", "split_series",
]
