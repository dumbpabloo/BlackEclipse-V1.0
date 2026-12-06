"""Two fitness axes: general quality and self-build, never blended."""

from __future__ import annotations

from pathlib import Path

from harness.code.selfbuild_eval import Check, SelfBuildTask
from harness.self_improvement.fitness import (
    UNKNOWN,
    compare_fitness,
    finance_fitness,
    fitness_report,
    general_fitness,
    selfbuild_fitness,
)


def _task(name: str, path: str) -> SelfBuildTask:
    return SelfBuildTask(
        name, "a capability", (Check("files", "files_exist", paths=(path,)),),
    )


def _worktree(tmp_path: Path, *, present: bool) -> Path:
    root = tmp_path / ("has" if present else "missing")
    root.mkdir()
    if present:
        (root / "capability.py").write_text("VALUE = 1\n", encoding="utf-8")
    return root


def test_general_fitness_reads_the_recorded_rate():
    axis = general_fitness({"aggregates": {"successRate": 0.5, "tasks": 20}})
    assert axis["status"] == "measured"
    assert axis["successRate"] == 0.5
    assert axis["tasks"] == 20


def test_general_fitness_does_not_invent_a_rate():
    axis = general_fitness({"aggregates": {"costUsd": 1.2}})
    assert axis["status"] == "unmeasured"
    assert axis["successRate"] == UNKNOWN


def test_selfbuild_fitness_grades_the_worktree(tmp_path):
    tasks = (_task("cap", "capability.py"),)
    good = selfbuild_fitness(_worktree(tmp_path, present=True), tasks=tasks)
    bad = selfbuild_fitness(_worktree(tmp_path, present=False), tasks=tasks)

    assert good["passRate"] == 1.0
    assert bad["passRate"] == 0.0
    assert good["commands"] == "skipped"
    assert good["humanGrade"] == UNKNOWN


def test_the_report_never_blends_the_axes(tmp_path):
    tasks = (_task("cap", "capability.py"),)
    report = fitness_report(
        general=general_fitness({"successRate": 0.4}),
        selfbuild=selfbuild_fitness(_worktree(tmp_path, present=True), tasks=tasks),
    )
    assert report["blended"] is None
    assert report["dimensions"]["general"]["successRate"] == 0.4
    assert report["dimensions"]["selfbuild"]["passRate"] == 1.0


def test_general_up_and_selfbuild_down_is_overfit(tmp_path):
    tasks = (_task("cap", "capability.py"),)
    base = fitness_report(
        general=general_fitness({"successRate": 0.4}),
        selfbuild=selfbuild_fitness(_worktree(tmp_path, present=True), tasks=tasks),
    )
    candidate = fitness_report(
        general=general_fitness({"successRate": 0.6}),
        selfbuild=selfbuild_fitness(_worktree(tmp_path, present=False), tasks=tasks),
    )
    verdict = compare_fitness(base, candidate)
    assert verdict["verdict"] == "overfit"
    assert verdict["selfbuildFlips"]["regressed"] == ["cap"]


def test_both_axes_up_is_improved(tmp_path):
    tasks = (_task("cap", "capability.py"),)
    base = fitness_report(
        general=general_fitness({"successRate": 0.4}),
        selfbuild=selfbuild_fitness(_worktree(tmp_path, present=False), tasks=tasks),
    )
    candidate = fitness_report(
        general=general_fitness({"successRate": 0.6}),
        selfbuild=selfbuild_fitness(_worktree(tmp_path, present=True), tasks=tasks),
    )
    verdict = compare_fitness(base, candidate)
    assert verdict["verdict"] == "improved"
    assert verdict["selfbuildFlips"]["recovered"] == ["cap"]


def test_a_missing_axis_is_inconclusive():
    verdict = compare_fitness(
        {"general": general_fitness({"successRate": 0.4})},
        {"general": general_fitness({"successRate": 0.6})},
    )
    assert verdict["verdict"] == "inconclusive"


def test_finance_is_measured_only_from_a_finance_rate():
    measured = finance_fitness({
        "aggregates": {"byDimension": {"finance": {"rate": 0.75}}},
    })
    assert measured["status"] == "measured"
    assert measured["successRate"] == 0.75

    absent = finance_fitness({"aggregates": {"successRate": 0.9}})
    assert absent["status"] == "unmeasured"
    assert absent["successRate"] == UNKNOWN


def test_the_report_carries_finance_without_changing_the_verdict(tmp_path):
    tasks = (_task("cap", "capability.py"),)
    report = fitness_report(
        general=general_fitness({"successRate": 0.4}),
        finance=finance_fitness({"financeSuccessRate": 0.8}),
        selfbuild=selfbuild_fitness(_worktree(tmp_path, present=True), tasks=tasks),
    )
    assert report["blended"] is None
    assert report["dimensions"]["finance"]["successRate"] == 0.8
    assert report["dimensions"]["general"]["successRate"] == 0.4
