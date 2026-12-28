"""Static catalogue of the optional quantitative libraries Eclipse can use.

One row per library: what it is for, its distribution name (the `pip install`
name), the import module, license, optional dependency group, and the honest
limitation an agent should be told about. Detection is pure import +
`importlib.metadata` — no network, no subprocess, no installation.

The catalogue is deliberately data, not behaviour: adding a library is one row
here plus the adapter that calls it. `ql_capabilities` renders this same data,
so the agent's world view cannot drift from what the runtime checks.
"""

from __future__ import annotations

import importlib
import importlib.metadata
from dataclasses import dataclass, field
from typing import Any, Optional

#: Optional dependency groups, one `python/requirements-quant*.txt` per group.
#: `core` is installed best-effort by setup-python.js; everything else is opt-in.
GROUPS: dict[str, str] = {
    "core": "Always-useful numerical/statistics base (installed by default).",
    "portfolio": "Allocation and portfolio optimisation.",
    "derivatives": "Derivative pricing and interest-rate term structures.",
    "backtesting": "Independent backtesting engines for cross-checks.",
    "performance": "Performance/risk metrics and tear-sheet statistics.",
    "research": "Factor, time-series feature, anomaly and dataframe tooling.",
    "machine-learning": "Ad-hoc ML, tuning and explainability.",
    "symbolic": "Symbolic/constrained mathematics.",
    "bayesian": "Bayesian inference and posterior diagnostics (optional pack).",
}


@dataclass(frozen=True)
class LibrarySpec:
    key: str
    package: str              # pip distribution name
    module: str               # import name
    group: str
    license: str
    homepage: str
    capabilities: tuple[str, ...] = ()
    limitation: str = ""
    #: Whether `ql_*` tools can fall back to the native engine when absent.
    native_fallback: bool = False
    default_install: bool = False
    notes: str = ""

    def to_dict(self, *, installed: bool, version: Optional[str], error: Optional[str]) -> dict[str, Any]:
        return {
            "name": self.key,
            "package": self.package,
            "module": self.module,
            "group": self.group,
            "license": self.license,
            "homepage": self.homepage,
            "capabilities": list(self.capabilities),
            "limitation": self.limitation,
            "nativeFallback": self.native_fallback,
            "defaultInstall": self.default_install,
            "installed": installed,
            "version": version,
            "error": error,
            "install": f'pip install "{self.package}"',
        }


def _lib(
    key: str, package: str, module: str, group: str, license: str, homepage: str,
    capabilities: tuple[str, ...], limitation: str = "", *,
    native_fallback: bool = False, default_install: bool = False, notes: str = "",
) -> LibrarySpec:
    return LibrarySpec(
        key=key, package=package, module=module, group=group, license=license,
        homepage=homepage, capabilities=capabilities, limitation=limitation,
        native_fallback=native_fallback, default_install=default_install, notes=notes,
    )


