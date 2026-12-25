"""Stage 5 (Break) — Unified adversarial Break Suite.

Composes BlackEclipse's existing deterministic risk & falsification checks
(`risk_xray.py`, `falsifier.py`, 2x cost stress, lookahead flags) into one
structured `BreakReport` with exact, severity-ordered `breakCodes` that feed
Stage 6 (`improver.py`).
"""

from __future__ import annotations

import math
from typing import Any, Optional

from ...research.falsifier import run_falsifier
from ..risk_xray import build_risk_xray


def run_break_suite(
    *,
    experiment: dict[str, Any],
    artifact: Optional[dict[str, Any]] = None,
    persona: str = "quant",
    cost_stress_2x_sharpe: Optional[float] = None,
    lookahead_issues: Optional[list[dict[str, Any]]] = None,
    conflicts: Optional[list[dict[str, Any]]] = None,
    strict_bench: Optional[dict[str, Any]] = None,
    min_trades: int = 30,
) -> dict[str, Any]:
    """Run all deterministic break checks and return structured `breakCodes`."""
    art = artifact or {}
    warnings = list(experiment.get("warnings") or art.get("warnings") or [])
    metrics = experiment.get("metrics") or art.get("metrics") or {}

    if lookahead_issues:
        warnings.append({
            "code": "LOOKAHEAD_RISK",
            "message": f"{len(lookahead_issues)} lookahead/leakage issue(s) flagged by lookahead_lint.",
        })

    xray = build_risk_xray(experiment, art)
    falsifier = run_falsifier(
        persona=persona,
        metrics=metrics,
        warnings=warnings,
        conflicts=conflicts,
        risk_xray=xray,
        strict_bench=strict_bench,
        min_trades=min_trades,
    )

    findings = list(falsifier["findings"])
    triggers = list(falsifier["invalidationTriggers"])

    # 2x cost-stress check (from research_loop convention; non-finite never silently passes)
    if cost_stress_2x_sharpe is not None:
        val = float(cost_stress_2x_sharpe)
        if not math.isfinite(val) or val <= 0.0:
            findings.append({
                "code": "COST_STRESS_FAIL",
                "severity": "high",
                "message": (
                    "2x cost-stress Sharpe is non-finite (UNAVAILABLE)."
                    if not math.isfinite(val)
                    else f"Strategy Sharpe turned non-positive ({val:.3f}) under 2x cost stress."
                ),
                "persona": persona,
            })
            triggers.append({"kind": "cost_stress", "metric": "sharpe_2x_cost", "threshold": 0.0})

    severity_rank = {"high": 0, "medium": 1, "low": 2}
    findings.sort(key=lambda f: severity_rank.get(str(f.get("severity")), 3))

    break_codes: list[str] = []
    for f in findings:
        code = str(f.get("code") or "")
        if code and code not in break_codes and f.get("severity") in ("high", "medium"):
            break_codes.append(code)

    passed = len(break_codes) == 0
    has_high = any(f.get("severity") == "high" for f in findings)
    has_med = any(f.get("severity") == "medium" for f in findings)
    verdict = "PASS" if passed else ("CHALLENGED" if has_high else ("CAUTION" if has_med else "PASS"))
    return {
        "schemaVersion": "break-report-1",
        "passed": passed,
        "verdict": verdict,
        "breakCodes": break_codes,
        "findings": findings,
        "riskXray": xray,
        "invalidationTriggers": triggers,
    }


__all__ = ["run_break_suite"]
