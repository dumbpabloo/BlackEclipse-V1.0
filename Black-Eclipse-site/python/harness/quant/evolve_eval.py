"""4-stage fail-fast quantitative & ML evaluator (CoSTEER-inspired inner loop).

Reuses Eclipse's existing statistical & safety engines without duplicating math:
  Stage 1 (lint):     AST syntax + `quant.lookahead_lint.lint_strategy_source`
  Stage 2 (smoke):    NaN/variance sanity + `factors.strict_bench.strict_bench`
  Stage 3 (backtest): caller-supplied runner / verified OK metrics (never fabricated)
  Stage 4 (rigor):    `quant.robustness_gates.deflated_sharpe_ratio` &
                      `evaluate_seven_gates` checked against `FalsificationCriteria`

Short-circuits on the first failing stage so broken or leaky candidates never
waste backtest compute. Bounded by `recovery.progress.ProgressTracker` so
identical broken code is never retried unchanged.
"""

from __future__ import annotations

import ast
import hashlib
import math
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

import numpy as np

from ..factors.strict_bench import strict_bench
from ..hypotheses.schema import FalsificationCriteria
from ..recovery.progress import ProgressTracker
from .lookahead_lint import BLOCK, lint_strategy_source
from .robustness_gates import deflated_sharpe_ratio, evaluate_seven_gates

DEFAULT_MAX_INNER_LOOPS = 4
MIN_INNER_LOOPS = 1
MAX_INNER_LOOPS = 8


@dataclass
class StageOutcome:
    stage: str
    status: str  # "PASSED" | "FAILED" | "SKIPPED" | "UNAVAILABLE"
    findings: list[dict[str, Any]] = field(default_factory=list)
    metrics: dict[str, Any] = field(default_factory=dict)
    hint: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "stage": self.stage,
            "status": self.status,
            "findings": list(self.findings),
            "metrics": dict(self.metrics),
            "hint": self.hint,
        }


@dataclass
class StagedEvalResult:
    passed: bool
    failedStage: Optional[str]
    shortCircuited: bool
    stages: list[StageOutcome]
    failureSignature: Optional[str] = None
    stuckReason: Optional[str] = None
    nextDebugHint: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed,
            "failedStage": self.failedStage,
            "shortCircuited": self.shortCircuited,
            "stages": [s.to_dict() for s in self.stages],
            "failureSignature": self.failureSignature,
            "stuckReason": self.stuckReason,
            "nextDebugHint": self.nextDebugHint,
        }


def _code_hash(source: str) -> str:
    return hashlib.sha256((source or "").encode("utf-8", errors="replace")).hexdigest()[:24]


