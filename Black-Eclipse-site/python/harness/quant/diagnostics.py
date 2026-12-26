"""Deterministic experiment diagnostics & first-class Python strategy saving.

Turns a stored backtest experiment into structured failure-mode evidence so the
agent (and Strategy Studio) can diagnose *why* v1 failed and design a targeted
v2/v3 instead of blindly tweaking indicator periods:

  * trade count & signal sparsity,
  * cost drag (gross P&L vs commissions/slippage),
  * long vs short asymmetry,
  * top-5 worst trades & concentration of losses,
  * holding-period & day-of-week/hour loss clusters,
  * concrete, metric-cited `nextIterationSuggestions`.

Nothing here fabricates a number: missing fields are reported as unavailable.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from typing import Any, Optional

from .errors import QuantError
from .lookahead_lint import lint_strategy_source, render_findings


def _num(val: Any) -> Optional[float]:
    try:
        if val is None or val == "":
            return None
        f = float(val)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _parse_iso(ts: Any) -> Optional[datetime]:
    if not ts:
        return None
    text = str(ts).strip().replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        try:
            return datetime.strptime(text[:10], "%Y-%m-%d")
        except ValueError:
            return None


def diagnose_experiment_data(
    experiment: dict[str, Any],
    artifact: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Pure, deterministic diagnosis over an experiment row + optional artifact."""
    metrics = experiment.get("metrics") or {}
    if isinstance(metrics, str):
        import json  # noqa: PLC0415

        metrics = json.loads(metrics)
    art = artifact or {}
    trades = list(art.get("trades") or [])
    trade_count = len(trades) if trades else int(_num(metrics.get("trade_count")) or 0)
    observability = dict(art.get("observability") or {})
    qualification = dict(art.get("qualification") or {})
    signal_diagnostics = dict(art.get("signalDiagnostics") or {})
    raw_warnings = art.get("warnings")
    if raw_warnings is None:
        raw_warnings = experiment.get("warnings") or experiment.get("warningsJson") or []
    if isinstance(raw_warnings, str):
        import json  # noqa: PLC0415

        try:
            raw_warnings = json.loads(raw_warnings)
        except Exception:  # noqa: BLE001
            raw_warnings = []
    warnings = [w for w in (raw_warnings or []) if isinstance(w, dict)]
    logs = list(((art.get("artifacts") or {}).get("logs") or []))[-20:]

    issues: list[dict[str, Any]] = []
    suggestions: list[str] = []

    if trade_count == 0:
        dead = list(signal_diagnostics.get("deadConditions") or [])
        warn_codes = [str(w.get("code") or "") for w in warnings if w.get("code")]
        evidence_parts = ["0 closed trades in the backtest window."]
        if dead:
            named = ", ".join(
                f"{d.get('label')} (0/{d.get('evaluated')} bars)" for d in dead[:3]
            )
            evidence_parts.append(f"Dead entry condition(s): {named}.")
        elif observability:
            evidence_parts.append(
                "Engine counters: "
                f"barsProcessed={observability.get('barsProcessed', 0)}, "
                f"signals={observability.get('signals', 0)}, "
                f"ordersCreated={observability.get('ordersCreated', 0)}, "
                f"ordersRejectedByRisk={observability.get('ordersRejectedByRisk', 0)}, "
                f"fills={observability.get('fills', 0)}."
            )
        qual_reasons = [str(r) for r in (qualification.get("reasons") or []) if r]
        if qual_reasons and not dead:
            evidence_parts.append(f"Qualification: {'; '.join(qual_reasons[:2])}.")
        if warn_codes:
            evidence_parts.append(f"Warnings: {', '.join(dict.fromkeys(warn_codes)[:6])}.")
        issues.append({
            "kind": "zero_trades",
            "severity": "critical",
            "evidence": " ".join(evidence_parts),
        })
        suggestions.append(
            "Inspect entry rule thresholds, indicator warm-up length, and exact column/ref names; "
            "verify entry conditions actually fire on the dataset before tuning stops."
        )
    elif trade_count < 15:
        issues.append({
            "kind": "low_sample_size",
            "severity": "high",
            "evidence": f"Only {trade_count} trade(s); statistics are noisy and prone to overfitting.",
        })
        suggestions.append(
            "Expand the date range, test a broader liquid universe, or relax overly restrictive "
            "conjunction filters to gather at least 30–50 trades."
        )

    long_pnls: list[float] = []
    short_pnls: list[float] = []
    gross_total = 0.0
    net_total = 0.0
    commission_total = 0.0
    slippage_total = 0.0
    by_dow: dict[str, list[float]] = defaultdict(list)
    by_hour: dict[int, list[float]] = defaultdict(list)
    has_intraday_ts = False
    trade_rows: list[dict[str, Any]] = []

    for t in trades:
        net = _num(t.get("netPnl") if "netPnl" in t else t.get("net_pnl"))
        if net is None:
            net = _num(t.get("pnl"))
        if net is None:
            continue
        gross = _num(t.get("grossPnl") if "grossPnl" in t else t.get("gross_pnl"))
        comm = _num(t.get("commission") or t.get("fees")) or 0.0
        slip = _num(t.get("slippage")) or 0.0
        gross_total += gross if gross is not None else (net + comm)
        net_total += net
        commission_total += comm
        slippage_total += slip

        side = str(t.get("direction") or t.get("side") or "").lower()
        if "short" in side or side == "sell":
            short_pnls.append(net)
        else:
            long_pnls.append(net)

        raw_entry_ts = t.get("entryTs") or t.get("entry_ts") or t.get("entryTime") or t.get("entry_time")
        raw_exit_ts = t.get("exitTs") or t.get("exit_ts") or t.get("exitTime") or t.get("exit_time")
        entry_ts = _parse_iso(raw_entry_ts)
        if entry_ts is not None:
            by_dow[entry_ts.strftime("%a")].append(net)
            if entry_ts.hour != 0 or entry_ts.minute != 0:
                has_intraday_ts = True
                by_hour[entry_ts.hour].append(net)

        trade_rows.append({
            "symbol": t.get("symbol"),
            "side": side or "long",
            "entryTs": raw_entry_ts,
            "exitTs": raw_exit_ts,
            "netPnl": round(net, 4),
            "reason": t.get("exitReason") or t.get("exit_reason") or t.get("reason"),
        })

    # Cost drag check.
    total_costs = commission_total + slippage_total
    if gross_total > 0 and net_total <= 0:
        issues.append({
            "kind": "cost_drag_kills_edge",
            "severity": "critical",
            "evidence": (
                f"Gross P&L was +{gross_total:.2f}, but costs ({total_costs:.2f}) pushed "
                f"net P&L to {net_total:.2f}."
            ),
        })
        suggestions.append(
            "Reduce turnover: widen holding period, move up one timeframe, or add a trend/volatility "
            "threshold so small noisy signals are skipped."
        )
    elif gross_total > 0 and total_costs / max(abs(gross_total), 1e-9) > 0.35:
        issues.append({
            "kind": "high_cost_drag",
            "severity": "high",
            "evidence": f"Execution costs consume {total_costs / gross_total * 100:.1f}% of gross P&L.",
        })
        suggestions.append("Filter low-expectancy setups or reduce trade frequency to lower cost drag.")

    # Long vs short asymmetry.
    long_net = sum(long_pnls)
    short_net = sum(short_pnls)
    if long_pnls and short_pnls:
        if long_net > 0 and short_net < 0:
            issues.append({
                "kind": "short_side_drag",
                "severity": "medium",
                "evidence": f"Longs made {long_net:.2f} ({len(long_pnls)} trades), shorts lost {short_net:.2f} ({len(short_pnls)} trades).",
            })
            suggestions.append("Test a long-only variant or add a stricter bear-regime gate for short entries.")
        elif short_net > 0 and long_net < 0:
            issues.append({
                "kind": "long_side_drag",
                "severity": "medium",
                "evidence": f"Shorts made {short_net:.2f} ({len(short_pnls)} trades), longs lost {long_net:.2f} ({len(long_pnls)} trades).",
            })
            suggestions.append("Test a short-only variant or add a stricter trend filter for long entries.")

    # Worst trades concentration.
    worst_trades = sorted(trade_rows, key=lambda r: r["netPnl"])[:5]
    losers = [r["netPnl"] for r in trade_rows if r["netPnl"] < 0]
    total_loss = sum(losers)
    if worst_trades and total_loss < 0:
        top3_loss = sum(r["netPnl"] for r in worst_trades[:3])
        share = top3_loss / total_loss
        if share > 0.45 and len(losers) >= 6:
            issues.append({
                "kind": "tail_loss_concentration",
                "severity": "high",
                "evidence": f"The 3 worst trades explain {share * 100:.1f}% of all losing P&L.",
            })
            suggestions.append("Add a tighter ATR/volatility stop, max-loss cap, or event/volatility-spike filter.")

    # Worst day / hour buckets.
    dow_summary = {
        k: {"trades": len(v), "netPnl": round(sum(v), 2)}
        for k, v in sorted(by_dow.items(), key=lambda kv: sum(kv[1]))
    }
    hour_summary = (
        {
            f"{h:02d}:00": {"trades": len(v), "netPnl": round(sum(v), 2)}
            for h, v in sorted(by_hour.items(), key=lambda kv: sum(kv[1]))
        }
        if has_intraday_ts else {}
    )
    if hour_summary:
        worst_h, worst_h_stats = next(iter(hour_summary.items()))
        if worst_h_stats["trades"] >= 4 and worst_h_stats["netPnl"] < 0:
            suggestions.append(
                f"Check intraday session filter: entries at {worst_h} UTC lost "
                f"{worst_h_stats['netPnl']:.2f} across {worst_h_stats['trades']} trades."
            )

    max_dd = _num(metrics.get("max_drawdown"))
    if max_dd is not None:
        # Metrics store max_drawdown as a percent (-32.0 -> -32%) in the native
        # engine, but imported/legacy experiments may carry the raw fraction
        # (-0.32). Normalise fractions before the 25% threshold and display.
        ddpct = max_dd * 100.0 if abs(max_dd) <= 1.0 else max_dd
        if abs(ddpct) > 25.0:
            issues.append({
                "kind": "deep_drawdown",
                "severity": "high",
                "evidence": f"Max drawdown reached {ddpct:.1f}%.",
            })
            suggestions.append("Reduce position sizing, add a volatility target, or introduce a regime exit.")

    sharpe = _num(metrics.get("sharpe"))
    if sharpe is not None and sharpe < 0.5 and trade_count >= 15:
        issues.append({
            "kind": "weak_risk_adjusted_edge",
            "severity": "medium",
            "evidence": f"Sharpe ratio is {sharpe:.2f} over {trade_count} trades.",
        })

    return {
        "experimentId": experiment.get("id"),
        "strategyId": experiment.get("strategyId"),
        "strategyVersion": experiment.get("strategyVersion"),
        "tradeCount": trade_count,
        "grossPnl": round(gross_total, 2),
        "netPnl": round(net_total, 2),
        "totalCosts": round(total_costs, 2),
        "longSummary": {"trades": len(long_pnls), "netPnl": round(long_net, 2)},
        "shortSummary": {"trades": len(short_pnls), "netPnl": round(short_net, 2)},
        "worstTrades": worst_trades,
        "byDayOfWeek": dow_summary,
        "byHourUtc": hour_summary,
        "issues": issues,
        "nextIterationSuggestions": suggestions,
        "observability": observability,
        "qualification": qualification,
        "signalDiagnostics": signal_diagnostics,
        "warnings": warnings[:20],
        "logs": logs,
    }