# The order is meaningful: `ql_capabilities` renders it and the auto-selection
# preference lists follow it (a maintained library before a legacy one).
CATALOG: tuple[LibrarySpec, ...] = (
    # ── scientific core ─────────────────────────────────────────────────────
    _lib("numpy", "numpy", "numpy", "core", "BSD-3-Clause",
         "https://github.com/numpy/numpy",
         ("numerical arrays", "linear algebra", "statistics"),
         "Vectorised in-memory computation; not a distributed engine.",
         default_install=True),
    _lib("scipy", "scipy", "scipy", "core", "BSD-3-Clause",
         "https://github.com/scipy/scipy",
         ("optimisation", "statistical distributions", "interpolation",
          "signal processing", "curve fitting"),
         "Local deterministic solvers; a heuristic/global optimum is not guaranteed.",
         default_install=True),
    _lib("pandas", "pandas", "pandas", "core", "BSD-3-Clause",
         "https://github.com/pandas-dev/pandas",
         ("time-series dataframes", "resampling", "alignment"),
         "In-memory only; very large panels need Polars/DuckDB.",
         default_install=True),
    _lib("statsmodels", "statsmodels", "statsmodels", "core", "BSD-3-Clause",
         "https://github.com/statsmodels/statsmodels",
         ("ARIMA/SARIMAX", "ADF/KPSS", "cointegration", "regression",
          "hypothesis tests", "state space"),
         "Classical model assumptions are not validated for you; read diagnostics.",
         default_install=True),
    _lib("linearmodels", "linearmodels", "linearmodels", "core", "BSD-3-Clause",
         "https://github.com/bashtage/linearmodels",
         ("panel fixed/random effects", "IV/2SLS/GMM", "Fama-MacBeth regressions"),
         "Panel/IV estimators assume the declared exogeneity and cluster structure.",
         default_install=True),
    _lib("pymc", "pymc", "pymc", "bayesian", "Apache-2.0",
         "https://github.com/pymc-devs/pymc",
         ("Bayesian inference", "MCMC sampling", "hierarchical models"),
         "Optional Bayesian pack; a posterior is a model-based estimate, not a forecast.",
         notes="python/requirements-quant-bayesian.txt"),
    _lib("arviz", "arviz", "arviz", "bayesian", "Apache-2.0",
         "https://github.com/arviz-devs/arviz",
         ("posterior diagnostics", "trace plots", "credible intervals"),
         "Diagnostics describe the sampler and model, not whether the model is right.",
         notes="python/requirements-quant-bayesian.txt"),
    _lib("arch", "arch", "arch", "core", "NCSA",
         "https://github.com/bashtage/arch",
         ("GARCH volatility", "volatility clustering", "bootstrap"),
         "Univariate GARCH is not a regime model; it assumes a conditional-variance form.",
         default_install=True),
    _lib("sympy", "sympy", "sympy", "core", "BSD-3-Clause",
         "https://github.com/sympy/sympy",
         ("symbolic algebra", "polynomial roots", "derivatives", "integration"),
         "Symbolic expressions can explode in size; this bridge exposes structured "
         "polynomial operations, not arbitrary expression evaluation.",
         default_install=True),
    _lib("cvxpy", "cvxpy", "cvxpy", "core", "Apache-2.0",
         "https://github.com/cvxpy/cvxpy",
         ("convex optimisation", "constrained allocation", "risk budgets"),
         "A problem must be convex as declared; an infeasible problem is reported, "
         "never repaired silently.",
         default_install=True),
    _lib("numba", "numba", "numba", "core", "BSD-2-Clause",
         "https://github.com/numba/numba",
         ("JIT acceleration",),
         "Compilation cost makes it unsuitable for many tiny calls; optional.",
         native_fallback=True),
    _lib("jax", "jax", "jax", "core", "Apache-2.0",
         "https://github.com/jax-ml/jax",
         ("accelerated numerical computation", "automatic differentiation"),
         "CPU-only here. No GPU is installed or required.",
         native_fallback=True),
    _lib("bottleneck", "bottleneck", "bottleneck", "core", "BSD-2-Clause",
         "https://github.com/pydata/bottleneck",
         ("fast NaN-aware reductions",),
         "Micro-optimisation only; correctness does not depend on it.",
         native_fallback=True),

    # ── derivatives ────────────────────────────────────────────────────────
    _lib("quantlib", "QuantLib", "QuantLib", "derivatives", "BSD-3-Clause (QuantLib license)",
         "https://github.com/lballabio/QuantLib",
         ("European/American option pricing", "Greeks", "implied volatility",
          "yield curves", "day-count conventions", "Monte Carlo"),
         "Requires explicit market conventions (day count, calendar, curve). "
         "A price without those assumptions is not meaningful.",
         default_install=True),

    # ── portfolio ──────────────────────────────────────────────────────────
    _lib("pypfopt", "PyPortfolioOpt", "pypfopt", "portfolio", "MIT",
         "https://github.com/robertmartin8/PyPortfolioOpt",
         ("mean-variance", "max Sharpe", "min volatility", "HRP", "CLA",
          "covariance shrinkage"),
         "Optimisers inherit the estimation error of the supplied expected returns.",
         default_install=True),
    _lib("riskfolio", "Riskfolio-Lib", "riskfolio", "portfolio", "BSD-3-Clause",
         "https://github.com/dcajasn/Riskfolio-Lib",
         ("CVaR/CDaR optimisation", "risk parity", "HRP", "risk budgeting",
          "drawdown risk measures"),
         "Risk measures are sample estimates; a short sample understates tail risk."),
    _lib("skfolio", "skfolio", "skfolio", "portfolio", "BSD-3-Clause",
         "https://github.com/skfolio/skfolio",
         ("portfolio pipelines", "cross-validation", "risk estimation",
          "model selection"),
         "Sklearn-style cross-validation must respect time order; this bridge uses "
         "the caller's folds and reports the split it used."),
    _lib("cvxopt", "CVXOPT", "cvxopt", "portfolio", "GPL-3.0",
         "https://github.com/cvxopt/cvxopt",
         ("convex solvers",),
         "GPL-3.0: optional and never bundled by default.",
         native_fallback=True),

    # ── backtesting ────────────────────────────────────────────────────────
    _lib("vectorbt", "vectorbt", "vectorbt", "backtesting", "Apache-2.0",
         "https://github.com/polakowo/vectorbt",
         ("vectorised backtesting", "parameter sweeps", "indicator research",
          "portfolio simulation"),
         "Vectorised results are research estimates; execution realism is limited "
         "to the fees/slippage you declare."),
    _lib("backtrader", "backtrader", "backtrader", "backtesting", "GPL-3.0",
         "https://github.com/mementum/backtrader",
         ("event-driven backtesting", "order lifecycle", "multi-asset",
          "commission/slippage models"),
         "GPL-3.0: optional and never bundled by default."),
    _lib("zipline", "zipline-reloaded", "zipline", "backtesting", "Apache-2.0",
         "https://github.com/stefan-jansen/zipline-reloaded",
         ("event-driven algorithmic trading", "historical simulations",
          "portfolio-level backtests"),
         "Heavy install and a data-bundle requirement; opt-in only."),
    _lib("bt", "bt", "bt", "backtesting", "MIT",
         "https://github.com/pmorissette/bt",
         ("asset allocation", "rebalancing", "portfolio comparisons"),
         "Allocation-oriented; not a tick-level execution simulator."),
    _lib("backtesting", "backtesting", "backtesting", "backtesting", "AGPL-3.0",
         "https://github.com/kernc/backtesting.py",
         ("rapid strategy prototyping", "parameter optimisation", "trade analysis"),
         "AGPL-3.0: optional, not bundled; review before redistribution."),

    # ── indicators ─────────────────────────────────────────────────────────
    _lib("talib", "TA-Lib", "talib", "core", "BSD-3-Clause",
         "https://github.com/TA-Lib/ta-lib-python",
         ("150+ technical indicators", "candlestick patterns"),
         "Requires the TA-Lib C library/wheel; optional.",
         native_fallback=True),
    _lib("pandas_ta", "pandas-ta-classic", "pandas_ta_classic", "core", "MIT",
         "https://github.com/xgboosted/pandas-ta-classic",
         ("pandas-native indicators", "signal helpers"),
         "Community-maintained classic fork; formulas are validated against the "
         "native engine in tests.",
         native_fallback=True),
    _lib("tulipy", "tulipy", "tulipy", "core", "LGPL-3.0",
         "https://github.com/cirla/tulipy",
         ("compact indicator bindings",),
         "LGPL-3.0 and often needs a C toolchain; optional. The runtime prefers "
         "TA-Lib or pandas-ta and only then the native engine.",
         native_fallback=True),

    # ── performance / risk ─────────────────────────────────────────────────
    _lib("quantstats", "quantstats", "quantstats", "performance", "Apache-2.0",
         "https://github.com/ranaroussi/quantstats",
         ("Sharpe", "Sortino", "Calmar", "drawdown", "CAGR", "tail ratio",
          "rolling performance", "tear sheets"),
         "Metrics are sample statistics of the supplied series; no benchmark "
         "comparison is implied unless one is supplied.",
         default_install=True),
    _lib("empyrical", "empyrical", "empyrical", "performance", "Apache-2.0",
         "https://github.com/quantopian/empyrical",
         ("Sharpe", "Sortino", "Calmar", "max drawdown", "VaR/CVaR", "CAGR"),
         "Archived upstream; kept as an independent cross-check, not the only metric source.",
         default_install=True),

    # ── research / dataframes ──────────────────────────────────────────────
    _lib("polars", "polars", "polars", "research", "MIT",
         "https://github.com/pola-rs/polars",
         ("high-performance dataframes", "lazy queries", "columnar processing"),
         "A bridge convenience; existing pandas-shaped contracts are preserved."),
    _lib("pyarrow", "pyarrow", "pyarrow", "research", "Apache-2.0",
         "https://github.com/apache/arrow",
         ("columnar interchange", "Parquet", "zero-copy tables"),
         "Interoperability only; not a compute engine."),
    _lib("duckdb", "duckdb", "duckdb", "research", "MIT",
         "https://github.com/duckdb/duckdb",
         ("analytical SQL", "Parquet/CSV scans", "research datasets"),
         "In-process; not installed by this bridge (the SQL layer already declares it)."),
    _lib("dask", "dask", "dask", "research", "BSD-3-Clause",
         "https://github.com/dask/dask",
         ("parallel collections", "out-of-core computation"),
         "Only worth it beyond memory; not part of the default install."),
    _lib("ray", "ray", "ray", "research", "Apache-2.0",
         "https://github.com/ray-project/ray",
         ("distributed experiments", "parallel tasks"),
         "Heavy; the Execution Fabric already provides local parallelism."),
    _lib("alphalens", "alphalens-reloaded", "alphalens", "research", "Apache-2.0",
         "https://github.com/stefan-jansen/alphalens-reloaded",
         ("factor IC", "quantile returns", "turnover", "tear sheets"),
         "Requires a proper point-in-time price panel; the bridge reports the "
         "periods and assets it actually used."),
    _lib("tsfresh", "tsfresh", "tsfresh", "research", "BSD-3-Clause",
         "https://github.com/blue-yonder/tsfresh",
         ("automatic time-series feature extraction", "feature selection"),
         "Slow on long series; the bridge bounds rows and reports truncation."),
    _lib("sktime", "sktime", "sktime", "research", "BSD-3-Clause",
         "https://github.com/sktime/sktime",
         ("time-series forecasting", "classification", "pipelines"),
         "Fits the declared estimator on the supplied history only; no automatic "
         "stationarity handling."),
    _lib("pyod", "pyod", "pyod", "research", "BSD-2-Clause",
         "https://github.com/yzhao062/pyod",
         ("anomaly detection", "outlier scores"),
         "Contamination is a modelling choice; the bridge reports it explicitly."),
    _lib("mlfinpy", "mlfinpy", "mlfinpy", "research", "Apache-2.0 (verify upstream)",
         "https://github.com/BlackArbsCEO/mlfinpy",
         ("purged cross-validation", "meta-labelling", "fractional differencing"),
         "Small/young project; its purged CV is not used to override Eclipse's own "
         "leakage-safe splits."),
    _lib("pandera", "pandera", "pandera", "research", "MIT",
         "https://github.com/unionai-oss/pandera",
         ("dataframe schema validation",),
         "Schema checks only; semantic market-data validation stays in the native "
         "data-quality engine."),
    _lib("great_expectations", "great_expectations", "great_expectations", "research",
         "Apache-2.0", "https://github.com/great-expectations/great_expectations",
         ("data quality expectations",),
         "Heavy; Eclipse's own data-quality engine is the default. Optional cross-check."),

    # ── machine learning ───────────────────────────────────────────────────
    _lib("sklearn", "scikit-learn", "sklearn", "machine-learning", "BSD-3-Clause",
         "https://github.com/scikit-learn/scikit-learn",
         ("classification", "regression", "preprocessing", "model selection",
          "calibration"),
         "Random splits leak in finance; the bridge uses chronological splits.",
         default_install=True),
    _lib("xgboost", "xgboost", "xgboost", "machine-learning", "Apache-2.0",
         "https://github.com/dmlc/xgboost",
         ("gradient boosting", "feature importance"),
         "Hyperparameters must be tuned on a validation fold, not the test fold.",
         default_install=True),
    _lib("lightgbm", "lightgbm", "lightgbm", "machine-learning", "MIT",
         "https://github.com/microsoft/LightGBM",
         ("gradient boosting", "fast training", "feature importance"),
         "Small samples overfit easily; report the split and early-stopping data.",
         default_install=True),
    _lib("catboost", "catboost", "catboost", "machine-learning", "Apache-2.0",
         "https://github.com/catboost/catboost",
         ("gradient boosting", "categorical features", "ordered boosting"),
         "Large wheel; optional and never installed by default."),
    _lib("torch", "torch", "torch", "machine-learning", "BSD-3-Clause",
         "https://github.com/pytorch/pytorch",
         ("neural networks", "automatic differentiation"),
         "CPU-only here. Deep models need far more data than a typical price series.",
         native_fallback=True),
    _lib("tensorflow", "tensorflow", "tensorflow", "machine-learning", "Apache-2.0",
         "https://github.com/tensorflow/tensorflow",
         ("neural networks", "Keras"),
         "Very heavy; not installed. PyTorch (already supported by the ML lab) is "
         "the lighter choice.",
         native_fallback=True),
    _lib("optuna", "optuna", "optuna", "machine-learning", "MIT",
         "https://github.com/optuna/optuna",
         ("hyperparameter optimisation", "pruning", "study persistence"),
         "A best trial is not a validated model; the bridge always reports the "
         "search budget and the holdout score.",
         default_install=True),
    _lib("shap", "shap", "shap", "machine-learning", "MIT",
         "https://github.com/shap/shap",
         ("model explainability", "feature attribution"),
         "Attribution explains the fitted model, not causality; sampling bounds apply.",
         default_install=True),
    _lib("hmmlearn", "hmmlearn", "hmmlearn", "research", "BSD-3-Clause",
         "https://github.com/hmmlearn/hmmlearn",
         ("hidden Markov regime models",),
         "The number of regimes is a modelling choice; label switching is reported.",
         default_install=True),
    _lib("ruptures", "ruptures", "ruptures", "research", "BSD-2-Clause",
         "https://github.com/deepcharles/ruptures",
         ("change-point detection",),
         "Penalty choice changes the count; the bridge reports the penalty used.",
         default_install=True),
    _lib("pywt", "PyWavelets", "pywt", "research", "MIT",
         "https://github.com/PyWavelets/pywt",
         ("wavelet decomposition", "denoising", "multi-scale variance"),
         "Boundary effects matter; the bridge reports the mode and level used.",
         default_install=True),
)


