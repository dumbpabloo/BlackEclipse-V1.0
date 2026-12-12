"""Temporal validation and leakage prevention — the mandatory correctness gate.

Random train/test splitting is deliberately NOT offered: financial labels overlap
in time, so a shuffled split leaks the future into the past. This module builds
only chronological designs and purges/embargoes overlapping labels:

  * ``chronological`` — a single final-holdout (train -> test) split,
  * ``walk_forward``  — expanding or rolling windows over successive test blocks,
  * ``purged_kfold``  — contiguous test blocks with train rows whose label
    interval overlaps the test interval removed (purged) and observations just
    after the test period embargoed.

Every fold records exactly which rows were purged and embargoed, and
``assert_no_leakage`` re-derives the invariant from the fold assignments so a bug
in the split code cannot pass silently.
"""

from __future__ import annotations

import itertools
from typing import Any

import numpy as np

from .models import ML_ENGINE_VERSION, MLError, LEAKAGE_DETECTED, SplitSpec
from ..stats.base import INVALID_INPUT, INSUFFICIENT_DATA

#: Hard ceiling on combinatorial folds. C(N, k) grows fast; a silent 10k-fold run
#: would look like a hang, so an over-large design is refused with instructions.
MAX_CPCV_COMBINATIONS = 512


def _purge_embargo(
    train_idx: np.ndarray, test_idx: np.ndarray,
    label_start: np.ndarray, label_end: np.ndarray, spec: SplitSpec,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return ``(kept, purged, embargoed)`` train indices for one fold."""
    if train_idx.size == 0 or test_idx.size == 0:
        return train_idx, np.array([], dtype=int), np.array([], dtype=int)
    test_ls = int(label_start[test_idx].min())
    test_le = int(label_end[test_idx].max())

    keep: list[int] = []
    purged: list[int] = []
    embargoed: list[int] = []
    for i in train_idx:
        ls, le = int(label_start[i]), int(label_end[i])
        overlaps = not (le < test_ls or ls > test_le)
        if spec.purge and overlaps:
            purged.append(i)
            continue
        # Embargo: training rows that start within `embargo` periods AFTER the
        # test label window are dropped to break short-horizon serial dependence.
        if spec.embargo > 0 and test_le < ls <= test_le + spec.embargo:
            embargoed.append(i)
            continue
        keep.append(i)
    return (np.asarray(keep, dtype=int), np.asarray(purged, dtype=int),
            np.asarray(embargoed, dtype=int))


def _fold(index: int, train: np.ndarray, test: np.ndarray, purged: np.ndarray,
          embargoed: np.ndarray, label_start: np.ndarray, label_end: np.ndarray) -> dict[str, Any]:
    return {
        "index": index,
        "trainIdx": train.tolist(),
        "testIdx": test.tolist(),
        "purgedIdx": purged.tolist(),
        "embargoedIdx": embargoed.tolist(),
        "nTrain": int(train.size),
        "nTest": int(test.size),
        "nPurged": int(purged.size),
        "nEmbargoed": int(embargoed.size),
        "trainStart": int(label_start[train].min()) if train.size else None,
        "trainEnd": int(label_end[train].max()) if train.size else None,
        "testStart": int(label_start[test].min()) if test.size else None,
        "testEnd": int(label_end[test].max()) if test.size else None,
    }


def build_splits(spec: SplitSpec, label_start: np.ndarray, label_end: np.ndarray) -> list[dict[str, Any]]:
    """Build the fold list for a split specification."""
    label_start = np.asarray(label_start, dtype=int)
    label_end = np.asarray(label_end, dtype=int)
    t = label_start.size
    if t < 8:
        raise MLError(INSUFFICIENT_DATA, f"{t} rows; at least 8 required for temporal splitting", 422)
    if spec.method not in ("chronological", "walk_forward", "purged_kfold", "combinatorial_purged"):
        raise MLError(INVALID_INPUT, f"unknown split method {spec.method!r}")
    n_splits = max(2, int(spec.n_splits))

    if spec.method == "combinatorial_purged":
        return _build_cpcv(spec, label_start, label_end, n_splits)

    if spec.method == "chronological":
        test_size = spec.test_size or max(1, t // 5)
        if test_size >= t - 1:
            raise MLError(INVALID_INPUT, "test_size leaves no training rows")
        all_idx = np.arange(t)
        test = all_idx[t - test_size:]
        train_pool = all_idx[: t - test_size]
        train, purged, emb = _purge_embargo(train_pool, test, label_start, label_end, spec)
        if train.size == 0:
            raise MLError(INSUFFICIENT_DATA, "purge/embargo removed every training row", 422)
        return [_fold(0, train, test, purged, emb, label_start, label_end)]

    if spec.method == "walk_forward":
        test_size = spec.test_size or max(1, t // (n_splits + 1))
        first_test_start = t - n_splits * test_size
        min_train = spec.min_train_size or max(1, test_size)
        if first_test_start < min_train:
            raise MLError(INVALID_INPUT, "not enough rows for the requested walk-forward windows")
        folds = []
        all_idx = np.arange(t)
        for k in range(n_splits):
            ts = first_test_start + k * test_size
            te = min(t, ts + test_size)
            test = all_idx[ts:te]
            if spec.window_mode == "rolling" and spec.window > 0:
                train_pool = all_idx[max(0, ts - spec.window):ts]
            else:
                train_pool = all_idx[:ts]
            train, purged, emb = _purge_embargo(train_pool, test, label_start, label_end, spec)
            if train.size == 0:
                continue
            folds.append(_fold(k, train, test, purged, emb, label_start, label_end))
        if not folds:
            raise MLError(INSUFFICIENT_DATA, "no valid walk-forward folds were produced", 422)
        return folds

    # purged_kfold
    all_idx = np.arange(t)
    test_size = spec.test_size or max(1, t // n_splits)
    folds = []
    for k in range(n_splits):
        ts = k * test_size
        if ts >= t:
            break
        te = min(t, ts + test_size)
        test = all_idx[ts:te]
        pool = np.concatenate([all_idx[:ts], all_idx[te:]])
        train, purged, emb = _purge_embargo(pool, test, label_start, label_end, spec)
        if train.size == 0:
            continue
        folds.append(_fold(k, train, test, purged, emb, label_start, label_end))
    if not folds:
        raise MLError(INSUFFICIENT_DATA, "no valid purged folds were produced", 422)
    return folds


def _purge_embargo_blocks(
    train_idx: np.ndarray, test_blocks: list[np.ndarray],
    label_start: np.ndarray, label_end: np.ndarray, spec: SplitSpec,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Purge/embargo against several disjoint test *blocks* (CPCV with k>1).

    A disjoint test set has no single ``[min,max]`` window — using its span would
    purge the whole timeline between groups. Each held-out group is treated as its
    own test interval, and a training row is purged if its label overlaps any one
    of them.
    """
    intervals: list[tuple[int, int]] = []
    for block in test_blocks:
        if block.size:
            intervals.append((int(label_start[block].min()), int(label_end[block].max())))
    keep: list[int] = []
    purged: list[int] = []
    embargoed: list[int] = []
    for i in train_idx:
        ls, le = int(label_start[i]), int(label_end[i])
        if spec.purge and any(not (le < t_ls or ls > t_le) for t_ls, t_le in intervals):
            purged.append(i)
            continue
        if spec.embargo > 0 and any(t_le < ls <= t_le + spec.embargo for _tls, t_le in intervals):
            embargoed.append(i)
            continue
        keep.append(i)
    return (np.asarray(keep, dtype=int), np.asarray(purged, dtype=int),
            np.asarray(embargoed, dtype=int))


def _contiguous_groups(n_rows: int, n_groups: int) -> list[np.ndarray]:
    """Split ``[0..n_rows)`` into ``n_groups`` near-equal contiguous blocks."""
    return [np.asarray(g, dtype=int) for g in np.array_split(np.arange(n_rows), n_groups) if g.size]


def _build_cpcv(spec: SplitSpec, label_start: np.ndarray, label_end: np.ndarray,
                n_groups: int) -> list[dict[str, Any]]:
    """Combinatorial purged cross-validation folds.

    Contiguous groups are held out in every ``k``-of-``N`` combination; each fold
    purges train labels that overlap the held-out block and embargoes rows just
    after it. This is the López de Prado CPCV design: many overlapping test sets
    rather than one split, so the out-of-sample distribution — not a single lucky
    window — is what the backtest reports.
    """
    t = int(label_start.size)
    groups = _contiguous_groups(t, n_groups)
    n_groups = len(groups)
    if n_groups < 2:
        raise MLError(INSUFFICIENT_DATA, "CPCV needs at least 2 groups", 422)
    k = max(1, int(spec.n_test_groups))
    if k >= n_groups:
        raise MLError(INVALID_INPUT, "n_test_groups must be smaller than n_splits", 422)
    n_combos = _comb(n_groups, k)
    if n_combos > MAX_CPCV_COMBINATIONS:
        raise MLError(
            INVALID_INPUT,
            f"{n_combos} CPCV folds exceeds the {MAX_CPCV_COMBINATIONS} cap; "
            "reduce n_splits or n_test_groups",
        )
    all_idx = np.arange(t)
    folds: list[dict[str, Any]] = []
    for index, combo in enumerate(itertools.combinations(range(n_groups), k)):
        blocks = [groups[g] for g in combo]
        test = np.sort(np.concatenate(blocks))
        pool = all_idx[~np.isin(all_idx, test)]
        train, purged, emb = _purge_embargo_blocks(pool, blocks, label_start, label_end, spec)
        if train.size == 0:
            continue
        fold = _fold(index, train, test, purged, emb, label_start, label_end)
        fold["testGroups"] = list(combo)
        folds.append(fold)
    if not folds:
        raise MLError(INSUFFICIENT_DATA, "no valid CPCV folds were produced", 422)
    return folds


def _comb(n: int, k: int) -> int:
    if k < 0 or k > n:
        return 0
    result = 1
    for i in range(k):
        result = result * (n - i) // (i + 1)
    return result


def cpcv_paths(folds: list[dict[str, Any]], n_groups: int, k_test: int) -> list[dict[str, Any]]:
    """Resolve CPCV folds into balanced backtest *paths*.

    A path is a maximal set of test folds that never reuses a group, so concatenating
    them covers the timeline once. There are ``C(N-1, k-1)`` paths, each holding
    ``N/k`` folds. Assignment is an exact backtracking resolution of the fold
    hypergraph; if no resolution exists for these parameters the call fails honestly
    rather than emitting a path that double-counts a group. Folds built without the
    ``testGroups`` field (e.g. other methods) raise ``MLError``.
    """
    n_paths = _comb(int(n_groups) - 1, max(1, int(k_test)) - 1)
    if n_paths <= 0:
        raise MLError(INVALID_INPUT, "CPCV path count is zero for these parameters", 422)
    items: list[tuple[int, frozenset[int]]] = []
    for fold in folds:
        groups = fold.get("testGroups")
        if not groups:
            raise MLError(INVALID_INPUT, "fold is missing testGroups; not a CPCV fold", 422)
        items.append((int(fold["index"]), frozenset(int(g) for g in groups)))

    buckets: list[set[int]] = [set() for _ in range(n_paths)]
    assign: dict[int, int] = {}
    nodes = 0
    cap = 200_000

    def _place(i: int) -> bool:
        nonlocal nodes
        nodes += 1
        if nodes > cap:
            return False
        if i == len(items):
            return True
        fold_index, groups = items[i]
        # Least-loaded path first, so path sizes stay balanced.
        for bucket in sorted(range(n_paths), key=lambda b: len(buckets[b])):
            if buckets[bucket] & groups:
                continue
            buckets[bucket] |= groups
            assign[fold_index] = bucket
            if _place(i + 1):
                return True
            buckets[bucket].difference_update(groups)
            assign.pop(fold_index, None)
        return False

    if not _place(0):
        raise MLError(
            INVALID_INPUT,
            "could not resolve CPCV paths for these parameters; reduce n_splits or "
            "n_test_groups",
            422,
        )
    return [
        {
            "path": bucket,
            "folds": [idx for idx in sorted(assign) if assign[idx] == bucket],
            "groups": sorted(buckets[bucket]),
        }
        for bucket in range(n_paths)
    ]


def cpcv_summary(folds: list[dict[str, Any]], n_groups: int, k_test: int) -> dict[str, Any]:
    """Fold/path counts for a CPCV design (pure arithmetic, no fabrication)."""
    paths = cpcv_paths(folds, n_groups, k_test)
    return {
        "method": "combinatorial_purged",
        "nGroups": int(n_groups),
        "nTestGroups": int(k_test),
        "nFolds": len(folds),
        "nPaths": len(paths),
        "segmentsPerPath": sorted({len(p["folds"]) for p in paths}),
        "foldPurged": sum(f["nPurged"] for f in folds),
        "foldEmbargoed": sum(f["nEmbargoed"] for f in folds),
    }


def _contiguous_runs(indices: np.ndarray) -> list[np.ndarray]:
    """Split sorted row indices into maximal runs of consecutive integers."""
    if indices.size == 0:
        return []
    arr = np.sort(np.asarray(indices, dtype=int))
    breaks = np.where(np.diff(arr) > 1)[0] + 1
    return [run for run in np.split(arr, breaks) if run.size]


def assert_no_leakage(folds: list[dict[str, Any]], label_start: np.ndarray,
                      label_end: np.ndarray) -> None:
    """Verify no kept training label interval overlaps any test label interval.

    Test rows are grouped into contiguous runs first, so a disjoint test set (CPCV
    with k>1) is checked against each held-out block rather than the empty span
    between blocks. Raises ``MLError(LEAKAGE_DETECTED)`` if a fold leaks. This is
    re-derived from the fold assignments, independent of the split construction.
    """
    label_start = np.asarray(label_start, dtype=int)
    label_end = np.asarray(label_end, dtype=int)
    for fold in folds:
        test = np.asarray(fold["testIdx"], dtype=int)
        train = np.asarray(fold["trainIdx"], dtype=int)
        if test.size == 0 or train.size == 0:
            continue
        intervals = [
            (int(label_start[run].min()), int(label_end[run].max()))
            for run in _contiguous_runs(test)
        ]
        for i in train:
            ls, le = int(label_start[i]), int(label_end[i])
            if any(not (le < t_ls or ls > t_le) for t_ls, t_le in intervals):
                raise MLError(
                    LEAKAGE_DETECTED,
                    f"fold {fold['index']}: training label [{ls},{le}] overlaps a test "
                    f"window {intervals}",
                    422,
                )


def coverage_summary(folds: list[dict[str, Any]], n_rows: int) -> dict[str, Any]:
    """A compact, UI-facing summary of the split design (real assignments)."""
    return {
        "engineVersion": ML_ENGINE_VERSION,
        "nRows": int(n_rows),
        "nFolds": len(folds),
        "folds": [
            {
                "index": f["index"], "nTrain": f["nTrain"], "nTest": f["nTest"],
                "nPurged": f["nPurged"], "nEmbargoed": f["nEmbargoed"],
                "trainStart": f["trainStart"], "trainEnd": f["trainEnd"],
                "testStart": f["testStart"], "testEnd": f["testEnd"],
            }
            for f in folds
        ],
    }


def fold_assignments(folds: list[dict[str, Any]], n_rows: int) -> list[dict[str, Any]]:
    """Per-row assignment records for persistence and the split visualizer.

    A row belongs to exactly one role within a fold: train, test, purged or
    embargoed. Rows outside every fold are omitted (the UI renders the gap).
    """
    records: list[dict[str, Any]] = []
    for fold in folds:
        for role, key in (("test", "testIdx"), ("train", "trainIdx"),
                          ("purged", "purgedIdx"), ("embargoed", "embargoedIdx")):
            for i in fold[key]:
                records.append({"fold": fold["index"], "row": int(i), "role": role})
    return records


__all__ = ["build_splits", "assert_no_leakage", "coverage_summary", "fold_assignments",
           "cpcv_paths", "cpcv_summary"]
