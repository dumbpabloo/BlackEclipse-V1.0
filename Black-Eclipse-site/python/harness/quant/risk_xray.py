"""Risk X-Ray — one honest, consolidated risk diagnostic over a stored artifact.

Composes numbers already computed by the deterministic quant engine (metrics,
drawdowns, walk-forward divergence, Monte Carlo distribution, regime
attribution, and multiple-testing/trial warnings). It never fabricates or
re-invents metrics: any section lacking input data reports
``status: "UNAVAILABLE"`` with an explicit reason.
"""

from __future__ import annotations

from typing import Any, Optional


def _unavailable(reason: str) -> dict[str, Any]:
    return {"status": "UNAVAILABLE", "reason": reason}


def _first_present(mapping: dict[str, Any], *keys: str) -> Any:
    """Return the first key whose value is not None (preserves 0.0 / False)."""
    for key in keys:
        val = mapping.get(key)
        if val is not None:
            return val
    return None


def _drawdown_section(artifact: dict[str, Any], metrics: dict[str, Any]) -> dict[str, Any]:
    max_dd = metrics.get("max_drawdown")
    ulcer = metrics.get("ulcer_index")
    calmar = metrics.get("calmar")
    curve = artifact.get("drawdownCurve") or []
    worst_point: Optional[dict[str, Any]] = None
    if curve:
        try:
            worst = min(curve, key=lambda p: float(p.get("drawdown", 0.0)))
            worst_point = {"ts": worst.get("ts"), "drawdown": worst.get("drawdown")}
        except (TypeError, ValueError):
            worst_point = None
    if max_dd is None and not worst_point:
        return _unavailable("no drawdown metrics or drawdownCurve stored in artifact")
    return {
        "status": "AVAILABLE",
        "maxDrawdown": max_dd,
        "ulcerIndex": ulcer,
        "calmar": calmar,
        "worstPoint": worst_point,
        "curvePoints": len(curve),
    }


def _tail_section(metrics: dict[str, Any], monte_carlo: Optional[dict[str, Any]]) -> dict[str, Any]:
    var_95 = _first_present(metrics, "var_95", "var95")
    cvar_95 = _first_present(metrics, "cvar_95", "cvar95", "expected_shortfall")
    mc = monte_carlo or {}
    mc_prob_loss = _first_present(mc, "probabilityOfLoss", "prob_loss")
    mc_p05 = _first_present(mc, "p05", "percentile5")
    mc_p95 = _first_present(mc, "p95", "percentile95")
    if all(v is None for v in (var_95, cvar_95, mc_prob_loss, mc_p05, mc_p95)):
        return _unavailable("no tail-risk metrics or Monte Carlo distribution supplied")
    return {
        "status": "AVAILABLE",
        "var95": var_95,
        "cvar95": cvar_95,
        "monteCarlo": {
            "probabilityOfLoss": mc_prob_loss,
            "p05": mc_p05,
            "p95": mc_p95,
            "trials": _first_present(mc, "trials", "iterations"),
        } if mc else _unavailable("Monte Carlo not attached to this artifact"),
    }


def _walkforward_section(artifact: dict[str, Any]) -> dict[str, Any]:
    payload = artifact.get("payload") or {}
    windows = payload.get("windows") or artifact.get("windows") or []
    divergence = payload.get("divergence") or artifact.get("divergence")
    if not windows and not divergence:
        return _unavailable("artifact is not a walk-forward run")
    return {
        "status": "AVAILABLE",
        "windows": len(windows),
        "windowsWithOos": sum(1 for w in windows if w.get("oosAvailable", True)),
        "inSampleAggregate": payload.get("inSampleAggregate"),
        "outOfSampleAggregate": payload.get("outOfSampleAggregate"),
        "divergence": divergence,
    }


