---
title: Quant Library Bridge — established research libraries behind Eclipse tools
status: Current
last-verified: 2026-12-27
---

# Quant Library Bridge

**Who this is for:** anyone asking "can an Eclipse agent actually use QuantLib /
PyPortfolioOpt / statsmodels / vectorbt / XGBoost?", or adding another library.

## What this layer is

The native Python harness already owns a deterministic quant engine
(`python/harness/quant/`), a statistical engine (`python/harness/stats/`), a
Factor Lab (`python/harness/factors/`) and an ML Research Lab
(`python/harness/ml/`). Those remain the authoritative paths for persisted
experiments, strategy IR, accounting and model cards.

The **quant-library bridge** (`python/harness/quantlibs/`) is a thin adapter layer
that exposes optional, established libraries through the *same* tool registry and
LangChain/LangGraph runtime. It is not a second engine, a second orchestrator or a
standalone app. A library result is labelled research evidence; only a native
engine run produces an Eclipse-verified experiment.

```
Agent turn
  └─ registry (ToolRegistry, same as every other tool)
       ├─ ql_* tools  →  quantlibs/adapters/*  →  optional wheel (or native fallback)
       └─ quant_*/stats_*/ml_* tools  →  native deterministic engines (unchanged)
```

## Audit summary (what already existed before this change)

| Area | Already implemented | Decision |
|---|---|---|
| Strategy IR, versioning, graph compiler | `quant/strategy.py`, `compiler.py`, `graph_model.py` | preserved; libraries never replace the IR |
| Event-driven backtest, accounting, risk, costs | `quant/engine.py`, `risk*`, `costs.py`, `execution.py` | preserved as the ONE engine |
| Vectorised research engine | `quant/vector_engine.py` | preserved; `ql_backtest` adds independent engines for cross-checks |
| Indicators | `quant/indicators.py` (causal, numpy) | preserved; TA-Lib/pandas-ta are optional accelerators/cross-checks |
| Metrics | `quant/metrics.py` | preserved; quantstats/empyrical are external definitions |
| Optimisation / walk-forward / Monte Carlo | `quant/optimize.py`, `walkforward.py`, `montecarlo.py` | preserved; `ql_optimize` adds SciPy/CVXPY/Optuna/SymPy |
| Portfolio construction | `quant/portfolio_optimizer.py`, `portfolio/construction.py` | preserved; `ql_portfolio` compares pypfopt/Riskfolio/skfolio |
| Statistical engine | `harness/stats/` (14 tools, tests, features) | preserved; `ql_timeseries` adds statsmodels/arch/hmmlearn/ruptures/pywt |
| Factor Lab | `harness/factors/` | preserved; `ql_factors` adds Alphalens as a cross-check |
| ML Lab | `harness/ml/` (sklearn, LightGBM, XGBoost, optional torch; leakage-safe splits, registry) | preserved and extended with CatBoost; `ql_ml` is ad-hoc, non-persisted research |
| Charts | `harness/charts/` (`ChartSpec`, renderer, Artifact Center) | reused by `ql_*` optional chart output; no new renderer |
| Dependency management | `python/requirements*.txt`, `scripts/setup-python.js`, `scripts/doctor.js` | extended with optional quant groups |

The API contract, tool permissions (`read`/low), validation seam and boot pattern
all follow the existing `ToolDefinition` + `bootstrap.py` conventions.

## Integrated libraries

Installed by the default research base (`python/requirements-quant.txt`, installed
best-effort by `scripts/setup-python.js`):

| Library | Use | License | Tool |
|---|---|---|---|
| SciPy | curve fitting, constrained optimisation, distributions | BSD-3 | `ql_optimize` |
| statsmodels | ADF/KPSS, ARIMA, cointegration | BSD-3 | `ql_timeseries` |
| linearmodels | panel fixed/random effects, IV/2SLS/GMM, Fama-MacBeth | BSD-3 | `analysis_run` (`lib`) |
| arch | GARCH volatility | NCSA | `ql_timeseries` |
| hmmlearn | Gaussian HMM regimes | BSD-3 | `ql_timeseries` |
| ruptures | change-point detection | BSD-2 | `ql_timeseries` |
| PyWavelets | wavelet decomposition/denoising | MIT | `ql_timeseries` |
| QuantLib | option pricing, Greeks, implied vol, zero curves | BSD-3 (QuantLib) | `ql_derivatives` |
| PyPortfolioOpt | min-vol, max-Sharpe, HRP, efficient return/risk | MIT | `ql_portfolio` |
| quantstats | Sharpe/Sortino/Calmar/drawdown/VaR/CVaR | Apache-2.0 | `ql_performance` |
| empyrical | independent performance metrics | Apache-2.0 | `ql_performance` |
| Optuna | chronological hyperparameter search | MIT | `ql_optimize` |
| SymPy | structured polynomial maths (no arbitrary eval) | BSD-3 | `ql_optimize` |
| CVXPY | convex portfolio problems | Apache-2.0 | `ql_optimize` |
| pandas-ta-classic | indicator catalogue | MIT | `ql_indicators` (fallback) |

