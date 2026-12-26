"""Unit tests for PCA factor concentration and OLS attribution."""

from __future__ import annotations

import numpy as np
import pandas as pd

from harness.quant.factor_attribution import (
    evaluate_diversification_gate,
    factor_concentration_score,
    fama_french_attribution,
    pca_decompose,
)


def test_pca_decompose_identifies_dominant_component() -> None:
    rng = np.random.default_rng(10)
    common = rng.normal(0, 1, size=200)
    df = pd.DataFrame({
        "s1": common + 0.05 * rng.normal(size=200),
        "s2": common + 0.05 * rng.normal(size=200),
        "s3": -common + 0.05 * rng.normal(size=200),
    })
    res = pca_decompose(df)
    assert res.top_concentration() > 0.95


def test_factor_concentration_catches_stealth_clone() -> None:
    rng = np.random.default_rng(20)
    f1 = pd.Series(rng.normal(0, 1, size=200))
    f2 = pd.Series(rng.normal(0, 1, size=200))
    # Two survivors share f1 heavily with opposite f2 noise -> modest pairwise corr
    s1 = f1 + 0.8 * f2
    s2 = f1 - 0.8 * f2
    clone = f1 + 0.1 * pd.Series(rng.normal(0, 1, size=200))
    ortho = pd.Series(rng.normal(0, 1, size=200))

    assert factor_concentration_score(clone, [s1, s2]) > 0.8
    assert factor_concentration_score(ortho, [s1, s2]) < 0.1


def test_evaluate_diversification_gate_handles_pass_fail_unavailable() -> None:
    rng = np.random.default_rng(30)
    base = pd.Series(rng.normal(0, 1, size=120))
    other = pd.Series(rng.normal(0, 1, size=120))

    assert evaluate_diversification_gate(base, [other])["passed"] is True
    dup = evaluate_diversification_gate(base, [base * 0.9 + 0.05])
    assert dup["passed"] is False
    assert "correlation=" in dup["rejectionReason"]

    short = evaluate_diversification_gate([0.1] * 10, [[0.2] * 10])
    assert short["status"] == "UNAVAILABLE"
    assert short["passed"] is None


def test_fama_french_attribution_recovers_alpha_and_betas() -> None:
    rng = np.random.default_rng(5)
    n = 300
    mkt = rng.normal(0.0005, 0.01, size=n)
    smb = rng.normal(0.0, 0.005, size=n)
    noise = rng.normal(0.0, 0.0005, size=n)
    strat = pd.Series(0.001 + 1.2 * mkt - 0.5 * smb + noise)
    factors = pd.DataFrame({"MKT": mkt, "SMB": smb})

    res = fama_french_attribution(strat, factors)
    assert abs(res.alpha - 0.001) < 0.0002
    assert abs(res.betas["MKT"] - 1.2) < 0.05
    assert abs(res.betas["SMB"] + 0.5) < 0.05
    assert res.r_squared > 0.95