def _regime_section(regimes: Optional[dict[str, Any]]) -> dict[str, Any]:
    buckets = (regimes or {}).get("regimes") or {}
    if not buckets:
        return _unavailable("no regime attribution attached to this artifact")
    summary = {
        str(name): {
            "netPnl": data.get("netPnl"),
            "tradeCount": data.get("tradeCount"),
            "winRate": data.get("winRate"),
            "sharePct": data.get("sharePct"),
        }
        for name, data in buckets.items()
        if isinstance(data, dict)
    }
    return {"status": "AVAILABLE", "regimes": summary}


def _overfitting_section(warnings: list[dict[str, Any]], metrics: dict[str, Any]) -> dict[str, Any]:
    flagged_codes = {
        "LOOKAHEAD_RISK",
        "IS_OOS_DIVERGENCE",
        "LOW_TRADE_COUNT",
        "MULTIPLE_TESTING",
        "HIGH_PROB_LOSS",
        "CONCENTRATION_RISK",
    }
    hits = [
        {"code": w.get("code"), "message": w.get("message")}
        for w in warnings
        if isinstance(w, dict) and str(w.get("code") or "").upper() in flagged_codes
    ]
    dsr = _first_present(metrics, "deflated_sharpe", "deflatedSharpe")
    return {
        "status": "AVAILABLE",
        "deflatedSharpe": dsr,
        "tradeCount": metrics.get("trade_count"),
        "flagCount": len(hits),
        "flags": hits,
    }


def build_risk_xray(
    experiment: dict[str, Any],
    artifact: dict[str, Any],
    *,
    monte_carlo: Optional[dict[str, Any]] = None,
    regimes: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Assemble a Risk X-Ray diagnostic dict from stored experiment outputs."""
    metrics = experiment.get("metrics") or artifact.get("metrics") or {}
    warnings = list(experiment.get("warnings") or artifact.get("warnings") or [])
    mc = monte_carlo or artifact.get("monteCarlo") or (artifact.get("payload") or {}).get("monteCarlo")
    reg = regimes or artifact.get("regimes") or (artifact.get("payload") or {}).get("regimes")

    sections = {
        "drawdown": _drawdown_section(artifact, metrics),
        "tailRisk": _tail_section(metrics, mc if isinstance(mc, dict) else None),
        "walkForward": _walkforward_section(artifact),
        "regimeAttribution": _regime_section(reg if isinstance(reg, dict) else None),
        "overfittingChecks": _overfitting_section(warnings, metrics),
    }
    available = [k for k, v in sections.items() if v.get("status") == "AVAILABLE"]
    unavailable = [k for k, v in sections.items() if v.get("status") != "AVAILABLE"]

    return {
        "schemaVersion": "risk-xray-1",
        "experimentId": experiment.get("id"),
        "strategyId": experiment.get("strategyId"),
        "strategyVersion": experiment.get("strategyVersion"),
        "kind": experiment.get("kind"),
        "availableSections": available,
        "unavailableSections": unavailable,
        "sections": sections,
        "disclaimer": (
            "Diagnostic over stored historical outputs, not investment advice. "
            "Missing sections are reported UNAVAILABLE rather than estimated."
        ),
    }


def render_risk_xray_markdown(xray: dict[str, Any]) -> str:
    """Render a compact Markdown summary of a Risk X-Ray report."""
    lines = [
        f"# Risk X-Ray: `{xray.get('experimentId') or 'unknown'}`",
        "",
        f"Strategy: `{xray.get('strategyId')}@{xray.get('strategyVersion')}` · "
        f"Kind: `{xray.get('kind')}`",
        "",
    ]
    for name, sec in (xray.get("sections") or {}).items():
        status = sec.get("status", "UNAVAILABLE")
        lines.append(f"## {name} (`{status}`)")
        if status != "AVAILABLE":
            lines.append(f"- UNAVAILABLE: {sec.get('reason', 'missing input')}")
        else:
            for k, v in sec.items():
                if k == "status":
                    continue
                lines.append(f"- **{k}**: `{v}`")
        lines.append("")
    lines.append(f"> {xray.get('disclaimer', '')}")
    return "\n".join(lines)


__all__ = ["build_risk_xray", "render_risk_xray_markdown"]