Opt-in groups (not installed by the base):

| Group / file | Libraries | Tool |
|---|---|---|
| `requirements-quant-portfolio.txt` | Riskfolio-Lib (BSD-3), skfolio (BSD-3) | `ql_portfolio` |
| `requirements-quant-derivatives.txt` | QuantLib (already base) | `ql_derivatives` |
| `requirements-quant-backtesting.txt` | vectorbt (Apache-2.0), bt (MIT), Backtrader (GPL-3.0), backtesting.py (AGPL-3.0) | `ql_backtest` |
| `requirements-quant-performance.txt` | quantstats/empyrical (already base) | `ql_performance` |
| `requirements-quant-research.txt` | Alphalens-Reloaded (Apache-2.0), tsfresh (BSD-3), sktime (BSD-3), PyOD (BSD-2), Polars (MIT), PyArrow (Apache-2.0), Pandera (MIT), Bottleneck (BSD-2) | `ql_factors`, `ql_features` |
| `requirements-quant-ml.txt` | CatBoost (Apache-2.0), Optuna (MIT), SHAP (MIT) | `ql_ml`, ML Lab |
| `requirements-quant-indicators.txt` | TA-Lib (BSD-3; C library/wheel) | `ql_indicators` (preferred when present) |
| `requirements-quant-bayesian.txt` | PyMC (Apache-2.0), ArviZ (Apache-2.0) — also the `bayesian` optional feature pack | `analysis_run` direct imports (pymc/arviz); refuses `LIBRARY_UNAVAILABLE` until installed |
| already in `requirements.txt` | scikit-learn (BSD-3), LightGBM (MIT), XGBoost (Apache-2.0) | ML Lab, `ql_ml` |

The `CatBoost` family is also registered in the durable ML Lab's optional model
families (`harness/ml/models.py`, `adapters.py`), not only in the ad-hoc tool.

## Evaluated and intentionally not adopted

| Library | Why not |
|---|---|
| TensorFlow | much heavier than PyTorch; the ML Lab already supports `torch_mlp` |
| JAX | CPU-only environment, no meaningful speedup for the tool sizes here; no GPU dependency added |
| Ray / Dask | the Execution Fabric already provides local parallelism; distributed compute is not needed for one research turn |
| Great Expectations | heavy; Eclipse's data-quality engine is the semantic validator; Pandera covers schema checks |
| DuckDB | already declared in `requirements.txt` for the SQL layer, not re-integrated here (adding it to the analysis sandbox would widen file access) |
| mlfinpy | young/small upstream; Eclipse's own purged/chronological splits are the leakage-safe path. Listed in the catalogue as optional, not wired into a tool |
| CVXOPT | GPL-3.0; CVXPY + SciPy cover the same convex problems with more permissive licenses |
| tulipy | wheel does not build on Windows (LGPL-3.0, C toolchain); TA-Lib/pandas-ta/native cover indicators |
| Zipline-Reloaded | heavy install + data-bundle requirement; listed as opt-in only |
| Numba | installed transitively via vectorbt; no tool depends on it directly |
| Bottleneck | micro-optimisation only; no correctness dependency |

Licenses are recorded in `quantlibs/catalog.py`, so `ql_capabilities` reports them
with the installed state instead of relying on this table alone.

## Agent-accessible tools

All are `read`/low risk, registered on the one `ToolRegistry` by
`quantlibs/bootstrap.py` from `service.py`, and included in the Eclipse Agent
allowlist via `QUANTLIB_TOOLS` in `harness/agents.py`. The quantitative-intent
surface (`quant_intent._QUANT_SURFACE_PREFIXES`) keeps the `ql_` prefix, so a
standard/deep quant turn cannot silently lose the library tools.

