"""Tests for Self-Hosted Eclipse Engineering Loop (Tracks 1-3):
- Track 1: eclipse_diagnostics redacted ring buffer & scoped query
- Track 2: verify_loop scoped check planner & bounded Red -> Green repair cap
- Track 3: KernelRuntime wires `agent_loop` service at configure() and clears on reset()
"""

from __future__ import annotations

from harness.code.diagnostics import DiagnosticsBuffer, eclipse_diagnostics, redact_text
from harness.code.verify_loop import CheckOutcome, PlannedCheck, run_verify_loop, select_checks
from harness.kernel.services.runtime import KernelRuntime
from harness.tools import ToolRegistry


def test_track1_diagnostics_redacts_secrets_and_filters_scope() -> None:
    buf = DiagnosticsBuffer(max_entries=5)
    buf.record(
        "python",
        "KeyError with sk-secret1234567890",
        "Authorization: Bearer abcdefgh12345678\napi_key=my_super_secret_val",
        file_path="python/harness/graph.py",
        line=42,
    )
    buf.record("frontend", "TS2322 type error", file_path="src/app/page.tsx", line=10)

    all_out = eclipse_diagnostics(scope="all", limit=10, buffer=buf)
    assert all_out["count"] == 2
    py_out = eclipse_diagnostics(scope="python", limit=10, buffer=buf)
    assert py_out["count"] == 1
    entry = py_out["entries"][0]
    assert "sk-secret1234567890" not in entry["summary"]
    assert "abcdefgh12345678" not in entry["detail"]
    assert "my_super_secret_val" not in entry["detail"]
    assert "[REDACTED_KEY]" in entry["summary"]


def test_track2_select_checks_maps_src_and_python_paths() -> None:
    checks = select_checks([
        "src/components/chat/promote-change.tsx",
        "src/components/chat/promote-change.test.tsx",
        "python/harness/code/selfhost.py",
        "python/tests/test_selfhost_landing.py",
    ])
    kinds = [c.kind for c in checks]
    assert kinds == ["typecheck", "size_budget", "frontend_tests", "python_tests"]


def test_track2_verify_loop_repairs_and_caps_iterations() -> None:
    calls = {"n": 0}
    repairs: list[int] = []

    def flaky_check(check: PlannedCheck) -> CheckOutcome:
        calls["n"] += 1
        # Fails on attempt 1, passes on attempt 2
        passed = len(repairs) >= 1
        return CheckOutcome(name=check.name, passed=passed, output_tail="ok" if passed else "err")

    def repair_fn(_failed: list[CheckOutcome], attempt: int) -> None:
        repairs.append(attempt)

    res = run_verify_loop(
        ["python/harness/code/selfhost.py"],
        run_check=flaky_check,
        repair=repair_fn,
        max_iterations=3,
    )
    assert res["passed"] is True
    assert res["attempts"] == 2
    assert repairs == [1]

    # Always-failing check stops honestly at max_iterations=3
    always_fail = run_verify_loop(
        ["python/harness/code/selfhost.py"],
        run_check=lambda c: CheckOutcome(name=c.name, passed=False, output_tail="boom"),
        repair=lambda _f, _a: None,
        max_iterations=3,
    )
    assert always_fail["passed"] is False
    assert always_fail["attempts"] == 3


def test_track3_kernel_runtime_provides_agent_loop_service() -> None:
    rt = KernelRuntime(mode="on")
    rt.configure(ToolRegistry())
    assert rt.agent_loops is not None
    assert rt.kernel is not None
    assert rt.kernel.root.get("agent_loop") is rt.agent_loops

    rt.reset(mode="off")
    assert rt.agent_loops is None
