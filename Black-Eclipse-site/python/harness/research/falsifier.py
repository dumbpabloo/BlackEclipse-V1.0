"""Deterministic Adversarial Falsifier — operationalizes Falsification Over Confirmation.

Inspects structured research evidence, quant metrics, warnings, and source
conflicts for a given persona (`investor`, `quant`, `data_scientist`) and emits:
  * concrete `findings` trying to break the thesis, and
  * structured `invalidationTriggers` ready to persist in `hypotheses/registry.py`.

Zero LLM calls and zero fabrication: every finding cites a threshold or missing
artifact directly observed in the inputs.
"""

from __future__ import annotations

from typing import Any, Optional

PERSONAS: tuple[str, ...] = ("investor", "quant", "data_scientist")


def _finding(code: str, severity: str, message: str, persona: str) -> dict[str, Any]:
    return {"code": code, "severity": severity, "message": message, "persona": persona}


def run_falsifier(
    *,
    persona: str = "investor",
    metrics: Optional[dict[str, Any]] = None,
    warnings: Optional[list[dict[str, Any]]] = None,
    conflicts: Optional[list[dict[str, Any]]] = None,
    risk_xray: Optional[dict[str, Any]] = None,
    strict_bench: Optional[dict[str, Any]] = None,
    min_trades: int = 30,
) -> dict[str, Any]:
    """Run deterministic falsification checks and emit invalidation triggers."""
    chosen = str(persona or "investor").strip().lower()
    if chosen not in PERSONAS:
        chosen = "investor"
    m = metrics or {}
    w = warnings or []
    c = conflicts or []
    findings: list[dict[str, Any]] = []
    triggers: list[dict[str, Any]] = []

    # Shared evidence-integrity checks
    if c:
        findings.append(_finding(
            "SOURCE_CONFLICT", "high",
            f"{len(c)} unresolved cross-source conflict(s) detected; verify against a primary filing.",
            chosen,
        ))
        triggers.append({"kind": "conflict_resolution", "condition": "unresolved_conflicts == 0"})

    seen_codes: set[str] = set()
    for item in w:
        code = str((item or {}).get("code") or "").upper()
        if code in ("LOOKAHEAD_RISK", "IS_OOS_DIVERGENCE", "MULTIPLE_TESTING", "HIGH_PROB_LOSS"):
            if code not in seen_codes:
                seen_codes.add(code)
                findings.append(_finding(
                    code, "high",
                    str((item or {}).get("message") or f"warning flagged: {code}"),
                    chosen,
                ))

    # Also honor overfitting flags attached via Risk X-Ray (deduplicated).
    xray_flags = (
        ((risk_xray or {}).get("sections") or {})
        .get("overfittingChecks", {})
        .get("flags")
        or []
    )
    for flag in xray_flags:
        if not isinstance(flag, dict):
            continue
        code = str(flag.get("code") or "").upper()
        if code and code not in seen_codes:
            seen_codes.add(code)
            findings.append(_finding(
                code, "high",
                str(flag.get("message") or f"Risk X-Ray flagged: {code}"),
                chosen,
            ))

    # Quant / strategy checks
    trade_count = m.get("trade_count")
    if isinstance(trade_count, (int, float)) and trade_count < min_trades:
        findings.append(_finding(
            "SMALL_SAMPLE", "medium",
            f"Only {int(trade_count)} trade(s) observed (< {min_trades}); edge may be noise.",
            "quant",
        ))
    max_dd = m.get("max_drawdown")
    if isinstance(max_dd, (int, float)):
        # QuantExperiment stores max_drawdown as percentage points (e.g. -16.69 = -16.69%),
        # while some callers pass decimals (e.g. -0.25 = -25%). Normalize to percentage points.
        dd_raw = float(max_dd)
        dd_is_pct_points = abs(dd_raw) > 1.0
        dd_pct = dd_raw if dd_is_pct_points else dd_raw * 100.0
        if dd_pct < -20.0:
            findings.append(_finding(
                "DEEP_DRAWDOWN", "high",
                f"Max drawdown {dd_pct:.2f}% breaches -20.00% risk threshold.",
                "quant",
            ))
    sharpe = m.get("sharpe")
    if isinstance(sharpe, (int, float)):
        triggers.append({"kind": "metric_floor", "metric": "oos_sharpe", "threshold": round(max(0.5, sharpe * 0.5), 3)})
    if isinstance(max_dd, (int, float)):
        dd_raw = float(max_dd)
        if abs(dd_raw) > 1.0:
            triggers.append({"kind": "metric_floor", "metric": "max_drawdown", "threshold": round(min(-15.0, dd_raw * 1.25), 2)})
        else:
            triggers.append({"kind": "metric_floor", "metric": "max_drawdown", "threshold": round(min(-0.15, dd_raw * 1.25), 4)})

    # Data scientist checks (strict_bench random control & OOS decay)
    if isinstance(strict_bench, dict):
        if strict_bench.get("beatsControl") is False:
            findings.append(_finding(
                "FAILS_RANDOM_CONTROL", "high",
                "Out-of-sample IC did not beat the row-permuted random control.",
                "data_scientist",
            ))
        decay = strict_bench.get("oosDecay")
        if isinstance(decay, (int, float)) and abs(decay) > 0.03:
            findings.append(_finding(
                "IC_DECAY", "medium",
                f"Train-to-test IC decay of {decay:.4f} signals potential overfitting.",
                "data_scientist",
            ))
        triggers.append({"kind": "signal_check", "metric": "beatsControl", "threshold": True})

    # Risk X-Ray unavailability disclosure
    if isinstance(risk_xray, dict) and risk_xray.get("unavailableSections"):
        missing = ", ".join(risk_xray["unavailableSections"])
        findings.append(_finding(
            "MISSING_RISK_EVIDENCE", "low",
            f"Risk X-Ray sections UNAVAILABLE: {missing}.",
            chosen,
        ))

    if chosen == "investor" and not triggers:
        triggers.append({"kind": "catalyst_review", "condition": "re-verify thesis at next earnings or filing"})

    counts = {
        "high": sum(1 for f in findings if f["severity"] == "high"),
        "medium": sum(1 for f in findings if f["severity"] == "medium"),
        "low": sum(1 for f in findings if f["severity"] == "low"),
    }
    verdict = "CHALLENGED" if counts["high"] > 0 else ("CAUTION" if counts["medium"] > 0 else "PASS_WITH_DISCLOSURES")
    return {
        "schemaVersion": "falsifier-1",
        "persona": chosen,
        "verdict": verdict,
        "severityCounts": counts,
        "findings": findings,
        "invalidationTriggers": triggers,
    }


__all__ = ["PERSONAS", "run_falsifier"]