| Tool | Input highlights | Output |
|---|---|---|
| `ql_capabilities` | optional `group`, `installedOnly` | installed/version/license/limitations/install command per library |
| `ql_indicators` | OHLCV arrays + indicator specs | per-indicator series, backend used, reuse count; optional chart |
| `ql_timeseries` | `operation` + `values` | stationarity, ARIMA forecast, GARCH conditional vol, HMM states, change points, wavelet scales, cointegration |
| `ql_derivatives` | option/curve inputs with explicit conventions | price, Greeks, implied vol, zero-curve points |
| `ql_portfolio` | T×N returns matrix, method, backends | per-backend weights/metrics + native baseline; optional weights chart |
| `ql_backtest` | close + 0/1 entries/exits, engine, costs | equity curve, common metrics, engine metrics, assumptions |
| `ql_performance` | periodic returns, benchmark optional | quantstats + empyrical metrics and disagreements; optional charts |
| `ql_optimize` | `curve_fit` / `constrained` / `optuna_tune` / `polynomial` | fitted params, constrained weights, tuning scores, polynomial results |
| `ql_factors` | price panel + factor panel | IC, quantile returns, factor returns, rank autocorrelation |
| `ql_features` | `extract` / `forecast` / `anomaly` | tsfresh features, sktime forecast, PyOD scores |
| `ql_ml` | feature matrix + target | chronological train/test metrics, importance, SHAP |

Every tool has an input JSON schema, an output schema (`status`, `operation`,
`library`, `assumptions`, …), a declared timeout, and a structured error contract:

* `LIBRARY_UNAVAILABLE` — the wheel is absent; the error names the package and
  install command/group.
* `INVALID_INPUT` — NaN/inf, empty/negative prices, mismatched lengths, bad enum.
* `COMPUTATION_FAILED` — a solver did not converge / a model could not fit.

No tool exposes arbitrary Python evaluation. `ql_optimize` exposes *named*
problems (named curve models, constrained mean-variance, structured polynomial
operations) and `ql_ml` fits *declared* estimator families, not user code.

## How agents use this dynamically

The tools are capabilities, not a fixed pipeline. A research turn chooses what
the question needs:

**Example — trend following (XAUUSD 15m)**
1. `get_ohlcv` / `get_historical_prices` for the real bars.
2. `ql_indicators` (EMA/ATR/ADX) or the native `create_strategy` + `validate_strategy`.
3. Native `run_backtest` for the persisted, Eclipse-verified experiment.
4. `ql_backtest` with an independent engine (vectorbt / backtesting.py) to check
   execution semantics.
5. `ql_optimize` (`optuna_tune` or the native `optimize_parameters`) and
   `ql_timeseries` (regimes/change points) for robustness.
6. `ql_performance` + `render_quant_figures` for the report.

**Example — five-stock portfolio**
1. Real price history → returns matrix.
2. `ql_portfolio` (`min_volatility`/`max_sharpe`/`hrp`/`cvar`) with
   `backends: ["pypfopt","riskfolio","skfolio","native"]`.
3. Compare weights/Sharpe, inspect assumptions, then optionally run the native
   construction engine for a persisted allocation.

**Example — high-volatility regime**
1. `ql_timeseries operation=garch` for volatility clustering/persistence.
2. `ql_timeseries operation=regimes` (HMM) and `operation=change_points`.
3. `calculate_stationarity` / `ql_timeseries operation=stationarity` and
   `ql_timeseries operation=wavelet` for evidence.
4. Report the model choices, state ordering and uncertainty — never a bare
   "high volatility" label.

## Direct Python imports (`analysis_run`)

The `ql_*` tools are the structured path. The complementary path is a Python
program in the existing analysis sandbox: it may `import` the curated compute
libraries directly and use their full API on in-memory data:

```python
import numpy as np
from scipy import stats
import statsmodels.api as sm
from arch import arch_model
import QuantLib as ql

# ... a computation the agent could not express through one tool call ...
```

`python/harness/code/quant_imports.py` defines `SANDBOX_QUANT_ALLOWLIST`:
SciPy, statsmodels (+`statsmodels.api`), linearmodels, arch, hmmlearn, ruptures,
PyWavelets, empyrical, vectorbt, backtesting.py, Backtrader, QuantLib, SymPy,
pandas-ta-classic, TA-Lib, Numba, Bottleneck, Pandera, mlfinpy, tulipy, plus the
plotting stack matplotlib, seaborn, mplfinance, plotly and the optional Bayesian
pack pymc/arviz (an uninstalled optional library refuses honestly with
`LIBRARY_UNAVAILABLE` naming its requirements file). A
curated library the program imports is **preloaded before the runtime guard
installs**, so its init-time DLL/cache needs do not fight the sandbox; the guard
is installed immediately afterwards and still denies network, processes,
arbitrary native loading and file access outside the program's folder. This is
the same contract for the one-shot runner and the persistent analysis kernel
(`code/kernel.py` uses the shared `analysis_env`/`preload_modules`). Because a
guard cannot be uninstalled, the kernel pool respawns a conversation's kernel
when a new program needs a library the live kernel was not started with — the
warm process is reused only when its preload set already covers the program.

Deliberately **not** on the sandbox import list:
- `polars`, `pyarrow`, `duckdb` — their file readers run in native code the
  Python audit hook cannot see. Use the SQL layer or pass arrays in.
