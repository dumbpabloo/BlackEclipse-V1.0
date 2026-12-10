"""Time-series statistics and econometrics through statsmodels/arch/hmmlearn/
ruptures/PyWavelets.

One tool, several explicitly named operations. The agent chooses the operation
the question needs; this module never runs a fixed pipeline. Each result reports
the library and version, the model order/penalty/level that was actually used,
and the assumptions that make the number interpretable.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import choice, integer, json_series, number, series
from ..catalog import installed


def _module(key: str, capability: str) -> Any:
    module, spec, error = installed(key)
    if module is None:
        raise unavailable(
            key, capability=capability, group=(spec.group if spec else "core"),
            package=(spec.package if spec else key), reason=error or "",
        )
    return module


def _version(module: Any) -> str:
    return str(getattr(module, "__version__", "unknown"))


def _stationarity(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    sm = _module("statsmodels", "stationarity tests (ADF/KPSS)")
    import warnings  # noqa: PLC0415
    from statsmodels.tsa.stattools import adfuller, kpss  # noqa: PLC0415

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", FutureWarning)
        warnings.simplefilter("ignore", UserWarning)
        adf_stat, adf_p, adf_used, adf_nobs, adf_crit, _icbest = adfuller(
            values, autolag="AIC")
        try:
            kpss_stat, kpss_p, kpss_lags, kpss_crit = kpss(
                values, regression="c", nlags="auto")
            kpss_error = None
        except Exception as exc:  # noqa: BLE001 - a degenerate series can break KPSS
            kpss_stat = kpss_p = kpss_lags = None
            kpss_crit = {}
            kpss_error = str(exc)
    return {
        "library": f"statsmodels {_version(sm)}",
        "operation": "stationarity",
        "result": {
            "adf": {
                "statistic": float(adf_stat),
                "pValue": float(adf_p),
                "usedLag": int(adf_used),
                "observations": int(adf_nobs),
                "criticalValues": {k: float(v) for k, v in adf_crit.items()},
                "stationaryAt5pct": bool(adf_p < 0.05),
            },
            "kpss": {
                "statistic": None if kpss_stat is None else float(kpss_stat),
                "pValue": None if kpss_p is None else float(kpss_p),
                "lags": None if kpss_lags is None else int(kpss_lags),
                "criticalValues": {k: float(v) for k, v in (kpss_crit or {}).items()},
                "error": kpss_error,
            },
        },
        "assumptions": [
            "ADF's null is a unit root (non-stationary); KPSS's null is stationarity.",
            "The two tests answer opposite nulls — report both, not whichever agrees.",
            "Automatic lag selection can differ between releases; the used lag is reported.",
        ],
    }


def _arima(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    sm = _module("statsmodels", "ARIMA/SARIMAX forecasting")
    from statsmodels.tsa.arima.model import ARIMA  # noqa: PLC0415

    p = integer(args.get("p"), "p", minimum=0, maximum=10, default=1)
    d = integer(args.get("d"), "d", minimum=0, maximum=3, default=0)
    q = integer(args.get("q"), "q", minimum=0, maximum=10, default=0)
    horizon = integer(args.get("horizon"), "horizon", minimum=1, maximum=500, default=10)
    trend = str(args.get("trend") or "c")
    model = ARIMA(values, order=(p, d, q), trend=trend)
    fitted = model.fit()
    forecast = fitted.get_forecast(steps=horizon)
    mean = np.asarray(forecast.predicted_mean, dtype=float)
    conf = np.asarray(forecast.conf_int(alpha=0.05), dtype=float)
    return {
        "library": f"statsmodels {_version(sm)}",
        "operation": "arima",
        "result": {
            "order": [p, d, q],
            "trend": trend,
            "aic": float(fitted.aic),
            "bic": float(fitted.bic),
            "logLikelihood": float(fitted.llf),
            "forecast": json_series(mean),
            "lower95": json_series(conf[:, 0]),
            "upper95": json_series(conf[:, 1]),
            "fitted": json_series(np.asarray(fitted.fittedvalues, dtype=float)),
            "residualStd": float(np.nanstd(np.asarray(fitted.resid, dtype=float))),
        },
        "assumptions": [
            f"ARIMA({p},{d},{q}) with trend={trend!r} on the supplied series.",
            "The confidence interval is model-based; it assumes the model form is correct.",
            "A good AIC is an in-sample fit, not out-of-sample evidence.",
        ],
    }


def _garch(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    arch = _module("arch", "GARCH volatility modelling")
    from arch import arch_model  # noqa: PLC0415

    p = integer(args.get("p"), "p", minimum=1, maximum=5, default=1)
    q = integer(args.get("q"), "q", minimum=1, maximum=5, default=1)
    horizon = integer(args.get("horizon"), "horizon", minimum=1, maximum=200, default=10)
    mean = choice(args.get("mean"), "mean", ("constant", "zero", "arma"), default="constant")
    # arch is happiest with percentage-scaled returns; scaling is reported, and
    # forecasts are converted back so the caller always sees return units.
    scale = float(args.get("scale") or 100.0)
    model = arch_model(values * scale, mean=mean, vol="Garch", p=p, q=q)
    fitted = model.fit(disp="off")
    forecast = fitted.forecast(horizon=horizon, reindex=False)
    variance = np.asarray(forecast.variance.iloc[-1], dtype=float) / (scale ** 2)
    params = {str(k): float(v) for k, v in fitted.params.items()}
    persistence = None
    if "alpha[1]" in params and "beta[1]" in params:
        persistence = params["alpha[1]"] + params["beta[1]"]
    return {
        "library": f"arch {_version(arch)}",
        "operation": "garch",
        "result": {
            "order": [p, q],
            "mean": mean,
            "scale": scale,
            "parameters": params,
            "persistence": persistence,
            "logLikelihood": float(fitted.loglikelihood),
            "aic": float(fitted.aic),
            "bic": float(fitted.bic),
            "conditionalVolatility": json_series(np.asarray(fitted.conditional_volatility, dtype=float) / scale),
            "forecastVariance": json_series(variance),
            "forecastVolatility": json_series(np.sqrt(variance)),
        },
        "assumptions": [
            "GARCH(1,1) describes conditional variance, not direction.",
            "Returns were scaled internally for numerical stability and converted back.",
            f"Persistence alpha+beta={persistence:.4f} implies volatility clustering; "
            "values near 1 mean shocks decay slowly."
            if persistence is not None else "Persistence could not be read from the fit.",
        ],
    }


def _regimes(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    hmm = _module("hmmlearn", "hidden Markov regime detection")
    from hmmlearn.hmm import GaussianHMM  # noqa: PLC0415

    n_states = integer(args.get("states"), "states", minimum=2, maximum=8, default=2)
    seed = integer(args.get("randomSeed"), "randomSeed", minimum=0, default=42)
    covariance = choice(args.get("covariance"), "covariance",
                        ("full", "diag", "spherical", "tied"), default="full")
    iterations = integer(args.get("iterations"), "iterations", minimum=10,
                         maximum=5000, default=200)
    X = values.reshape(-1, 1)
    model = GaussianHMM(n_components=n_states, covariance_type=covariance,
                        n_iter=iterations, random_state=seed)
    model.fit(X)
    states = model.predict(X)
    means = np.asarray(model.means_).ravel()
    # Canonicalise labels by increasing mean so repeated fits compare cleanly.
    order = np.argsort(means)
    remap = {int(old): int(new) for new, old in enumerate(order)}
    states = np.asarray([remap[int(s)] for s in states], dtype=int)
    means = means[order]
    covars = np.asarray(model.covars_)
    if covars.ndim > 1:
        covars = covars.reshape(n_states, -1)[order].ravel()
    trans = np.asarray(model.transmat_)[np.ix_(order, order)]
    counts = np.bincount(states, minlength=n_states)
    return {
        "library": f"hmmlearn {_version(hmm)}",
        "operation": "regimes",
        "result": {
            "states": int(n_states),
            "covariance": covariance,
            "randomSeed": seed,
            "stateSequence": [int(s) for s in states],
            "stateMeans": json_series(means),
            "stateVariances": json_series(np.asarray(covars, dtype=float)),
            "transitionMatrix": [[float(v) for v in row] for row in trans],
            "stateOccupancy": [float(c) / max(1, counts.sum()) for c in counts],
            "currentState": int(states[-1]),
            "logLikelihood": float(model.score(X)),
        },
        "assumptions": [
            "States are relabelled by ascending mean return for comparability; the "
            "underlying model has no inherent state names.",
            "A Gaussian HMM assumes each regime is Gaussian and the chain is Markov.",
            "The number of states is a modelling choice; compare 2/3/4 and report it.",
        ],
    }


def _change_points(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    ruptures = _module("ruptures", "change-point detection")
    import ruptures as rpt  # noqa: PLC0415

    model_name = choice(args.get("model"), "model", ("l2", "rbf", "linear"), default="rbf")
    penalty = (number(args.get("penalty"), "penalty", minimum=0.0)
               if args.get("penalty") is not None else None)
    min_size = integer(args.get("minSize"), "minSize", minimum=2, maximum=max(2, values.size // 2),
                       default=max(2, min(10, values.size // 10)))
    jump = integer(args.get("jump"), "jump", minimum=1, maximum=100, default=5)
    if penalty is None:
        # A deterministic, documented default: BIC-style log(n) * variance.
        penalty = float(np.log(max(2, values.size)) * np.var(values))
    algo = rpt.Pelt(model=model_name, min_size=min_size, jump=jump).fit(values.reshape(-1, 1))
    breakpoints = algo.predict(pen=penalty)
    # ruptures returns the end index of the last segment; the terminal `n` is not
    # a change point.
    points = [int(p) for p in breakpoints if int(p) < values.size]
    return {
        "library": f"ruptures {_version(ruptures)}",
        "operation": "change_points",
        "result": {
            "model": model_name,
            "penalty": float(penalty),
            "minSize": int(min_size),
            "jump": int(jump),
            "changePointIndices": points,
            "segments": len(points) + 1,
        },
        "assumptions": [
            "Pelt finds the segmentation minimising the declared cost + penalty.",
            "The penalty is a modelling choice; a different penalty changes the count.",
            "Detected breaks are statistical, not causal events.",
        ],
    }


def _wavelet(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    pywt = _module("pywt", "wavelet decomposition")
    wavelet = str(args.get("wavelet") or "db4")
    max_level = int(np.floor(np.log2(values.size))) if values.size > 1 else 0
    level = integer(args.get("level"), "level", minimum=1, maximum=max(1, max_level),
                    default=max(1, min(5, max_level)))
    mode = str(args.get("mode") or "symmetric")
    coeffs = pywt.wavedec(values, wavelet, mode=mode, level=level)
    energies = [float(np.sum(np.asarray(c) ** 2)) for c in coeffs]
    total = sum(energies) or 1.0
    detail_share = [e / total for e in energies[1:]]
    sigma = float(np.median(np.abs(coeffs[-1])) / 0.6745) if coeffs[-1].size else 0.0
    threshold = sigma * np.sqrt(2.0 * np.log(max(2, values.size)))
    thresholded = [coeffs[0]] + [
        np.sign(c) * np.maximum(np.abs(c) - threshold, 0.0) for c in coeffs[1:]
    ]
    denoised = pywt.waverec(thresholded, wavelet, mode=mode)[:values.size]
    return {
        "library": f"PyWavelets {_version(pywt)}",
        "operation": "wavelet",
        "result": {
            "wavelet": wavelet,
            "level": int(level),
            "mode": mode,
            "energyByScale": energies,
            "detailEnergyShare": detail_share,
            "threshold": float(threshold),
            "denoised": json_series(denoised),
        },
        "assumptions": [
            "Scale energy is descriptive; it is not a frequency-domain PSD estimate.",
            "Soft-threshold denoising uses the universal threshold on the finest detail.",
            f"Boundary handling used mode={mode!r}; edge observations are less reliable.",
        ],
    }


def _cointegration(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    sm = _module("statsmodels", "cointegration testing")
    from statsmodels.tsa.stattools import coint  # noqa: PLC0415

    other = series(args.get("secondary"), "secondary", minimum=values.size)
    if other.size != values.size:
        raise invalid("`secondary` must have the same length as `values`",
                      expected=int(values.size), got=int(other.size))
    stat, pvalue, crit = coint(values, other)
    return {
        "library": f"statsmodels {_version(sm)}",
        "operation": "cointegration",
        "result": {
            "statistic": float(stat),
            "pValue": float(pvalue),
            "criticalValues": {str(k): float(v) for k, v in zip(("1%", "5%", "10%"), crit)},
            "cointegratedAt5pct": bool(pvalue < 0.05),
        },
        "assumptions": [
            "Engle-Granger tests the null of no cointegration on the supplied order.",
            "The pair order matters in finite samples; re-run the reverse direction.",
            "Cointegration is not a tradable edge until costs and stability are tested.",
        ],
    }


_OPERATIONS = {
    "stationarity": _stationarity,
    "arima": _arima,
    "garch": _garch,
    "regimes": _regimes,
    "change_points": _change_points,
    "wavelet": _wavelet,
    "cointegration": _cointegration,
}


def analyse(args: dict[str, Any]) -> dict[str, Any]:
    operation = choice(args.get("operation"), "operation", _OPERATIONS)
    values = series(args.get("values"), "values", minimum=20)
    try:
        return _OPERATIONS[operation](args, values)
    except QuantLibraryError:
        raise
    except Exception as exc:  # noqa: BLE001 - a failed fit is a typed refusal
        raise computation(f"{operation} failed: {type(exc).__name__}: {exc}",
                          operation=operation, points=int(values.size)) from None


__all__ = ["analyse"]