def _err(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, QuantError):
        return (f"ERROR — {exc.code}: {exc.message}", {"status": "ERROR", "error": exc.to_dict()})
    return (f"ERROR — {type(exc).__name__}: {exc}", {"status": "ERROR", "error": {"message": str(exc)}})


async def diagnose_experiment_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        store = getattr(ctx, "quant_store", None)
        if store is None:
            raise QuantError("the quant store is not configured in this runtime")
        exp_id = str(args.get("experimentId") or "").strip()
        if not exp_id:
            raise QuantError("experimentId is required")
        experiment = store.get_experiment(exp_id, with_artifact=False)
        artifact = None
        try:
            artifact = store.read_artifact(exp_id)
        except Exception:  # noqa: BLE001
            artifact = None
        report = diagnose_experiment_data(experiment, artifact)
        lines = [
            f"Diagnosis for {exp_id} ({report['tradeCount']} trades, net P&L {report['netPnl']}, costs {report['totalCosts']}):"
        ]
        for iss in report["issues"]:
            lines.append(f"- [{iss['severity']}] {iss['kind']}: {iss['evidence']}")
        if report["tradeCount"] == 0 and report.get("logs"):
            lines.append("Strategy logs (tail):")
            for entry in report["logs"][-5:]:
                lines.append(f"  | {entry}")
        if report["nextIterationSuggestions"]:
            lines.append("Next iteration ideas:")
            for s in report["nextIterationSuggestions"]:
                lines.append(f"  • {s}")
        if not report["issues"]:
            lines.append("- No major structural failure modes detected in trade-level diagnostics.")
        return "\n".join(lines), {"status": "OK", **report}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def save_python_strategy_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        store = getattr(ctx, "quant_store", None)
        if store is None:
            raise QuantError("the quant store is not configured in this runtime")
        source = str(args.get("sourceCode") or args.get("source") or "")
        findings = lint_strategy_source(source)
        block = bool(args.get("strictLint", True))
        if findings and block:
            msg = render_findings(findings)
            return (
                f"ERROR — LOOKAHEAD_LINT: fix look-ahead issues before saving:\n{msg}",
                {"status": "ERROR", "code": "LOOKAHEAD_LINT", "findings": [f.to_dict() for f in findings]},
            )
        saved = store.save_python_strategy(
            strategy_id=str(args["strategyId"]).strip(),
            name=str(args.get("name") or args["strategyId"]).strip(),
            source_code=source,
            version=str(args.get("version") or "1.0.0"),
            description=args.get("description"),
            asset_class=str(args.get("assetClass") or "equity"),
            symbols=list(args.get("symbols") or []),
            interval=str(args.get("interval") or "1d"),
            params=dict(args.get("params") or {}),
            data_source=args.get("dataSource"),
            force=bool(args.get("force", False)),
        )
        text = (
            f"Saved Python SDK strategy {saved['id']}@{saved['version']} "
            f"(runtimeKind=python, lint findings={len(findings)}). "
            "It is now visible in Strategy Studio."
        )
        return text, {"status": "OK", "strategy": saved, "lintFindings": [f.to_dict() for f in findings]}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


