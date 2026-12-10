"""Direct Python imports of the compute-only quant stack inside the sandbox.

The quant-library bridge gives agents validated `ql_*` tools. This test covers
the complementary path the user asked for: an `analysis_run` program may simply
`import` the established compute libraries and use their full API on in-memory
data. The sandbox still denies network, processes, native-code loading and file
access outside the program's own folder, and file-centric engines (polars,
pyarrow, duckdb) remain refused on purpose.
"""

from __future__ import annotations

import pytest

from harness.code import sandbox as sandbox_mod
from harness.code.execution import (
    IMPORT_NOT_ALLOWED,
    SANDBOX_QUANT_ALLOWLIST,
    AnalysisRequest,
    interpreter_path,
    run_analysis,
)
from harness.quantlibs.catalog import probe


def _has_runner() -> bool:
    try:
        sandbox_mod.select_backend()
    except sandbox_mod.SandboxUnavailable:
        return False
    return bool(interpreter_path())


pytestmark = pytest.mark.skipif(not _has_runner(),
                                reason="sandbox/interpreter unavailable")


def _run(source: str, timeout_s: int = 180):
    return run_analysis(AnalysisRequest(source=source, inputs=[], purpose="test",
                                       timeout_s=timeout_s))


def test_every_curated_compute_library_imports_in_the_sandbox():
    installed = [name for name in SANDBOX_QUANT_ALLOWLIST
                 if probe(name)["installed"]]
    assert installed, "no curated compute library is installed"
    failures: dict[str, str] = {}
    # One child per library: importing numba/vectorbt/arch together in one
    # process is not the contract, and their caches can interfere.
    for name in installed:
        outcome = _run(f"import {name}\nresult = {{'ok': True}}\n", timeout_s=180)
        if outcome.status != "ok":
            failures[name] = (outcome.stderr or outcome.status)[-800:]
    assert failures == {}, failures


def test_a_program_uses_scipy_and_statsmodels_in_the_sandbox():
    source = (
        "from scipy import stats\n"
        "import statsmodels.api as sm\n"
        "import numpy as np\n"
        "x = np.arange(20, dtype=float)\n"
        "y = 3.0 * x + 2.0\n"
        "model = sm.OLS(y, sm.add_constant(x)).fit()\n"
        "result = {'cdf0': float(stats.norm.cdf(0.0)),\n"
        "          'slope': float(model.params[1]),\n"
        "          'intercept': float(model.params[0])}\n"
    )
    outcome = _run(source)
    assert outcome.status == "ok", outcome.stderr
    assert outcome.outputs["cdf0"] == pytest.approx(0.5, abs=1e-9)
    assert outcome.outputs["slope"] == pytest.approx(3.0, abs=1e-9)
    assert outcome.outputs["intercept"] == pytest.approx(2.0, abs=1e-9)


@pytest.mark.parametrize("name", ["polars", "pyarrow", "duckdb", "socket"])
def test_file_and_network_engines_stay_outside_the_program_allowlist(name: str):
    outcome = _run(f"import {name}\nresult = {{}}\n")
    assert outcome.status == "refused"
    assert outcome.code == IMPORT_NOT_ALLOWED
