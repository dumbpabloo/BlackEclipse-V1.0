"""The app boot import graph stays light: no numpy/pandas at import.

`harness.main` advertises the harness to the front door. Heavy scientific
libraries (numpy/pandas) must only load when a quant/stats/factor/ML path is
actually invoked, not at boot.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_import_main_does_not_eager_load_numpy_or_pandas() -> None:
    env = os.environ.copy()
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(ROOT) + (os.pathsep + existing if existing else "")
    code = (
        "import json, sys; import harness.main; "
        "print('RESULT ' + json.dumps({"
        "'numpy': 'numpy' in sys.modules, 'pandas': 'pandas' in sys.modules, "
        "'modules': len(sys.modules)}))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True, text=True, env=env, timeout=90,
    )
    assert proc.returncode == 0, proc.stderr[-2000:]
    line = next(line for line in reversed(proc.stdout.splitlines()) if line.startswith("RESULT "))
    payload = json.loads(line[len("RESULT "):])
    assert payload["numpy"] is False
    assert payload["pandas"] is False
    assert payload["modules"] < 2300


def test_lazy_quant_exports_still_resolve() -> None:
    code = (
        "from harness.quant import StrategySpec, run_backtest, BacktestConfig; "
        "from harness.quantlibs import QUANTLIB_TOOLS; "
        "from harness.stats import STATS_VERSION, run_tool; "
        "from harness.factors import FACTOR_TOOLS, FACTOR_ENGINE_VERSION; "
        "from harness.ml import ML_TOOLS, ML_ENGINE_VERSION; "
        "from harness.trading_team import apply_candidate, compute_metrics; "
        "assert callable(run_backtest) and callable(run_tool) and callable(apply_candidate); "
        "assert QUANTLIB_TOOLS and FACTOR_TOOLS and ML_TOOLS; "
        "assert STATS_VERSION and FACTOR_ENGINE_VERSION and ML_ENGINE_VERSION; "
        "print('OK')"
    )
    env = os.environ.copy()
    existing = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(ROOT) + (os.pathsep + existing if existing else "")
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True, text=True, env=env, timeout=90,
    )
    assert proc.returncode == 0, proc.stderr[-2000:]
    assert "OK" in proc.stdout