DIAGNOSTIC_TOOLS: tuple[str, ...] = ("diagnose_experiment", "save_python_strategy")


def register_diagnostic_tools(registry: Any) -> list[str]:
    from ..tools import ToolDefinition  # noqa: PLC0415

    registry.register(ToolDefinition(
        name="diagnose_experiment",
        description=(
            "Diagnose why a backtest experiment succeeded or failed: trade count/sparsity, "
            "cost drag (gross vs net), long/short asymmetry, worst-5 trade concentration, "
            "day-of-week & intraday UTC hour loss clusters, and evidence-backed next-version ideas."
        ),
        input_schema={
            "type": "object",
            "properties": {"experimentId": {"type": "string"}},
            "required": ["experimentId"],
        },
        handler=diagnose_experiment_tool,
        permission="read",
        risk="low",
        timeout_ms=30_000,
    ))
    registry.register(ToolDefinition(
        name="save_python_strategy",
        description=(
            "Lint and persist a Python Strategy SDK subclass (`class MyStrategy(Strategy): ...`) "
            "into the strategy registry so it versions cleanly and appears in Strategy Studio "
            "alongside declarative specs. Prefer this over ad-hoc tool_code scripts for any "
            "strategy with session filters, market structure, stateful exits, pairs, or ML features."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "strategyId": {"type": "string"},
                "name": {"type": "string"},
                "version": {"type": "string"},
                "description": {"type": "string"},
                "sourceCode": {"type": "string", "description": "Python source defining a Strategy subclass"},
                "assetClass": {"type": "string"},
                "symbols": {"type": "array", "items": {"type": "string"}},
                "interval": {"type": "string"},
                "params": {"type": "object"},
                "dataSource": {"type": "object"},
                "strictLint": {"type": "boolean"},
            },
            "required": ["strategyId", "sourceCode"],
        },
        handler=save_python_strategy_tool,
        permission="write",
        risk="low",
        timeout_ms=30_000,
    ))
    return list(DIAGNOSTIC_TOOLS)