_BY_KEY = {spec.key: spec for spec in CATALOG}
_BY_MODULE = {spec.module: spec for spec in CATALOG}


def spec_for(key_or_module: str) -> Optional[LibrarySpec]:
    return _BY_KEY.get(key_or_module) or _BY_MODULE.get(key_or_module)


def probe(key_or_module: str) -> dict[str, Any]:
    """Detect one library. Never raises: absence is a normal result.

    Detection uses `find_spec` + distribution metadata, NOT an actual import.
    Importing every catalogued wheel just to print versions would load shap,
    vectorbt, sktime and catboost on every capability call; `find_spec` answers
    "is it installed?" cheaply, and the adapter's real import is where an
    import-time breakage is reported honestly.
    """
    import importlib.util  # noqa: PLC0415

    spec = spec_for(key_or_module)
    if spec is None:
        return {
            "name": key_or_module, "installed": False, "version": None,
            "error": f"unknown library {key_or_module!r}; see ql_capabilities",
        }
    try:
        found = importlib.util.find_spec(spec.module)
        if found is None:
            raise ModuleNotFoundError(f"No module named {spec.module!r}")
        version = None
        try:
            version = importlib.metadata.version(spec.package)
        except Exception:  # noqa: BLE001 - editable/synthetic installs lack metadata
            version = None
        return spec.to_dict(installed=True, version=version, error=None)
    except Exception as exc:  # noqa: BLE001 - absence is a supported outcome
        return spec.to_dict(installed=False, version=None,
                            error=f"{type(exc).__name__}: {exc}")


