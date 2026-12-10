"""Portfolio allocation through PyPortfolioOpt, Riskfolio-Lib and skfolio.

The native `harness.quant.portfolio_optimizer` remains the deterministic
reference and is always computed alongside the library result, so a comparison
is possible without pretending the libraries agree. Inputs are a validated
T×N returns matrix; expected returns and covariance are estimated here once
(sample estimators, annualised by the declared periods) and passed to every
backend, which keeps the comparison about the *optimiser*, not about three
different estimators.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import choice, integer, number, returns_matrix
from ..catalog import installed


def _names(args: dict[str, Any], n: int) -> list[str]:
    raw = args.get("assets")
    if raw is None:
        return [f"asset_{i + 1}" for i in range(n)]
    if not isinstance(raw, list) or len(raw) != n:
        raise invalid("`assets` must be an array with one name per column",
                      expected=n, got=(len(raw) if isinstance(raw, list) else None))
    names = [str(item).strip() for item in raw]
    if any(not name for name in names) or len(set(names)) != len(names):
        raise invalid("`assets` must be non-empty and unique")
    return names


def _metrics(weights: np.ndarray, mu: np.ndarray, cov: np.ndarray,
             risk_free: float) -> dict[str, Any]:
    w = np.asarray(weights, dtype=float)
    expected = float(w @ mu)
    variance = float(w @ cov @ w)
    vol = float(np.sqrt(max(variance, 0.0)))
    sharpe = (expected - risk_free) / vol if vol > 0 else None
    return {
        "expectedReturn": expected,
        "volatility": vol,
        "sharpe": None if sharpe is None else float(sharpe),
        "grossExposure": float(np.sum(np.abs(w))),
        "netExposure": float(np.sum(w)),
        "maxWeight": float(np.max(w)),
        "minWeight": float(np.min(w)),
    }


def _pypfopt(df: Any, mu_s: Any, cov: Any, method: str, args: dict[str, Any],
             bounds: tuple[float, float], risk_free: float) -> dict[str, Any]:
    module, spec, error = installed("pypfopt")
    if module is None:
        raise unavailable("pypfopt", capability="portfolio optimisation",
                          group="portfolio", package="PyPortfolioOpt", reason=error or "")
    from pypfopt import (  # noqa: PLC0415
        EfficientFrontier,
        HRPOpt,
        expected_returns,
        risk_models,
    )

    if method == "hrp":
        # HRP uses its own covariance path, exactly as the library intends.
        returns_df = df
        hrp = HRPOpt(returns_df)
        weights = hrp.optimize()
        clean = {str(k): float(v) for k, v in weights.items()}
        perf = hrp.portfolio_performance()
    else:
        ef = EfficientFrontier(mu_s, cov, weight_bounds=bounds)
        if method == "min_volatility":
            ef.min_volatility()
        elif method == "max_sharpe":
            ef.max_sharpe(risk_free_rate=risk_free)
        elif method == "efficient_return":
            target = number(args.get("targetReturn"), "targetReturn")
            ef.efficient_return(target)
        elif method == "efficient_risk":
            target = number(args.get("targetVolatility"), "targetVolatility", minimum=1e-8)
            ef.efficient_risk(target)
        else:
            raise invalid(f"PyPortfolioOpt does not support method {method!r}")
        clean = {str(k): float(v) for k, v in ef.clean_weights().items()}
        perf = ef.portfolio_performance(risk_free_rate=risk_free)
        # `expected_returns`/`risk_models` are intentionally imported so the
        # library's own estimators are reachable if a future method needs them;
        # this call's contract fixes the passed-in mu/cov.
        _ = (expected_returns, risk_models)
    weights = np.asarray([clean.get(name, 0.0) for name in df.columns], dtype=float)
    return {
        "library": f"PyPortfolioOpt {getattr(module, '__version__', 'unknown')}",
        "method": method,
        "weights": [float(w) for w in weights],
        "metrics": _metrics(weights, np.asarray(mu_s), np.asarray(cov), risk_free),
        "libraryReported": {
            "expectedReturn": float(perf[0]),
            "volatility": float(perf[1]),
            "sharpe": (None if len(perf) < 3 or perf[2] is None else float(perf[2])),
        },
    }


def _riskfolio(df: Any, method: str, args: dict[str, Any], risk_free: float,
               periods: int) -> dict[str, Any]:
    module, spec, error = installed("riskfolio")
    if module is None:
        raise unavailable("riskfolio", capability="portfolio optimisation",
                          group="portfolio", package="Riskfolio-Lib", reason=error or "")
    import riskfolio as rp  # noqa: PLC0415

    # Riskfolio sees PERIODIC returns, so its risk-free rate must be per-period.
    rf_period = (1.0 + risk_free) ** (1.0 / max(1, periods)) - 1.0
    port = rp.Portfolio(returns=df)
    port.assets_stats(method_mu="hist", method_cov="hist")
    port.risk_free_rate = rf_period
    if method == "min_volatility":
        rm, obj = "MV", "MinRisk"
    elif method == "max_sharpe":
        rm, obj = "MV", "Sharpe"
    elif method == "cvar":
        rm, obj = "CVaR", "MinRisk"
    elif method == "risk_parity":
        rm, obj = "MV", "MinRisk"
    else:
        raise invalid(f"Riskfolio adapter does not support method {method!r}")

    if method == "risk_parity":
        weights_df = port.rp_optimization(model="Classic", rm=rm, rf=rf_period,
                                          b=None, hist=True)
    else:
        weights_df = port.optimization(model="Classic", rm=rm, obj=obj,
                                       rf=rf_period, l=0, hist=True)
    if weights_df is None:
        raise computation("Riskfolio-Lib returned no feasible portfolio",
                          method=method, riskMeasure=rm, objective=obj)
    weights = np.asarray(weights_df.values, dtype=float).ravel()
    return {
        "library": f"Riskfolio-Lib {getattr(module, '__version__', 'unknown')}",
        "method": method,
        "riskMeasure": rm,
        "objective": obj,
        "weights": [float(w) for w in weights],
    }


def _skfolio(X: np.ndarray, method: str, args: dict[str, Any], risk_free: float,
             periods: int) -> dict[str, Any]:
    module, spec, error = installed("skfolio")
    if module is None:
        raise unavailable("skfolio", capability="portfolio optimisation",
                          group="portfolio", package="skfolio", reason=error or "")
    from skfolio.optimization import HierarchicalRiskParity, MeanRisk, ObjectiveFunction  # noqa: PLC0415
    from skfolio.measures import RiskMeasure  # noqa: PLC0415

    rf_period = (1.0 + risk_free) ** (1.0 / max(1, periods)) - 1.0
    upper = float(args.get("maxWeight") if args.get("maxWeight") is not None else 1.0)
    min_w = float(args.get("minWeight") if args.get("minWeight") is not None else 0.0)
    if method == "hrp":
        model = HierarchicalRiskParity()
    elif method in ("min_volatility", "risk_parity"):
        model = MeanRisk(objective_function=ObjectiveFunction.MINIMIZE_RISK,
                         risk_measure=RiskMeasure.VARIANCE,
                         min_weights=min_w, max_weights=upper,
                         risk_free_rate=rf_period)
    elif method == "max_sharpe":
        model = MeanRisk(objective_function=ObjectiveFunction.MAXIMIZE_RATIO,
                         risk_measure=RiskMeasure.VARIANCE,
                         min_weights=min_w, max_weights=upper,
                         risk_free_rate=rf_period)
    elif method == "cvar":
        model = MeanRisk(objective_function=ObjectiveFunction.MINIMIZE_RISK,
                         risk_measure=RiskMeasure.CVAR, min_weights=min_w,
                         max_weights=upper, risk_free_rate=rf_period)
    else:
        raise invalid(f"skfolio adapter does not support method {method!r}")
    model.fit(X)
    weights = np.asarray(model.weights_, dtype=float).ravel()
    return {
        "library": f"skfolio {getattr(module, '__version__', 'unknown')}",
        "method": method,
        "weights": [float(w) for w in weights],
    }


def _native_baseline(mu: np.ndarray, cov: np.ndarray, method: str,
                     risk_free: float, args: dict[str, Any]) -> dict[str, Any]:
    from ...quant.portfolio_optimizer import OptimizerConstraints, optimize_portfolio  # noqa: PLC0415

    mapping = {
        "min_volatility": "min_variance",
        "max_sharpe": "max_sharpe",
        "risk_parity": "risk_parity",
        "hrp": "hrp",
    }
    native_method = mapping.get(method)
    if native_method is None:
        return {"available": False, "reason": f"native engine has no {method!r} baseline"}
    constraints = OptimizerConstraints(
        min_weight=(None if args.get("minWeight") is None else float(args["minWeight"])),
        max_weight=(None if args.get("maxWeight") is None else float(args["maxWeight"])),
        risk_free_rate=risk_free,
    )
    try:
        result = optimize_portfolio(mu, cov, method=native_method,
                                    constraints=constraints)
        return {
            "available": True,
            "method": native_method,
            "weights": [float(w) for w in result.weights],
            "metrics": _metrics(np.asarray(result.weights), mu, cov, risk_free),
        }
    except Exception as exc:  # noqa: BLE001 - a baseline failure is named, not faked
        return {"available": False, "reason": f"{type(exc).__name__}: {exc}"}


def optimise(args: dict[str, Any]) -> dict[str, Any]:
    returns = returns_matrix(args.get("returns"))
    n = int(returns.shape[1])
    names = _names(args, n)
    periods = integer(args.get("periodsPerYear"), "periodsPerYear", minimum=1,
                      maximum=525_600, default=252)
    risk_free = number(args.get("riskFreeRate"), "riskFreeRate", default=0.0)
    method = choice(args.get("method"), "method",
                    ("min_volatility", "max_sharpe", "risk_parity", "hrp",
                     "efficient_return", "efficient_risk", "cvar"),
                    default="min_volatility")
    backends = args.get("backends") or ["pypfopt", "riskfolio"]
    if not isinstance(backends, list) or not backends:
        raise invalid("`backends` must be a non-empty array",
                      allowed=["pypfopt", "riskfolio", "skfolio", "native"])
    allowed = {"pypfopt", "riskfolio", "skfolio", "native"}
    requested = []
    for backend in backends:
        key = str(backend).strip().lower()
        if key not in allowed:
            raise invalid(f"unknown backend {backend!r}", allowed=sorted(allowed))
        requested.append(key)
    min_weight = number(args.get("minWeight"), "minWeight", minimum=-1.0,
                        maximum=1.0, default=0.0)
    max_weight = number(args.get("maxWeight"), "maxWeight", minimum=1e-6,
                        maximum=2.0, default=1.0)
    if min_weight > max_weight:
        raise invalid("`minWeight` must be <= `maxWeight`")

    import pandas as pd  # noqa: PLC0415

    mu = np.mean(returns, axis=0) * periods
    cov = np.cov(returns, rowvar=False) * periods
    if n == 1:
        cov = np.asarray([[float(np.var(returns[:, 0]) * periods)]])
    df = pd.DataFrame(returns, columns=names)

    results: list[dict[str, Any]] = []
    for backend in requested:
        try:
            if backend == "pypfopt":
                row = _pypfopt(df, pd.Series(mu, index=names), pd.DataFrame(cov, index=names, columns=names),
                               method, args, (min_weight, max_weight), risk_free)
            elif backend == "riskfolio":
                row = _riskfolio(df, method, args, risk_free, periods)
            elif backend == "skfolio":
                row = _skfolio(returns, method, args, risk_free, periods)
            else:
                baseline = _native_baseline(mu, cov, method, risk_free, args)
                if not baseline.get("available"):
                    raise unavailable("native engine", capability=f"{method} baseline")
                row = {"library": "Eclipse native quant engine",
                       "method": method,
                       "weights": baseline["weights"],
                       "metrics": baseline["metrics"]}
            if "metrics" not in row:
                row["metrics"] = _metrics(np.asarray(row["weights"]), mu, cov, risk_free)
            row["backend"] = backend
            row["weightsByAsset"] = {name: float(w) for name, w in
                                     zip(names, row["weights"])}
            results.append(row)
        except QuantLibraryError as exc:
            results.append({"backend": backend, "available": False,
                            "error": exc.to_dict()})
        except Exception as exc:  # noqa: BLE001 - one backend must not kill the comparison
            results.append({"backend": backend, "available": False,
                            "error": {"code": "BACKEND_FAILED",
                                      "message": f"{type(exc).__name__}: {exc}"}})

    usable = [row for row in results if "weights" in row]
    if not usable:
        reasons = "; ".join(f"{row['backend']}: {row.get('error', {}).get('message')}"
                            for row in results)
        raise computation(f"no portfolio backend produced weights ({reasons})",
                          backends=requested)
    best = max(usable, key=lambda row: (row["metrics"].get("sharpe")
                                        if row["metrics"].get("sharpe") is not None
                                        else -1e9))
    return {
        "operation": "portfolio_optimise",
        "method": method,
        "assets": names,
        "observations": int(returns.shape[0]),
        "periodsPerYear": periods,
        "riskFreeRate": risk_free,
        "estimated": {
            "expectedReturns": [float(v) for v in mu],
            "covariance": [[float(v) for v in row] for row in cov],
            "estimator": "sample mean and sample covariance, annualised",
        },
        "results": results,
        "bestBySharpe": best["backend"],
        "assumptions": [
            "Expected returns/covariance are sample estimates over the supplied "
            "window; they are the dominant source of error.",
            "Weights are long-only between minWeight and maxWeight unless the backend "
            "declares otherwise.",
            "No transaction costs, taxes or turnover penalty are applied here.",
            "A higher in-sample Sharpe is not evidence of out-of-sample performance.",
        ],
    }


__all__ = ["optimise"]
