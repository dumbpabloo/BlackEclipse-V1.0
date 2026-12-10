"""Feature extraction, forecasting and anomaly detection via tsfresh/sktime/pyod.

These are research helpers, not replacements for Eclipse's statistical engine or
its leakage-safe ML lab. They are useful when an agent needs a wide feature
matrix, a quick established forecaster, or an unsupervised outlier check on a
series/feature panel. Every operation bounds rows and reports its parameters.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ..errors import QuantLibraryError, computation, invalid, unavailable
from ..validation import choice, integer, matrix, number, series
from ..catalog import installed


def _module(key: str, capability: str) -> Any:
    module, spec, error = installed(key)
    if module is None:
        raise unavailable(key, capability=capability,
                          group=(spec.group if spec else "research"),
                          package=(spec.package if spec else key), reason=error or "")
    return module


def _extract(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    tsfresh = _module("tsfresh", "time-series feature extraction")
    import pandas as pd  # noqa: PLC0415
    from tsfresh import extract_features  # noqa: PLC0415
    from tsfresh.feature_extraction import EfficientFCParameters, MinimalFCParameters  # noqa: PLC0415

    profile = choice(args.get("profile"), "profile", ("minimal", "efficient"),
                     default="minimal")
    fc = MinimalFCParameters() if profile == "minimal" else EfficientFCParameters()
    frame = pd.DataFrame({
        "id": np.zeros(values.size, dtype=int),
        "time": np.arange(values.size),
        "value": values,
    })
    features = extract_features(frame, column_id="id", column_sort="time",
                                default_fc_parameters=fc, disable_progressbar=True)
    row = features.iloc[0].to_dict()
    # tsfresh emits inf/nan for some series; report them as null, never 0.
    cleaned = {str(k): (float(v) if np.isfinite(v) else None) for k, v in row.items()}
    return {
        "operation": "extract",
        "profile": profile,
        "features": cleaned,
        "featureCount": len(cleaned),
        "library": f"tsfresh {getattr(tsfresh, '__version__', 'unknown')}",
        "assumptions": [
            "Features describe the supplied univariate series; no forecast is implied.",
            "The minimal/efficient profile is a fixed, documented feature set.",
            "tsfresh requires enough points per series; short series yield fewer features.",
        ],
    }


def _forecast(args: dict[str, Any], values: np.ndarray) -> dict[str, Any]:
    sktime = _module("sktime", "time-series forecasting")
    import pandas as pd  # noqa: PLC0415
    from sktime.forecasting.naive import NaiveForecaster  # noqa: PLC0415
    from sktime.forecasting.exp_smoothing import ExponentialSmoothing  # noqa: PLC0415
    from sktime.forecasting.theta import ThetaForecaster  # noqa: PLC0415

    method = choice(args.get("method"), "method",
                    ("naive", "seasonal_naive", "ets", "theta"), default="naive")
    horizon = integer(args.get("horizon"), "horizon", minimum=1, maximum=500, default=10)
    season = integer(args.get("season"), "season", minimum=1, maximum=366, default=1)
    if method == "naive":
        forecaster = NaiveForecaster(strategy="last", sp=season)
    elif method == "seasonal_naive":
        forecaster = NaiveForecaster(strategy="last", sp=season)
    elif method == "ets":
        forecaster = ExponentialSmoothing(trend="add", seasonal="add" if season > 1 else None,
                                           sp=season, use_boxcox=False)
    else:
        forecaster = ThetaForecaster(sp=season)
    y = pd.Series(values)
    try:
        forecaster.fit(y, fh=np.arange(1, horizon + 1))
        prediction = forecaster.predict()
    except Exception as exc:  # noqa: BLE001
        raise computation(f"sktime forecast failed: {exc}", method=method) from None
    return {
        "operation": "forecast",
        "method": method,
        "season": season,
        "horizon": horizon,
        "forecast": [float(v) for v in np.asarray(prediction, dtype=float)],
        "historyTail": [float(v) for v in values[-min(50, values.size):]],
        "library": f"sktime {getattr(sktime, '__version__', 'unknown')}",
        "assumptions": [
            f"Forecaster: {method} on the supplied history only; season={season}.",
            "No exogenous variables, costs or regime changes are modelled.",
            "A point forecast is not a confidence interval.",
        ],
    }


def _anomaly(args: dict[str, Any]) -> dict[str, Any]:
    pyod = _module("pyod", "anomaly detection")
    from pyod.models.ecod import ECOD  # noqa: PLC0415
    from pyod.models.hbos import HBOS  # noqa: PLC0415
    from pyod.models.iforest import IForest  # noqa: PLC0415
    from pyod.models.knn import KNN  # noqa: PLC0415
    from pyod.models.lof import LOF  # noqa: PLC0415

    raw = args.get("features")
    if raw is None:
        values = series(args.get("values"), "values", minimum=20)
        lags = integer(args.get("lags"), "lags", minimum=1, maximum=50, default=3)
        if values.size <= lags:
            raise invalid("`values` is too short for the requested lag window")
        X = np.column_stack([values[lags - i - 1: values.size - i - 1]
                             for i in range(lags)])
    else:
        X = matrix(raw, "features")
        if X.shape[0] < 10:
            raise invalid("`features` needs at least 10 rows")
    contamination = number(args.get("contamination"), "contamination",
                           minimum=1e-6, maximum=0.49, default=0.05)
    model_name = choice(args.get("model"), "model",
                        ("iforest", "lof", "knn", "hbos", "ecod"), default="iforest")
    seed = integer(args.get("randomSeed"), "randomSeed", minimum=0, default=42)
    models = {"iforest": lambda: IForest(contamination=contamination, random_state=seed),
              "lof": lambda: LOF(contamination=contamination),
              "knn": lambda: KNN(contamination=contamination),
              "hbos": lambda: HBOS(contamination=contamination),
              "ecod": lambda: ECOD(contamination=contamination)}
    model = models[model_name]()
    try:
        model.fit(X)
        scores = np.asarray(model.decision_scores_, dtype=float)
        labels = np.asarray(model.labels_, dtype=int)
    except Exception as exc:  # noqa: BLE001
        raise computation(f"pyod failed: {exc}", model=model_name) from None
    flagged = [int(i) for i in np.flatnonzero(labels)]
    return {
        "operation": "anomaly",
        "model": model_name,
        "contamination": contamination,
        "rows": int(X.shape[0]),
        "columns": int(X.shape[1]),
        "anomalyIndices": flagged,
        "anomalyCount": len(flagged),
        "scores": [float(v) for v in scores],
        "threshold": float(model.threshold_),
        "library": f"pyod {getattr(pyod, '__version__', 'unknown')}",
        "assumptions": [
            "Unsupervised outlier detection: an anomaly is unusual relative to the "
            "supplied sample, not a market event with a known cause.",
            f"Contamination={contamination} sets the expected outlier fraction.",
            "Lag features, when used, must be built causally; this bridge uses only "
            "past values for each row.",
        ],
    }


def run(args: dict[str, Any]) -> dict[str, Any]:
    operation = choice(args.get("operation"), "operation",
                       ("extract", "forecast", "anomaly"), default="extract")
    try:
        if operation == "extract":
            values = series(args.get("values"), "values", minimum=20)
            return _extract(args, values)
        if operation == "forecast":
            values = series(args.get("values"), "values", minimum=20)
            return _forecast(args, values)
        return _anomaly(args)
    except QuantLibraryError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise computation(f"{operation} failed: {type(exc).__name__}: {exc}",
                          operation=operation) from None


__all__ = ["run"]