def inventory(*, group: Optional[str] = None, installed_only: bool = False) -> dict[str, Any]:
    """Probe the catalogue (or one group). Deterministic, cached per process."""
    rows = [probe(spec.key) for spec in CATALOG
            if group is None or spec.group == group]
    if installed_only:
        rows = [row for row in rows if row["installed"]]
    by_group: dict[str, list[str]] = {}
    for row in rows:
        by_group.setdefault(row["group"], []).append(row["name"])
    return {
        "libraries": rows,
        "groups": by_group,
        "summary": {
            "total": len(rows),
            "installed": sum(1 for row in rows if row["installed"]),
            "missing": sum(1 for row in rows if not row["installed"]),
        },
        "generatedAt": None,  # deterministic: no clock in a computed payload
    }


def installed(key_or_module: str) -> tuple[Any, Optional[LibrarySpec], Optional[str]]:
    """Import a library for an adapter. Returns (module, spec, error)."""
    spec = spec_for(key_or_module)
    if spec is None:
        return None, None, f"unknown library {key_or_module!r}"
    try:
        return importlib.import_module(spec.module), spec, None
    except Exception as exc:  # noqa: BLE001
        return None, spec, f"{type(exc).__name__}: {exc}"


__all__ = [
    "CATALOG", "GROUPS", "LibrarySpec", "installed", "inventory", "probe",
    "spec_for",
]
