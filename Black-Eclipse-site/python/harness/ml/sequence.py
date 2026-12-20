"""Causal sequence window builder for time-series deep learning models.

Constructs 3D tensors ``(M, lookback, F)`` strictly causally: window ``i`` at
time ``t`` contains only observations ``[t - lookback + 1 .. t]`` from the
SAME symbol (never crossing symbol boundaries or leaking future rows).
"""

from __future__ import annotations

from typing import Optional

import numpy as np


def build_causal_windows(
    X: np.ndarray,
    y: Optional[np.ndarray] = None,
    *,
    lookback: int = 20,
    stride: int = 1,
    symbols: Optional[list[str]] = None,
) -> tuple[np.ndarray, Optional[np.ndarray], np.ndarray]:
    """Build strictly causal 3D windows ``(M, lookback, F)`` from a 2D matrix.

    Returns ``(X_seq, y_seq, target_row_indices)`` where ``target_row_indices``
    names the original row ``t`` whose features end each window and whose label
    ``y[t]`` is paired with it.
    """
    arr = np.asarray(X, dtype=np.float32)
    if arr.ndim != 2:
        raise ValueError("X must be a 2-D matrix")
    n, d = arr.shape
    lb = max(1, int(lookback))
    st = max(1, int(stride))

    if symbols is None or len(symbols) != n:
        groups = [np.arange(n, dtype=int)]
    else:
        by_sym: dict[str, list[int]] = {}
        for idx, sym in enumerate(symbols):
            by_sym.setdefault(str(sym), []).append(idx)
        groups = [np.asarray(idxs, dtype=int) for idxs in by_sym.values()]

    windows: list[np.ndarray] = []
    targets: list[int] = []
    for idxs in groups:
        if idxs.size < lb:
            continue
        for pos in range(lb - 1, idxs.size, st):
            slice_idx = idxs[pos - lb + 1:pos + 1]
            windows.append(arr[slice_idx])
            targets.append(int(idxs[pos]))

    if not windows:
        empty_x = np.empty((0, lb, d), dtype=np.float32)
        empty_y = None if y is None else np.empty((0,), dtype=float)
        return empty_x, empty_y, np.empty((0,), dtype=int)

    order = np.argsort(targets, kind="mergesort")
    X_seq = np.stack([windows[i] for i in order], axis=0)
    t_idx = np.asarray([targets[i] for i in order], dtype=int)
    y_seq = None if y is None else np.asarray(y, dtype=float)[t_idx]
    return X_seq, y_seq, t_idx


__all__ = ["build_causal_windows"]