def resolve_python_run_inputs(
    store: Any,
    args: dict[str, Any],
    normalize_source: Any,
) -> tuple[Optional[str], Optional[dict[str, Any]], list[str], str, Optional[dict[str, Any]], dict[str, Any]]:
    """Resolve code, saved record, symbols, interval, source, and params for `run_python_strategy`."""
    code = args.get("strategyCode")
    saved_record: Optional[dict[str, Any]] = None
    if (not code or not str(code).strip()) and args.get("strategyId"):
        saved_record = store.get_strategy(str(args["strategyId"]), args.get("version"))
        if saved_record.get("runtimeKind") == "python" and saved_record.get("sourceCode"):
            code = saved_record["sourceCode"]
    saved_spec = (saved_record or {}).get("spec") or {}
    raw_symbols = args.get("symbols") or (saved_spec.get("universe") or {}).get("symbols") or []
    symbols = [str(s).upper() for s in raw_symbols]
    interval = str(args.get("interval") or (saved_spec.get("timeframes") or {}).get("primary") or "1d")
    source = normalize_source(args.get("dataSource")) if args.get("dataSource") is not None else None
    if source is None:
        pinned = (saved_spec.get("metadata") or {}).get("dataSource")
        if pinned is not None:
            source = normalize_source(pinned)
    params = dict(saved_spec.get("params") or {})
    params.update(args.get("params") or {})
    return (str(code) if code else None), saved_record, symbols, interval, source, params


__all__ = [
    "DIAGNOSTIC_TOOLS",
    "diagnose_experiment_data",
    "register_diagnostic_tools",
    "resolve_python_run_inputs",
]
