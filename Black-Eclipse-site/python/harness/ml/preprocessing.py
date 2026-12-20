"""Fit-on-train-only tabular preprocessing for the ML Research Lab.

Supports:
  * Numeric imputation: ``none`` | ``mean`` | ``median`` | ``zero``
  * Optional missingness indicator columns
  * Optional Winsorization (quantile clipping fitted on train only)
  * Scaling: ``standard`` | ``robust`` | ``minmax`` | ``none``
  * Categorical encoding for raw record dicts: ``onehot`` (with ``__other__``
    bucket) | ``ordinal`` (unseen categories map to ``-1``)

Everything is pure NumPy and JSON-serialisable (never pickle), so a fitted
preprocessor travels safely inside the model artifact alongside weights.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

import numpy as np

from .models import MLError
from ..stats.base import INVALID_INPUT

IMPUTE_MODES = ("none", "mean", "median", "zero")
SCALE_MODES = ("standard", "robust", "minmax", "none")
CATEGORICAL_MODES = ("onehot", "ordinal")


@dataclass
class PreprocessConfig:
    impute: str = "none"
    add_missing_indicators: bool = False
    clip_quantiles: Optional[tuple[float, float]] = None
    scale: str = "standard"
    categorical_mode: str = "onehot"
    max_categories: int = 32

    def to_dict(self) -> dict[str, Any]:
        return {
            "impute": self.impute,
            "addMissingIndicators": self.add_missing_indicators,
            "clipQuantiles": list(self.clip_quantiles) if self.clip_quantiles else None,
            "scale": self.scale,
            "categoricalMode": self.categorical_mode,
            "maxCategories": self.max_categories,
        }


@dataclass
class TabularPreprocessor:
    """Pure-NumPy numeric + categorical preprocessor fitted strictly on train."""

    config: PreprocessConfig = field(default_factory=PreprocessConfig)
    feature_names: list[str] = field(default_factory=list)
    output_names_: list[str] = field(default_factory=list)
    fill_values_: Optional[np.ndarray] = None
    indicator_cols_: list[int] = field(default_factory=list)
    clip_low_: Optional[np.ndarray] = None
    clip_high_: Optional[np.ndarray] = None
    center_: Optional[np.ndarray] = None
    spread_: Optional[np.ndarray] = None
    cat_vocab_: dict[str, list[str]] = field(default_factory=dict)

    def fit(self, X: np.ndarray, feature_names: Optional[list[str]] = None) -> "TabularPreprocessor":
        cfg = self.config
        if cfg.impute not in IMPUTE_MODES:
            raise MLError(INVALID_INPUT, f"unknown impute mode {cfg.impute!r}")
        if cfg.scale not in SCALE_MODES:
            raise MLError(INVALID_INPUT, f"unknown scale mode {cfg.scale!r}")

        arr = np.asarray(X, dtype=float)
        if arr.ndim != 2 or arr.shape[0] == 0:
            raise MLError(INVALID_INPUT, "preprocessor needs a non-empty 2-D matrix")
        d = arr.shape[1]
        self.feature_names = list(feature_names) if feature_names and len(feature_names) == d \
            else [f"f{i}" for i in range(d)]

        work = arr.copy()
        if cfg.add_missing_indicators:
            self.indicator_cols_ = [j for j in range(d) if not np.isfinite(work[:, j]).all()]
        else:
            self.indicator_cols_ = []

        if cfg.impute == "zero":
            self.fill_values_ = np.zeros(d, dtype=float)
        elif cfg.impute == "mean":
            fills = np.nanmean(np.where(np.isfinite(work), work, np.nan), axis=0)
            self.fill_values_ = np.where(np.isfinite(fills), fills, 0.0)
        elif cfg.impute == "median":
            fills = np.nanmedian(np.where(np.isfinite(work), work, np.nan), axis=0)
            self.fill_values_ = np.where(np.isfinite(fills), fills, 0.0)
        else:
            self.fill_values_ = None

        if self.fill_values_ is not None:
            bad = ~np.isfinite(work)
            if bad.any():
                work[bad] = np.take(self.fill_values_, np.where(bad)[1])

        if cfg.clip_quantiles is not None:
            lo_q, hi_q = float(cfg.clip_quantiles[0]), float(cfg.clip_quantiles[1])
            if not (0.0 <= lo_q < hi_q <= 1.0):
                raise MLError(INVALID_INPUT, "clip_quantiles must satisfy 0 <= low < high <= 1")
            safe = np.where(np.isfinite(work), work, np.nan)
            lo = np.nanquantile(safe, lo_q, axis=0)
            hi = np.nanquantile(safe, hi_q, axis=0)
            self.clip_low_ = np.where(np.isfinite(lo), lo, -np.inf)
            self.clip_high_ = np.where(np.isfinite(hi), hi, np.inf)
            work = np.clip(work, self.clip_low_, self.clip_high_)
        else:
            self.clip_low_ = None
            self.clip_high_ = None

        safe = np.where(np.isfinite(work), work, np.nan)
        if cfg.scale == "standard":
            center = np.nanmean(safe, axis=0)
            spread = np.nanstd(safe, axis=0, ddof=1)
        elif cfg.scale == "robust":
            center = np.nanmedian(safe, axis=0)
            q75 = np.nanquantile(safe, 0.75, axis=0)
            q25 = np.nanquantile(safe, 0.25, axis=0)
            spread = q75 - q25
        elif cfg.scale == "minmax":
            center = np.nanmin(safe, axis=0)
            spread = np.nanmax(safe, axis=0) - center
        else:
            center = np.zeros(d, dtype=float)
            spread = np.ones(d, dtype=float)

        self.center_ = np.where(np.isfinite(center), center, 0.0)
        self.spread_ = np.where((spread > 0) & np.isfinite(spread), spread, 1.0)
        self.output_names_ = list(self.feature_names) + [
            f"{self.feature_names[j]}__ismissing" for j in self.indicator_cols_
        ]
        return self

    def transform(self, X: np.ndarray) -> np.ndarray:
        if self.center_ is None or self.spread_ is None:
            raise MLError(INVALID_INPUT, "preprocessor is not fitted")
        work = np.asarray(X, dtype=float).copy()
        if work.ndim != 2 or work.shape[1] != self.center_.size:
            raise MLError(
                INVALID_INPUT,
                f"expected {self.center_.size} features, got {work.shape[1] if work.ndim == 2 else 'non-2D'}",
            )
        ind_blocks: list[np.ndarray] = []
        if self.indicator_cols_:
            for j in self.indicator_cols_:
                ind_blocks.append((~np.isfinite(work[:, j])).astype(float)[:, None])

        if self.fill_values_ is not None:
            bad = ~np.isfinite(work)
            if bad.any():
                work[bad] = np.take(self.fill_values_, np.where(bad)[1])

        if self.clip_low_ is not None and self.clip_high_ is not None:
            work = np.clip(work, self.clip_low_, self.clip_high_)

        if self.config.scale != "none":
            work = (work - self.center_) / self.spread_

        if ind_blocks:
            return np.hstack([work, *ind_blocks])
        return work

    def fit_transform(self, X: np.ndarray, feature_names: Optional[list[str]] = None) -> np.ndarray:
        return self.fit(X, feature_names=feature_names).transform(X)

    def fit_categorical(self, rows: list[dict[str, Any]], columns: list[str]) -> dict[str, list[str]]:
        """Learn per-column categorical vocabularies strictly from training rows."""
        max_k = max(1, int(self.config.max_categories))
        vocab: dict[str, list[str]] = {}
        for col in columns:
            counts: dict[str, int] = {}
            for r in rows:
                val = r.get(col)
                if val is None or (isinstance(val, str) and val.strip() == ""):
                    continue
                key = str(val)
                counts[key] = counts.get(key, 0) + 1
            ranked = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:max_k]
            vocab[col] = [k for k, _ in ranked]
        self.cat_vocab_ = vocab
        return vocab

    def transform_categorical(self, rows: list[dict[str, Any]], columns: list[str]) -> tuple[np.ndarray, list[str]]:
        """Encode categorical record columns using the train-fitted vocabulary."""
        names: list[str] = []
        blocks: list[np.ndarray] = []
        n = len(rows)
        for col in columns:
            cats = self.cat_vocab_.get(col, [])
            if self.config.categorical_mode == "ordinal":
                idx_map = {c: i for i, c in enumerate(cats)}
                arr = np.full((n, 1), -1.0, dtype=float)
                for i, r in enumerate(rows):
                    val = r.get(col)
                    if val is not None and not (isinstance(val, str) and val.strip() == ""):
                        arr[i, 0] = float(idx_map.get(str(val), -1))
                blocks.append(arr)
                names.append(col)
            else:
                width = len(cats) + 1  # +1 for __other__
                idx_map = {c: i for i, c in enumerate(cats)}
                arr = np.zeros((n, width), dtype=float)
                for i, r in enumerate(rows):
                    val = r.get(col)
                    if val is None or (isinstance(val, str) and val.strip() == ""):
                        continue
                    slot = idx_map.get(str(val), len(cats))
                    arr[i, slot] = 1.0
                blocks.append(arr)
                names.extend([f"{col}={c}" for c in cats] + [f"{col}=__other__"])
        if not blocks:
            return np.zeros((n, 0), dtype=float), []
        return np.hstack(blocks), names

    def to_dict(self) -> dict[str, Any]:
        return {
            "config": self.config.to_dict(),
            "featureNames": list(self.feature_names),
            "outputNames": list(self.output_names_),
            "fillValues": None if self.fill_values_ is None else self.fill_values_.tolist(),
            "indicatorCols": list(self.indicator_cols_),
            "clipLow": None if self.clip_low_ is None else self.clip_low_.tolist(),
            "clipHigh": None if self.clip_high_ is None else self.clip_high_.tolist(),
            "center": None if self.center_ is None else self.center_.tolist(),
            "spread": None if self.spread_ is None else self.spread_.tolist(),
            "catVocab": {k: list(v) for k, v in self.cat_vocab_.items()},
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "TabularPreprocessor":
        raw_cfg = d.get("config") or {}
        raw_clip = raw_cfg.get("clipQuantiles")
        cfg = PreprocessConfig(
            impute=str(raw_cfg.get("impute") or "none"),
            add_missing_indicators=bool(raw_cfg.get("addMissingIndicators", False)),
            clip_quantiles=(float(raw_clip[0]), float(raw_clip[1])) if raw_clip else None,
            scale=str(raw_cfg.get("scale") or "standard"),
            categorical_mode=str(raw_cfg.get("categoricalMode") or "onehot"),
            max_categories=int(raw_cfg.get("maxCategories", 32)),
        )
        p = cls(config=cfg)
        p.feature_names = list(d.get("featureNames") or [])
        p.output_names_ = list(d.get("outputNames") or [])
        p.fill_values_ = np.asarray(d["fillValues"], dtype=float) if d.get("fillValues") is not None else None
        p.indicator_cols_ = [int(i) for i in (d.get("indicatorCols") or [])]
        p.clip_low_ = np.asarray(d["clipLow"], dtype=float) if d.get("clipLow") is not None else None
        p.clip_high_ = np.asarray(d["clipHigh"], dtype=float) if d.get("clipHigh") is not None else None
        p.center_ = np.asarray(d["center"], dtype=float) if d.get("center") is not None else None
        p.spread_ = np.asarray(d["spread"], dtype=float) if d.get("spread") is not None else None
        p.cat_vocab_ = {str(k): [str(v) for v in vs] for k, vs in (d.get("catVocab") or {}).items()}
        return p


__all__ = [
    "CATEGORICAL_MODES",
    "IMPUTE_MODES",
    "PreprocessConfig",
    "SCALE_MODES",
    "TabularPreprocessor",
]
