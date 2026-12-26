"""Multiple-testing and robustness gates inspired by `101-Quant-Strategies`.

Pure, composable statistical checks that complement `verdict.py` and
`discovery/break_suite.py`:

  * `deflated_sharpe_ratio()` — Bailey & Lopez de Prado (2014) probability that
    an observed Sharpe ratio exceeds the expected maximum Sharpe under pure luck
    across `n_trials` tested configurations.
  * `evaluate_neighbour_robustness()` — checks that at least `min_positive_ratio`
    (default 80%) of neighbouring parameter sets produce a positive Sharpe.
  * `evaluate_cost_stress()` — checks survival under 3× trading cost stress.
  * `evaluate_seven_gates()` — combines profit, significance, stability,
    triple-cost, neighbour robustness, alpha, and DSR into one transparent gate
    table without fabricating missing inputs (missing metrics report `UNAVAILABLE`).
"""

from __future__ import annotations

import math
from typing import Any, Iterable, Optional

_EULER_GAMMA = 0.5772156649015329


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_ppf(p: float) -> float:
    """Inverse standard normal CDF (Acklam's rational approximation, err < 1.2e-9)."""
    if p <= 0.0:
        return -math.inf
    if p >= 1.0:
        return math.inf
    a = (
        -3.969683028665376e01,
        2.209460984245205e02,
        -2.759285104469687e02,
        1.383577518672690e02,
        -3.066479806614716e01,
        2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01,
        1.615858368580409e02,
        -1.556989798598866e02,
        6.680131188771972e01,
        -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e00,
        -2.549732539343734e00,
        4.374664141464968e00,
        2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e00,
        3.754408661907416e00,
    )
    p_low = 0.02425
    p_high = 1.0 - p_low
    if p < p_low:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
        )
    if p <= p_high:
        q = p - 0.5
        r = q * q
        return (
            (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5])
            * q
            / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
        )
    q = math.sqrt(-2.0 * math.log(1.0 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
        (((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0
    )


def deflated_sharpe_ratio(
    observed_sharpe: float,
    *,
    n_obs: int,
    n_trials: int = 1,
    skewness: float = 0.0,
    kurtosis: float = 3.0,
    sharpe_std: Optional[float] = None,
    periods_per_year: float = 252.0,
) -> dict[str, Any]:
    """Compute the Deflated Sharpe Ratio (DSR) probability in `[0, 1]`.

    Inputs are annualized `observed_sharpe` and number of return observations
    `n_obs`. `kurtosis` is Pearson kurtosis (normal = 3.0).
    """
    if not math.isfinite(observed_sharpe) or n_obs < 10 or n_trials < 1:
        return {
            "status": "UNAVAILABLE",
            "dsr": None,
            "benchmarkSharpe": None,
            "passed": False,
        }

    # Work on per-period Sharpe ratios internally
    sr = float(observed_sharpe) / math.sqrt(max(1.0, float(periods_per_year)))
    if sharpe_std is not None and math.isfinite(sharpe_std) and sharpe_std > 0:
        sr_std = float(sharpe_std) / math.sqrt(max(1.0, float(periods_per_year)))
    else:
        # Null variance of per-period Sharpe ratio
        sr_std = 1.0 / math.sqrt(float(n_obs - 1))

    if n_trials <= 1:
        sr_star = 0.0
    else:
        # Expected maximum of `n_trials` standard normals (Euler-Mascheroni approximation)
        z1 = _norm_ppf(1.0 - 1.0 / n_trials)
        z2 = _norm_ppf(1.0 - 1.0 / (n_trials * math.e))
        sr_star = sr_std * ((1.0 - _EULER_GAMMA) * z1 + _EULER_GAMMA * z2)

    denom_sq = 1.0 - skewness * sr + ((kurtosis - 1.0) / 4.0) * (sr * sr)
    denom_sq = max(denom_sq, 1e-12)
    z = (sr - sr_star) * math.sqrt(float(n_obs - 1)) / math.sqrt(denom_sq)
    dsr = _norm_cdf(z)
    bench_ann = float(sr_star * math.sqrt(max(1.0, float(periods_per_year))))

    return {
        "status": "OK",
        "dsr": round(dsr, 4),
        "benchmarkSharpe": round(bench_ann, 4),
        "nTrials": int(n_trials),
        "nObs": int(n_obs),
        "passed": dsr >= 0.95,
    }


def evaluate_neighbour_robustness(
    neighbour_sharpes: Iterable[float],
    *,
    min_positive_ratio: float = 0.80,
) -> dict[str, Any]:
    """Require >= `min_positive_ratio` of finite neighbour Sharpe ratios > 0."""
    vals = [float(x) for x in neighbour_sharpes if x is not None and math.isfinite(float(x))]
    if not vals:
        return {
            "status": "UNAVAILABLE",
            "count": 0,
            "positiveCount": 0,
            "positiveRatio": None,
            "passed": False,
        }
    pos = sum(1 for v in vals if v > 0.0)
    ratio = pos / len(vals)
    return {
        "status": "OK",
        "count": len(vals),
        "positiveCount": pos,
        "positiveRatio": round(ratio, 4),
        "threshold": float(min_positive_ratio),
        "passed": ratio >= float(min_positive_ratio),
    }


def evaluate_cost_stress(
    sharpe_3x_cost: Optional[float],
) -> dict[str, Any]:
    """Pass if net Sharpe remains strictly positive when trading costs triple."""
    if sharpe_3x_cost is None or not math.isfinite(float(sharpe_3x_cost)):
        return {"status": "UNAVAILABLE", "sharpe3x": None, "passed": False}
    val = float(sharpe_3x_cost)
    return {"status": "OK", "sharpe3x": round(val, 4), "passed": val > 0.0}


def evaluate_seven_gates(
    *,
    net_sharpe: Optional[float] = None,
    sharpe_ci_low: Optional[float] = None,
    first_half_sharpe: Optional[float] = None,
    second_half_sharpe: Optional[float] = None,
    sharpe_3x_cost: Optional[float] = None,
    neighbour_sharpes: Optional[Iterable[float]] = None,
    alpha_t_stat: Optional[float] = None,
    dsr_result: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Evaluate the 7 transparent evidence gates without hiding missing data."""

    def _gate(name: str, passed: Optional[bool], detail: Any = None) -> dict[str, Any]:
        return {
            "gate": name,
            "status": "UNAVAILABLE" if passed is None else ("PASS" if passed else "FAIL"),
            "passed": passed,
            "detail": detail,
        }

    profit = None if net_sharpe is None or not math.isfinite(net_sharpe) else net_sharpe > 0.0
    significant = (
        None if sharpe_ci_low is None or not math.isfinite(sharpe_ci_low) else sharpe_ci_low > 0.0
    )
    if (
        first_half_sharpe is None
        or second_half_sharpe is None
        or not math.isfinite(first_half_sharpe)
        or not math.isfinite(second_half_sharpe)
    ):
        stable = None
    else:
        stable = first_half_sharpe > 0.0 and second_half_sharpe > 0.0

    cost_res = evaluate_cost_stress(sharpe_3x_cost)
    cost_proof = None if cost_res["status"] == "UNAVAILABLE" else cost_res["passed"]

    if neighbour_sharpes is None:
        rob_res: dict[str, Any] = {"status": "UNAVAILABLE"}
        robust = None
    else:
        rob_res = evaluate_neighbour_robustness(neighbour_sharpes)
        robust = None if rob_res["status"] == "UNAVAILABLE" else rob_res["passed"]

    alpha = None if alpha_t_stat is None or not math.isfinite(alpha_t_stat) else alpha_t_stat > 1.96

    if not dsr_result or dsr_result.get("status") != "OK":
        deflated = None
    else:
        deflated = bool(dsr_result.get("passed"))

    gates = [
        _gate("profit", profit, net_sharpe),
        _gate("significant", significant, sharpe_ci_low),
        _gate("stable", stable, {"firstHalf": first_half_sharpe, "secondHalf": second_half_sharpe}),
        _gate("cost_proof", cost_proof, cost_res),
        _gate("robust", robust, rob_res),
        _gate("alpha", alpha, alpha_t_stat),
        _gate("deflated", deflated, dsr_result),
    ]

    passed_count = sum(1 for g in gates if g["passed"] is True)
    evaluated_count = sum(1 for g in gates if g["passed"] is not None)
    unavailable_count = sum(1 for g in gates if g["passed"] is None)

    return {
        "schemaVersion": "seven-gates-1",
        "gates": gates,
        "passedCount": passed_count,
        "evaluatedCount": evaluated_count,
        "unavailableCount": unavailable_count,
        "grade": _grade_from_gates(passed_count, evaluated_count),
    }


def _grade_from_gates(passed_count: int, evaluated_count: int) -> str:
    if evaluated_count == 0:
        return "UNAVAILABLE"
    if passed_count == 7:
        return "A"
    if passed_count >= 5:
        return "B"
    if passed_count >= 1:
        return "C"
    return "F"


__all__ = [
    "deflated_sharpe_ratio",
    "evaluate_cost_stress",
    "evaluate_neighbour_robustness",
    "evaluate_seven_gates",
]