- `scikit-learn`, `sktime`, `pyod`, `tsfresh`, `bt`, `skfolio`, `pypfopt`,
  `riskfolio`, `quantstats`, `alphalens`, `cvxpy` — these have dedicated `ql_*`
  tools. Some lazy-load native code after import on Windows, which conflicts with
  the sandbox's native-load denial; the tool path is the supported surface.
- `xgboost`, `lightgbm`, `catboost`, `torch`, `tensorflow`, `jax` — native model
  persistence and heavy runtimes; the ML Lab / `ql_ml` own them.
- `dask`, `ray` — distributed runtimes start processes, which the sandbox denies.
- `great_expectations`, `CVXOPT` — heavy/GPL alternatives already covered.

A library absent from the environment fails the program honestly with
`ModuleNotFoundError`; it is never silently substituted.

## Data-integrity and validation rules enforced here

* All series are validated: finite, bounded length, positive prices, no silent
  NaN dropping.
* `ql_backtest` derives ONE long-only position path shared by every engine; fees
  and slippage are declared; results are never labelled Eclipse-verified.
* `ql_ml` and `optuna_tune` use chronological splits/folds only.
* Factor panels are reported with the periods/assets actually used; Alphalens
  cannot detect a restated factor (stated in assumptions).
* Library metrics carry their library/version and assumptions; conflicting
  definitions (quantstats vs empyrical) are reported as disagreements.

## Adding another library

1. Add one row to `python/harness/quantlibs/catalog.py` (`key`, `package`, import
   `module`, group, license, homepage, capabilities, limitation, fallback flag).
   `ql_capabilities` immediately reports it; no other file needs to change for
   detection.
2. Add the wheel to the right `python/requirements-quant*.txt` (or the base file).
3. Write a small adapter in `quantlibs/adapters/<area>.py` that:
   * imports lazily through `catalog.installed("<key>")`;
   * raises `unavailable(...)` when absent;
   * validates inputs with `quantlibs/validation.py`;
   * returns a dict with `library`, `operation`, result fields, and `assumptions`.
4. Expose it through an existing `ql_*` tool where it belongs, or add a new tool
   in `quantlibs/tools.py` and append the name to `QUANTLIB_TOOLS` (the agent
   allowlist imports that tuple, so it cannot drift).
5. Add a deterministic test to `python/tests/test_quantlibs.py`, skipif the wheel
   is absent, with a known reference value where possible.
6. Append to this doc's tables and the changelog.

Keep the native engine authoritative: an adapter may cross-check a native result,
never silently replace persisted accounting.

## Testing

`python/tests/test_quantlibs.py` covers catalogue/probing, input rejection,
native indicator fallback + dedupe, pandas-ta SMA parity, QuantLib vs a
closed-form Black-Scholes price and implied-vol round trip, portfolio weight
normalisation and native agreement, native deterministic backtests, vectorbt vs
native on one round trip, quantstats/empyrical Sharpe agreement, SciPy curve-fit
recovery, CVXPY bounded weights, chronological ML split, Alphalens IC, sktime
naive forecast, tool registration/error shape and an end-to-end
indicator→backtest→performance workflow through the registry.

Library-dependent tests skip when the wheel is absent — the contract is honest
degradation, not a green/red install detector.

`python/tests/test_quantlibs_qa_prompts.py` is the five-prompt QA: indicators,
QuantLib option pricing, stationarity, performance and library inventory run
through the REAL LangGraph runtime with the deterministic `ScriptedModel`
(`tests/quantlibs_qa_v1.json`). Each must resolve to the intended `ql_*` tool,
execute it in the real registry, complete without a tool error and finish the
run. `harness/evaluation/runner.py` registers the bridge so evaluation prompts
can actually reach it, and `quant_intent._QUANT_SURFACE_PREFIXES` keeps `ql_` on
a quantitative turn.

## Known limitations

* The analysis sandbox now allows the curated compute imports above, but not
  file-centric engines (Polars/PyArrow/DuckDB) or native model libraries; those
  stay behind `ql_*` / SQL / ML Lab so the file and native-code guard is not
  bypassed.
* PyPortfolioOpt 1.6 and current sktime declare an upstream `scikit-base` pin
  conflict. Both import and run in the tested environment; install groups
  separately if pip refuses the combination.
* Backtesting engines differ in execution details (all-in sizing, fill timing,
  commission rounding). `ql_backtest` reports engine-specific metrics and
  assumptions; small differences are expected and are not a bug in the bridge.
* Library results are research evidence. They are not persisted experiments, not
  Eclipse-verified and never a claim of future profitability.
* Heavy/optional libraries (Zipline, TensorFlow, Ray, Dask, Great Expectations)
  are deliberately not in the default install.
