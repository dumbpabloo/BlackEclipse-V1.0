"""Scoped worktree verification & bounded Red -> Green self-correction loop.

Given a worktree's changed paths, selects the minimal fast check suite
(`tsc --noEmit`, targeted `vitest`, `size-budget.test.ts`, targeted `pytest`)
and runs up to `max_iterations` (default 3) bounded repair attempts before
surfacing `PromoteChange`. Never silently promotes a failing check.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional


@dataclass(frozen=True)
class PlannedCheck:
    name: str
    kind: str  # "typecheck" | "frontend_tests" | "size_budget" | "python_tests"
    targets: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {"name": self.name, "kind": self.kind, "targets": list(self.targets)}


@dataclass(frozen=True)
class CheckOutcome:
    name: str
    passed: bool
    duration_ms: int = 0
    output_tail: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "passed": self.passed,
            "durationMs": self.duration_ms,
            "outputTail": self.output_tail[-2000:],
        }


def _norm(path: str) -> str:
    text = str(path).replace("\\", "/")
    while text.startswith("./"):
        text = text[2:]
    return text


def select_checks(changed_paths: Iterable[str]) -> list[PlannedCheck]:
    """Pure planner: map changed paths to minimal fast verification checks."""
    paths = [_norm(p) for p in changed_paths if str(p).strip()]
    has_src = any(p.startswith("src/") for p in paths)
    has_py = any(p.startswith("python/harness/") for p in paths)

    checks: list[PlannedCheck] = []
    if has_src:
        checks.append(PlannedCheck(name="TypeScript check", kind="typecheck"))
        checks.append(
            PlannedCheck(
                name="Size budget",
                kind="size_budget",
                targets=("src/lib/size-budget.test.ts",),
            )
        )
        test_targets = tuple(
            sorted(p for p in paths if p.startswith("src/") and (".test." in p or ".spec." in p))
        )
        checks.append(
            PlannedCheck(
                name="Frontend tests",
                kind="frontend_tests",
                targets=test_targets,
            )
        )
    if has_py:
        py_tests = tuple(
            sorted(p for p in paths if p.startswith("python/tests/") and p.endswith(".py"))
        )
        checks.append(
            PlannedCheck(
                name="Python tests",
                kind="python_tests",
                targets=py_tests,
            )
        )
    return checks


def run_verify_loop(
    changed_paths: Iterable[str],
    *,
    run_check: Callable[[PlannedCheck], CheckOutcome],
    repair: Optional[Callable[[list[CheckOutcome], int], None]] = None,
    max_iterations: int = 3,
) -> dict[str, Any]:
    """Run scoped checks with up to `max_iterations` bounded self-repair rounds."""
    planned = select_checks(changed_paths)
    if not planned:
        return {"passed": True, "attempts": 0, "checks": []}

    cap = max(1, min(int(max_iterations), 5))
    last_outcomes: list[CheckOutcome] = []

    for attempt in range(1, cap + 1):
        last_outcomes = [run_check(check) for check in planned]
        failed = [o for o in last_outcomes if not o.passed]
        if not failed:
            return {
                "passed": True,
                "attempts": attempt,
                "checks": [o.to_dict() for o in last_outcomes],
            }
        if repair is None or attempt >= cap:
            break
        repair(failed, attempt)

    return {
        "passed": False,
        "attempts": min(cap, max(1, len(last_outcomes) and cap)),
        "checks": [o.to_dict() for o in last_outcomes],
    }


__all__ = [
    "CheckOutcome",
    "PlannedCheck",
    "run_verify_loop",
    "select_checks",
]
