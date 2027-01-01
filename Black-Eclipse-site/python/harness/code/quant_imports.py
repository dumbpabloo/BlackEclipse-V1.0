"""Curated compute imports for the analysis sandbox.

The analysis sandbox allows a small, reviewed set of quantitative libraries to be
imported directly (`ql_*` remains the structured path). A few of them — `arch`,
`numba`, `llvmlite`, `QuantLib` — initialise native code (a Windows DLL) at
import time through `ctypes.CDLL`. The runtime guard correctly denies that, so
those modules must be imported BEFORE the guard installs.

This module owns the allowlist, the AST import scan that produces the preload
hint, and the child environment that carries it. `execution.py` (one-shot
runner) and `kernel.py` (persistent kernel) both use it, so the two runners can
never drift on what gets preloaded.
"""

from __future__ import annotations

import ast
import os
from pathlib import Path
from typing import Optional

from . import sandbox as sandbox_mod

#: Compute-only quantitative libraries an analysis program may import directly.
#:
#: These are the libraries that do NOT need a dedicated `ql_*` tool: a research
#: question can use their full API against in-memory data inside the existing
#: sandbox (which still denies the network, other processes, native-code loading
#: and file access outside the program's own folder). The list is deliberately
#: CURATED rather than "every installed wheel":
#:
#: * native boosters (`xgboost`, `lightgbm`, `catboost`) and deep-learning
#:   runtimes (`torch`, `tensorflow`, `jax`) can write model files from C++/GPU
#:   code that the Python audit hook cannot see, so they stay behind the `ql_*`
#:   / ML Lab tools that own persistence;
#: * file-centric engines (`duckdb`, `polars`, `pyarrow`) read files in native
#:   code for the same reason; use the SQL layer or pass arrays instead;
#: * distributed runtimes (`dask`, `ray`) start processes, which the sandbox
#:   denies by design;
#: * `tulipy`, `talib`, `mlfinpy`, `zipline` are listed so a present wheel works
#:   and an absent one fails honestly.
#:
#: A library's own transitive imports are handled by its package code; the
#: runtime guard only checks the PROGRAM's imports.
SANDBOX_QUANT_ALLOWLIST: tuple[str, ...] = (
    "scipy", "statsmodels", "arch", "hmmlearn", "ruptures", "pywt",
    "empyrical", "vectorbt", "backtesting", "backtrader", "QuantLib", "sympy",
    "pandas_ta_classic", "talib", "numba", "bottleneck", "pandera",
    "mlfinpy", "tulipy",
    # The inline notebook's model-building stack (lightgbm/xgboost/catboost load
    # native libraries through ctypes and sklearn's threadpoolctl does too, so
    # they must preload).
    "sklearn", "lightgbm", "xgboost", "catboost", "optuna", "shap",
    "sktime", "tsfresh", "pyod", "cvxpy", "joblib", "plotly",
    # Plotting stack (Phase 1/3): figures drawn in the sandbox are auto-captured
    # as computed PNG/SVG artifacts; headless Agg is forced in analysis_env.
    "matplotlib", "seaborn", "mplfinance", "linearmodels", "pymc", "arviz",
)


def effective_sandbox_allowlist() -> tuple[str, ...]:
    """Return the active sandbox allowlist, including opt-in PyTorch if enabled.

    ``torch`` and ``safetensors`` are gated behind ``HARNESS_ML_SANDBOX_TORCH=1``
    so deep-learning execution stays an explicit operator decision.
    """
    enabled = os.environ.get("HARNESS_ML_SANDBOX_TORCH", "").strip().lower() in (
        "1", "true", "yes", "on",
    )
    if enabled:
        return SANDBOX_QUANT_ALLOWLIST + ("torch", "safetensors")
    return SANDBOX_QUANT_ALLOWLIST


def requested_imports(source: str) -> tuple[str, ...]:
    """The top-level modules a program imports, in source order.

    Used only to PRELOAD a curated compute library before the runtime guard
    installs (so its init-time DLL/cache needs don't fight the sandbox). The
    result never widens the allowlist: a name outside it is still refused by
    `check_imports` and the guarded `__import__`.
    """
    try:
        tree = ast.parse(source or "")
    except SyntaxError:
        return ()
    names: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = str(alias.name).split(".")[0]
                if top and top not in names:
                    names.append(top)
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0 and node.module:
                top = str(node.module).split(".")[0]
                if top and top not in names:
                    names.append(top)
    return tuple(names)


def preload_modules(source: str) -> tuple[str, ...]:
    """The curated modules a program needs loaded BEFORE the runtime guard.

    `arch`/`numba`/`llvmlite` load a Windows DLL through `ctypes.CDLL`, which the
    guard denies. They must be imported while the real import machinery is still
    available. The result is a PRELOAD hint only — it never widens the import
    allowlist, and a name outside `SANDBOX_QUANT_ALLOWLIST` is still refused.
    """
    requested = set(requested_imports(source))
    preload = [name for name in effective_sandbox_allowlist() if name in requested]
    # A package whose lazy submodule does path discovery at import time (and
    # therefore dislikes the guarded `inspect`) gets that submodule loaded while
    # the real import machinery is still available.
    if "statsmodels" in requested and "statsmodels.api" not in preload:
        preload.append("statsmodels.api")
    # Plotting libraries depend on Matplotlib's rcParams/theme hooks; preload
    # matplotlib whenever seaborn/mplfinance is requested so the theme can be
    # applied before user code runs.
    if requested & {
        "seaborn", "mplfinance", "statsmodels", "linearmodels", "shap", "arviz",
        "matplotlib",
    } and "matplotlib" not in preload:
        preload.insert(0, "matplotlib")
    return tuple(preload)


def analysis_env(
    stage: Path,
    source: str = "",
    *,
    preload: Optional[tuple[str, ...]] = None,
) -> dict[str, str]:
    """The sandbox child environment, with caches redirected into staging.

    Preloaded libraries (matplotlib fonts, numba, joblib) must not write into the
    developer's real cache directories before the guard's audit hook exists.
    `preload` is passed explicitly by the persistent kernel (one process serves
    many programs) and derived from the source by the one-shot runner.
    """
    env = dict(sandbox_mod.build_env())
    names = tuple(preload) if preload is not None else preload_modules(source)
    if names:
        env["BE_ANALYSIS_PRELOAD"] = ",".join(names)
    # The guard PRELOADS matplotlib/seaborn/mplfinance before main() inserts the
    # managed python-env site-packages, so put that path on PYTHONPATH now: a
    # dependency installed there (e.g. Pillow) must be importable during preload
    # or matplotlib fails halfway and leaves a broken module in sys.modules.
    try:
        from ..python_env.paths import site_packages as _managed_site_packages

        managed = _managed_site_packages()
    except Exception:  # noqa: BLE001 - optional environment helper
        managed = None
    if managed is not None and Path(managed).is_dir():
        existing = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = os.pathsep.join(
            part for part in (str(managed), existing) if part
        )
    env.setdefault("MPLBACKEND", "Agg")
    env.setdefault("MPLCONFIGDIR", str(stage / ".cache" / "matplotlib"))
    env.setdefault("NUMBA_CACHE_DIR", str(stage / ".cache" / "numba"))
    env.setdefault("JOBLIB_TEMP_FOLDER", str(stage / ".cache" / "joblib"))
    env.setdefault("XDG_CACHE_HOME", str(stage / ".cache"))
    return env


__all__ = [
    "SANDBOX_QUANT_ALLOWLIST",
    "analysis_env",
    "effective_sandbox_allowlist",
    "preload_modules",
    "requested_imports",
]
