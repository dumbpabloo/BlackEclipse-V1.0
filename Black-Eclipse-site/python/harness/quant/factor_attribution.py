"""Factor attribution and PCA-based diversification analysis.

Pairwise correlation alone misses stealthy redundancy: several strategies can
each sit below `|corr| < 0.6` yet still load heavily on the same first principal
component (a hidden momentum, beta, or vol driver).

Provides:
  * `pca_decompose(returns_matrix)` — eigendecomposition of survivor covariance.
  * `factor_concentration_score(new_returns, survivor_returns)` — R² share of a
    candidate's variance lying along the survivor set's PC1.
  * `fama_french_attribution(strategy_returns, factor_returns)` — OLS alpha,
    betas, t-stats, and R².
  * `evaluate_diversification_gate(...)` — transparent pass/fail/`UNAVAILABLE`
    envelope for research-loop survivor selection.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Sequence

import numpy as np
import pandas as pd

__all__ = [
    "PCAResult",
    "AttributionResult",
    "pca_decompose",
    "factor_concentration_score",
    "fama_french_attribution",
    "evaluate_diversification_gate",
]


@dataclass(frozen=True)
class PCAResult:
    """Eigendecomposition of a (time x strategy) return covariance matrix."""

    eigenvalues: np.ndarray
    eigenvectors: np.ndarray
    explained_variance_ratio: np.ndarray
    top_loadings: pd.Series

    def top_concentration(self) -> float:
        """Fraction of total variance explained by the first principal component."""
        return (
            float(self.explained_variance_ratio[0])
            if self.explained_variance_ratio.size
            else 0.0
        )


def pca_decompose(returns_matrix: pd.DataFrame) -> PCAResult:
    """Eigendecompose the covariance of a (time x strategy) return matrix."""
    if returns_matrix.shape[1] < 2:
        raise ValueError("Need at least 2 strategies for PCA.")
    cleaned = returns_matrix.dropna()
    if len(cleaned) < 30:
        raise ValueError("Need at least 30 aligned observations.")

    cov = np.cov(cleaned.to_numpy(dtype=float).T, ddof=1)
    eigenvalues, eigenvectors = np.linalg.eigh(cov)
    order = np.argsort(eigenvalues)[::-1]
    eigenvalues = eigenvalues[order]
    eigenvectors = eigenvectors[:, order]

    total = float(eigenvalues.sum())
    explained = eigenvalues / total if total > 0 else np.zeros_like(eigenvalues)
    top_loadings = pd.Series(
        eigenvectors[:, 0], index=returns_matrix.columns, name="pc1_loading"
    )
    return PCAResult(
        eigenvalues=eigenvalues,
        eigenvectors=eigenvectors,
        explained_variance_ratio=explained,
        top_loadings=top_loadings,
    )


def factor_concentration_score(
    new_returns: pd.Series | Sequence[float],
    survivor_returns: Sequence[pd.Series | Sequence[float]],
    *,
    min_observations: int = 60,
) -> float:
    """Fraction of `new_returns` variance projected onto survivors' PC1 in `[0, 1]`.

    Returns `0.0` when fewer than 2 survivors or fewer than `min_observations`
    aligned bars are available.
    """
    if not survivor_returns or len(survivor_returns) < 2:
        return 0.0

    new_series = (
        new_returns.copy()
        if isinstance(new_returns, pd.Series)
        else pd.Series(new_returns, dtype=float)
    )
    survivor_series = [
        s.copy().rename(s.name or f"s{i}")
        if isinstance(s, pd.Series)
        else pd.Series(s, dtype=float, name=f"s{i}")
        for i, s in enumerate(survivor_returns)
    ]

    matrix = pd.concat(survivor_series, axis=1)
    joined = pd.concat([new_series.rename("__new"), matrix], axis=1, join="inner").dropna()
    if len(joined) < min_observations or joined.shape[1] < 3:
        return 0.0

    surv_frame = joined.drop(columns="__new")
    pc1 = pca_decompose(surv_frame).eigenvectors[:, 0]
    pc1_series = surv_frame.to_numpy(dtype=float) @ pc1

    new_arr = joined["__new"].to_numpy(dtype=float)
    if new_arr.std(ddof=1) == 0 or pc1_series.std(ddof=1) == 0:
        return 0.0
    corr = float(np.corrcoef(new_arr, pc1_series)[0, 1])
    if not np.isfinite(corr):
        return 0.0
    return float(corr ** 2)


@dataclass(frozen=True)
class AttributionResult:
    """Output of an OLS factor regression."""

    alpha: float
    annualized_alpha: float
    betas: pd.Series
    t_stats: pd.Series
    r_squared: float
    n_observations: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "alpha": self.alpha,
            "annualizedAlpha": self.annualized_alpha,
            "betas": {str(k): float(v) for k, v in self.betas.items()},
            "tStats": {str(k): float(v) for k, v in self.t_stats.items()},
            "rSquared": self.r_squared,
            "nObservations": self.n_observations,
        }


def fama_french_attribution(
    strategy_returns: pd.Series,
    factor_returns: pd.DataFrame,
    *,
    annualization: int = 252,
) -> AttributionResult:
    """OLS regression of strategy returns on supplied factor returns."""
    joined = pd.concat([strategy_returns.rename("y"), factor_returns], axis=1).dropna()
    if len(joined) < 60:
        raise ValueError("Need at least 60 aligned observations for factor regression.")

    y = joined["y"].to_numpy(dtype=float)
    X = joined.drop(columns="y").to_numpy(dtype=float)
    n, d = X.shape
    design = np.column_stack([np.ones(n), X])

    coeffs, _, _, _ = np.linalg.lstsq(design, y, rcond=None)
    residuals = y - (design @ coeffs)
    sse = float(np.sum(residuals ** 2))
    sst = float(np.sum((y - y.mean()) ** 2))
    r_squared = 1.0 - sse / sst if sst > 0 else 0.0

    sigma_sq = sse / max(n - d - 1, 1)
    cov_betas = sigma_sq * np.linalg.pinv(design.T @ design)
    se = np.sqrt(np.maximum(np.diag(cov_betas), 0.0))
    t_stats = np.where(se > 0, coeffs / np.where(se > 0, se, 1.0), np.nan)

    factor_names = list(factor_returns.columns)
    return AttributionResult(
        alpha=float(coeffs[0]),
        annualized_alpha=float(coeffs[0] * annualization),
        betas=pd.Series(coeffs[1:], index=factor_names),
        t_stats=pd.Series(t_stats, index=["alpha"] + factor_names),
        r_squared=r_squared,
        n_observations=n,
    )


def _max_abs_correlation(
    candidate: pd.Series,
    survivors: Sequence[pd.Series],
    *,
    min_observations: int = 30,
) -> float | None:
    if not survivors:
        return None
    corrs: list[float] = []
    cand = candidate.dropna()
    for other in survivors:
        joined = pd.concat([cand, other.dropna()], axis=1, join="inner").dropna()
        if len(joined) < min_observations:
            continue
        if joined.iloc[:, 0].std(ddof=1) == 0 or joined.iloc[:, 1].std(ddof=1) == 0:
            continue
        c = joined.iloc[:, 0].corr(joined.iloc[:, 1])
        if pd.notna(c):
            corrs.append(abs(float(c)))
    return max(corrs) if corrs else None


def evaluate_diversification_gate(
    candidate_returns: pd.Series | Sequence[float],
    survivor_returns: Sequence[pd.Series | Sequence[float]],
    *,
    max_correlation: float = 0.60,
    max_pca_concentration: float = 0.50,
    min_corr_observations: int = 30,
    min_pca_observations: int = 60,
) -> dict[str, Any]:
    """Evaluate pairwise correlation and PCA PC1 concentration against survivors."""
    if not survivor_returns:
        return {
            "status": "OK",
            "passed": True,
            "maxCorrelation": None,
            "pcaConcentration": None,
            "rejectionReason": None,
            "note": "No prior survivors to compare against.",
        }

    cand = (
        candidate_returns.copy()
        if isinstance(candidate_returns, pd.Series)
        else pd.Series(candidate_returns, dtype=float)
    )
    survs = [
        s.copy() if isinstance(s, pd.Series) else pd.Series(s, dtype=float, name=f"s{i}")
        for i, s in enumerate(survivor_returns)
    ]

    max_corr = _max_abs_correlation(cand, survs, min_observations=min_corr_observations)
    pca_score: float | None = None
    if len(survs) >= 2:
        joined_len = len(pd.concat([cand.rename("__new"), *survs], axis=1, join="inner").dropna())
        if joined_len >= min_pca_observations:
            pca_score = factor_concentration_score(
                cand, survs, min_observations=min_pca_observations
            )

    if max_corr is None and pca_score is None:
        return {
            "status": "UNAVAILABLE",
            "passed": None,
            "maxCorrelation": None,
            "pcaConcentration": None,
            "rejectionReason": None,
            "note": "Insufficient overlapping observations to compute diversification metrics.",
        }

    if max_corr is not None and max_corr >= max_correlation:
        return {
            "status": "OK",
            "passed": False,
            "maxCorrelation": round(max_corr, 4),
            "pcaConcentration": round(pca_score, 4) if pca_score is not None else None,
            "rejectionReason": f"correlation={max_corr:.2f}>={max_correlation:.2f}",
        }

    if pca_score is not None and pca_score >= max_pca_concentration:
        return {
            "status": "OK",
            "passed": False,
            "maxCorrelation": round(max_corr, 4) if max_corr is not None else None,
            "pcaConcentration": round(pca_score, 4),
            "rejectionReason": f"pca_concentration={pca_score:.2f}>={max_pca_concentration:.2f}",
        }

    return {
        "status": "OK",
        "passed": True,
        "maxCorrelation": round(max_corr, 4) if max_corr is not None else None,
        "pcaConcentration": round(pca_score, 4) if pca_score is not None else None,
        "rejectionReason": None,
    }