def _finite(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def run_stage_lint(source: str, *, require_zero_lookahead: bool = True) -> StageOutcome:
    """Stage 1: syntax + static look-ahead linter (`LA001`–`LA004`)."""
    if not isinstance(source, str) or not source.strip():
        return StageOutcome(
            stage="lint",
            status="FAILED",
            findings=[{"code": "SYNTAX_EMPTY", "severity": BLOCK, "message": "source code is empty"}],
            hint="Provide non-empty Python source before evaluation.",
        )
    try:
        ast.parse(source)
    except SyntaxError as exc:
        return StageOutcome(
            stage="lint",
            status="FAILED",
            findings=[
                {
                    "code": "SYNTAX_ERROR",
                    "severity": BLOCK,
                    "line": exc.lineno or 1,
                    "message": str(exc.msg),
                }
            ],
            hint=f"Fix Python SyntaxError at line {exc.lineno or 1}: {exc.msg}",
        )

    lint_report = lint_strategy_source(source)
    findings = list(lint_report.get("findings") or [])
    blockers = [f for f in findings if f.get("severity") == BLOCK]
    if require_zero_lookahead and blockers:
        codes = ", ".join(sorted({str(f["code"]) for f in blockers}))
        return StageOutcome(
            stage="lint",
            status="FAILED",
            findings=findings,
            hint=f"Remove look-ahead bias ({codes}) before running backtest.",
        )
    return StageOutcome(stage="lint", status="PASSED", findings=findings)


def run_stage_smoke(
    factor_panel: Any = None,
    forward_panel: Any = None,
    *,
    max_nan_ratio: float = 0.50,
    train_frac: float = 0.70,
    seed: int = 7,
    require_beat_control: bool = True,
) -> StageOutcome:
    """Stage 2: fast NaN/variance sanity + chronological OOS vs random control."""
    if factor_panel is None or forward_panel is None:
        return StageOutcome(stage="smoke", status="SKIPPED", hint="No smoke panels supplied.")

    arr = np.asarray(factor_panel, dtype=float)
    if arr.size == 0:
        return StageOutcome(
            stage="smoke",
            status="FAILED",
            findings=[{"code": "SMOKE_EMPTY", "message": "factor panel is empty"}],
            hint="Factor produced an empty array.",
        )
    nan_ratio = float(np.mean(~np.isfinite(arr)))
    if nan_ratio > max_nan_ratio:
        return StageOutcome(
            stage="smoke",
            status="FAILED",
            metrics={"nanRatio": round(nan_ratio, 4)},
            findings=[{"code": "SMOKE_NAN_RATIO", "message": f"non-finite ratio {nan_ratio:.2%} > {max_nan_ratio:.2%}"}],
            hint="Handle missing bars/division-by-zero so factor output is mostly finite.",
        )
    finite_vals = arr[np.isfinite(arr)]
    if finite_vals.size < 2 or float(np.std(finite_vals)) == 0.0:
        return StageOutcome(
            stage="smoke",
            status="FAILED",
            metrics={"nanRatio": round(nan_ratio, 4), "std": 0.0},
            findings=[{"code": "SMOKE_CONSTANT", "message": "factor output has zero variance"}],
            hint="Factor values are constant; check formula/clipping.",
        )

    bench = strict_bench(factor_panel, forward_panel, train_frac=train_frac, seed=seed)
    test_ic = (bench.get("test") or {}).get("meanIC")
    ctrl_ic = (bench.get("control") or {}).get("meanIC")
    metrics = {
        "nanRatio": round(nan_ratio, 4),
        "trainIC": (bench.get("train") or {}).get("meanIC"),
        "testIC": test_ic,
        "controlIC": ctrl_ic,
        "oosDecay": bench.get("oosDecay"),
    }
    if test_ic is None or not math.isfinite(float(test_ic)):
        return StageOutcome(
            stage="smoke",
            status="FAILED",
            metrics=metrics,
            findings=[{"code": "SMOKE_UNMEASURED_IC", "message": "out-of-sample test IC unavailable"}],
            hint="Ensure aligned dates and at least 5 cross-sectional observations per period.",
        )
    if require_beat_control and ctrl_ic is not None and math.isfinite(float(ctrl_ic)):
        if abs(float(test_ic)) <= abs(float(ctrl_ic)):
            return StageOutcome(
                stage="smoke",
                status="FAILED",
                metrics=metrics,
                findings=[
                    {
                        "code": "SMOKE_FAILS_CONTROL",
                        "message": f"|testIC| ({abs(float(test_ic)):.4f}) <= |controlIC| ({abs(float(ctrl_ic)):.4f})",
                    }
                ],
                hint="Out-of-sample signal does not beat random permutation control; rethink thesis.",
            )
    return StageOutcome(stage="smoke", status="PASSED", metrics=metrics)


def run_stage_backtest(
    *,
    backtest_runner: Optional[Callable[[], dict[str, Any]]] = None,
    backtest_metrics: Optional[dict[str, Any]] = None,
) -> StageOutcome:
    """Stage 3: execute queued/sandbox backtest or consume verified OK metrics."""
    if backtest_runner is not None:
        try:
            result = backtest_runner()
        except Exception as exc:  # noqa: BLE001
            return StageOutcome(
                stage="backtest",
                status="FAILED",
                findings=[{"code": "BACKTEST_EXEC_ERROR", "message": str(exc)[:400]}],
                hint=f"Backtest execution failed: {str(exc)[:240]}",
            )
        if not isinstance(result, dict):
            return StageOutcome(
                stage="backtest",
                status="FAILED",
                findings=[{"code": "BACKTEST_INVALID_RESULT", "message": "runner did not return a dict"}],
                hint="Return structured backtest metrics dict from runner.",
            )
        if result.get("status") not in (None, "OK", "SUCCEEDED"):
            return StageOutcome(
                stage="backtest",
                status="FAILED",
                metrics=result,
                findings=[{"code": "BACKTEST_FAILED", "message": str(result.get("error") or result.get("status"))}],
                hint=str(result.get("error") or "Inspect backtest log for runtime failure.")[:240],
            )
        return StageOutcome(stage="backtest", status="PASSED", metrics=result)

    if backtest_metrics is not None:
        if not isinstance(backtest_metrics, dict):
            return StageOutcome(
                stage="backtest",
                status="FAILED",
                findings=[{"code": "BACKTEST_INVALID_RESULT", "message": "backtest_metrics must be a dict"}],
                hint="Pass a structured metrics dict.",
            )
        if backtest_metrics.get("status") not in (None, "OK", "SUCCEEDED"):
            return StageOutcome(
                stage="backtest",
                status="FAILED",
                metrics=dict(backtest_metrics),
                findings=[
                    {
                        "code": "BACKTEST_FAILED",
                        "message": str(backtest_metrics.get("error") or backtest_metrics.get("status")),
                    }
                ],
                hint=str(backtest_metrics.get("error") or "Inspect backtest log for runtime failure.")[:240],
            )
        return StageOutcome(stage="backtest", status="PASSED", metrics=dict(backtest_metrics))

    return StageOutcome(stage="backtest", status="UNAVAILABLE", hint="No backtest runner or verified metrics supplied.")


def run_stage_rigor(
    metrics: dict[str, Any],
    *,
    criteria: Optional[FalsificationCriteria] = None,
    parent_primary_value: Optional[float] = None,
) -> StageOutcome:
    """Stage 4: overfitting & robustness gates (DSR, PBO, turnover, parent delta).

    Never fabricates missing inputs; unavailable inputs are surfaced explicitly.
    """
    findings: list[dict[str, Any]] = []
    out_metrics: dict[str, Any] = {}

    sharpe = _finite(metrics.get("netSharpe", metrics.get("sharpe")))
    raw_n_obs = _finite(metrics.get("nObs", metrics.get("n_obs")))
    n_obs = int(raw_n_obs) if raw_n_obs is not None and raw_n_obs >= 0 else None
    raw_n_trials = _finite(metrics.get("nTrials", metrics.get("n_trials", 1)))
    n_trials = max(1, int(raw_n_trials)) if raw_n_trials is not None else 1

    dsr_prob: Optional[float] = None
    dsr_res: Optional[dict[str, Any]] = None
    if sharpe is not None and n_obs is not None:
        dsr_res = deflated_sharpe_ratio(
            sharpe,
            n_obs=n_obs,
            n_trials=n_trials,
            skewness=_finite(metrics.get("skewness")) or 0.0,
            kurtosis=_finite(metrics.get("kurtosis")) if _finite(metrics.get("kurtosis")) is not None else 3.0,
        )
        out_metrics["dsr"] = dsr_res
        if dsr_res.get("status") == "OK" and dsr_res.get("dsr") is not None:
            dsr_prob = float(dsr_res["dsr"])
    else:
        out_metrics["dsr"] = {"status": "UNAVAILABLE", "dsr": None, "passed": False}

    seven = evaluate_seven_gates(
        net_sharpe=sharpe,
        sharpe_ci_low=_finite(metrics.get("sharpeCiLow")),
        first_half_sharpe=_finite(metrics.get("firstHalfSharpe")),
        second_half_sharpe=_finite(metrics.get("secondHalfSharpe")),
        sharpe_3x_cost=_finite(metrics.get("cost3xSharpe")),
        neighbour_sharpes=metrics.get("neighbourSharpes"),
        alpha_t_stat=_finite(metrics.get("alphaTStat", metrics.get("tStat"))),
        dsr_result=dsr_res,
    )
    out_metrics["sevenGates"] = seven

    if criteria is not None:
        if criteria.minDsr is not None:
            if dsr_prob is None:
                findings.append({"code": "RIGOR_DSR_UNAVAILABLE", "message": "DSR required but nObs/sharpe unavailable"})
            elif dsr_prob < criteria.minDsr:
                findings.append(
                    {
                        "code": "RIGOR_LOW_DSR",
                        "message": f"DSR {dsr_prob:.3f} < required minDsr {criteria.minDsr:.3f} (nTrials={n_trials})",
                    }
                )
        pbo = _finite(metrics.get("pbo"))
        if criteria.maxPbo is not None:
            if metrics.get("pbo") is not None and pbo is None:
                findings.append({"code": "RIGOR_INVALID_PBO", "message": "PBO metric is non-finite or invalid"})
            elif pbo is not None and pbo > criteria.maxPbo:
                findings.append(
                    {"code": "RIGOR_HIGH_PBO", "message": f"PBO {pbo:.3f} > maxPbo {criteria.maxPbo:.3f}"}
                )
        turnover = _finite(metrics.get("averageTurnover", metrics.get("turnover")))
        if criteria.maxTurnover is not None:
            if metrics.get("averageTurnover", metrics.get("turnover")) is not None and turnover is None:
                findings.append({"code": "RIGOR_INVALID_TURNOVER", "message": "turnover metric is non-finite or invalid"})
            elif turnover is not None and turnover > criteria.maxTurnover:
                findings.append(
                    {
                        "code": "RIGOR_HIGH_TURNOVER",
                        "message": f"turnover {turnover:.3f} > maxTurnover {criteria.maxTurnover:.3f}",
                    }
                )
        primary_val = _finite(metrics.get(criteria.primaryMetric))
        parent_val = _finite(parent_primary_value)
        if parent_val is not None and primary_val is not None:
            delta = (
                primary_val - parent_val
                if criteria.direction == "higher"
                else parent_val - primary_val
            )
            out_metrics["deltaVsParent"] = round(delta, 6)
            if delta < criteria.minDeltaVsParent:
                findings.append(
                    {
                        "code": "RIGOR_BELOW_PARENT_BAR",
                        "message": f"delta {delta:.4f} < minDeltaVsParent {criteria.minDeltaVsParent:.4f}",
                    }
                )

    if findings:
        return StageOutcome(
            stage="rigor",
            status="FAILED",
            findings=findings,
            metrics=out_metrics,
            hint="; ".join(f["message"] for f in findings[:3]),
        )
    return StageOutcome(stage="rigor", status="PASSED", metrics=out_metrics)


def evaluate_staged(
    source: str,
    *,
    criteria: Optional[FalsificationCriteria] = None,
    factor_panel: Any = None,
    forward_panel: Any = None,
    backtest_runner: Optional[Callable[[], dict[str, Any]]] = None,
    backtest_metrics: Optional[dict[str, Any]] = None,
    parent_primary_value: Optional[float] = None,
    tracker: Optional[ProgressTracker] = None,
) -> StagedEvalResult:
    """Run Stages 1–4 with early exit and optional stuck-loop guard."""
    stages: list[StageOutcome] = []
    digest = _code_hash(source)

    def _finish_fail(outcome: StageOutcome, short_circuited: bool) -> StagedEvalResult:
        code = (outcome.findings[0].get("code") if outcome.findings else None) or f"{outcome.stage.upper()}_FAILED"
        sig = f"{outcome.stage}:{code}"
        stuck_reason: Optional[str] = None
        if tracker is not None:
            if tracker.identical_repeats(tool="evolve_eval", args={"code": digest}, signature=sig) >= tracker.max_identical:
                stuck_reason = f"identical candidate ({digest[:8]}) already failed with {sig}; modify code before retrying"
            tracker.note_failure(tool="evolve_eval", args={"code": digest}, signature=sig, blocker=outcome.hint or sig)
            if stuck_reason is None:
                stuck_reason = tracker.stuck()
        return StagedEvalResult(
            passed=False,
            failedStage=outcome.stage,
            shortCircuited=short_circuited,
            stages=stages,
            failureSignature=sig,
            stuckReason=stuck_reason,
            nextDebugHint=outcome.hint,
        )

    # Stage 1: Lint
    req_zero_la = True if criteria is None else criteria.requireZeroLookahead
    s1 = run_stage_lint(source, require_zero_lookahead=req_zero_la)
    stages.append(s1)
    if s1.status == "FAILED":
        return _finish_fail(s1, short_circuited=True)

    # Stage 2: Smoke
    s2 = run_stage_smoke(factor_panel, forward_panel)
    stages.append(s2)
    if s2.status == "FAILED":
        return _finish_fail(s2, short_circuited=True)

    # Stage 3: Backtest
    s3 = run_stage_backtest(backtest_runner=backtest_runner, backtest_metrics=backtest_metrics)
    stages.append(s3)
    if s3.status == "FAILED":
        return _finish_fail(s3, short_circuited=True)

    # Stage 4: Rigor
    s4 = run_stage_rigor(s3.metrics, criteria=criteria, parent_primary_value=parent_primary_value)
    stages.append(s4)
    if s4.status == "FAILED":
        return _finish_fail(s4, short_circuited=False)

    if tracker is not None:
        tracker.note_success()
    return StagedEvalResult(passed=True, failedStage=None, shortCircuited=False, stages=stages)


__all__ = [
    "DEFAULT_MAX_INNER_LOOPS",
    "MAX_INNER_LOOPS",
    "MIN_INNER_LOOPS",
    "StageOutcome",
    "StagedEvalResult",
    "evaluate_staged",
    "run_stage_backtest",
    "run_stage_lint",
    "run_stage_rigor",
    "run_stage_smoke",
]
