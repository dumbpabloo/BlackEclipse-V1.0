"""Agent chat tools for the upgraded Research Engine.

Exposes the deterministic Run Card, Risk X-Ray, Break Suite (with Falsifier),
4-Tier Paper/Math-Alpha Miner, and Universal Broker CSV Importer directly to
the chat agent's `ToolRegistry` so the agent calls them in ONE step instead of
searching/rebuilding them in `tool_code`.
"""

from __future__ import annotations

from typing import Any

RESEARCH_ENGINE_TOOLS: tuple[str, ...] = (
    "quant_run_card",
    "quant_risk_xray",
    "quant_break_suite",
    "quant_mine_papers",
    "quant_parse_broker_csv",
)


def _store(ctx: Any) -> Any:
    from .errors import QuantError  # noqa: PLC0415

    store = getattr(ctx, "quant_store", None)
    if store is None:
        raise QuantError("the quant store is not configured in this runtime")
    return store


def _err(exc: Exception) -> tuple[str, Any]:
    return (f"ERROR — {type(exc).__name__}: {exc}", {"status": "ERROR", "error": str(exc)})


async def quant_run_card_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        from .run_card import build_run_card, find_experiment_by_digest  # noqa: PLC0415

        store = _store(ctx)
        digest = str(args.get("digest") or "").strip()
        exp_id = str(args.get("experimentId") or "").strip()
        exp = find_experiment_by_digest(store, digest) if digest else store.get_experiment(exp_id)
        eid = exp["id"]
        try:
            manifest = store.get_run_manifest(eid)
        except Exception:  # noqa: BLE001
            manifest = None
        try:
            artifact = store.read_artifact(eid)
        except Exception:  # noqa: BLE001
            artifact = None
        card = build_run_card(exp, manifest, artifact=artifact)
        text = (
            f"Run Card `{card['experimentId']}` · digest=`{card['manifestDigest'] or 'unavailable'}` · "
            f"warnings={card['warningCount']} · replay=`{card['replayCommand']}`"
        )
        return text, {"status": "OK", "card": card}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def quant_risk_xray_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        from .risk_xray import build_risk_xray, render_risk_xray_markdown  # noqa: PLC0415

        store = _store(ctx)
        exp_id = str(args["experimentId"])
        exp = store.get_experiment(exp_id)
        artifact = store.read_artifact(exp_id)
        xray = build_risk_xray(exp, artifact)
        return render_risk_xray_markdown(xray), {"status": "OK", "xray": xray}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def quant_break_suite_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        from .discovery.break_suite import run_break_suite  # noqa: PLC0415

        store = _store(ctx)
        exp_id = str(args["experimentId"])
        exp = store.get_experiment(exp_id)
        artifact = store.read_artifact(exp_id)
        cost_2x = args.get("costStress2xSharpe")
        report = run_break_suite(
            experiment=exp,
            artifact=artifact,
            persona=str(args.get("persona") or "quant"),
            cost_stress_2x_sharpe=float(cost_2x) if cost_2x is not None else None,
            min_trades=int(args.get("minTrades") or 30),
        )
        text = (
            f"Break Suite `{exp_id}`: verdict={report['verdict']} passed={report['passed']} "
            f"breakCodes={report['breakCodes']}"
        )
        return text, {"status": "OK", "report": report}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def quant_mine_papers_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        from .discovery.paper_miner import mine_research_papers  # noqa: PLC0415

        result = await mine_research_papers(
            str(args["topic"]),
            regime=str(args.get("regime") or ""),
            asset_class=str(args.get("assetClass") or ""),
            as_of=args.get("asOf"),
            limit=int(args.get("limit") or 5),
            live=bool(args.get("live", True)),
        )
        text = (
            f"Paper miner status={result['status']} · {len(result['papers'])} included · "
            f"{len(result['excluded'])} excluded · warnings={result['warnings']}"
        )
        return text, result
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def quant_parse_broker_csv_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        from .broker_csv import parse_broker_csv  # noqa: PLC0415

        parsed = parse_broker_csv(str(args["csv"]), fmt=str(args.get("format") or "auto"))
        text = (
            f"Parsed broker CSV format={parsed['format']} · {parsed['tradeCount']} valid fill(s) · "
            f"{parsed['skippedCount']} skipped · fees={parsed['totalFees']} · notional={parsed['totalNotional']}"
        )
        return text, {"status": "OK", **parsed}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


def register_research_engine_tools(registry: Any) -> list[str]:
    from ..tools import ToolDefinition

    def _def(name: str, description: str, handler: Any, schema: dict[str, Any],
             timeout: int = 30_000) -> None:
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema, handler=handler,
            permission="read", risk="low", timeout_ms=timeout,
        ))

    _def(
        "quant_run_card",
        "Build a canonical, SHA-256 content-addressed Run Card (digest, data fingerprint, "
        "warnings, and replay command) for a stored experimentId or manifest digest.",
        quant_run_card_tool,
        {"type": "object", "properties": {
            "experimentId": {"type": "string"},
            "digest": {"type": "string"},
        }},
    )
    _def(
        "quant_risk_xray",
        "Run the consolidated Risk X-Ray (drawdown, tail risk/Monte Carlo, walk-forward "
        "divergence, regime attribution, overfitting flags) over a stored experimentId. "
        "Missing sections report explicit UNAVAILABLE.",
        quant_risk_xray_tool,
        {"type": "object", "properties": {
            "experimentId": {"type": "string"},
        }, "required": ["experimentId"]},
    )
    _def(
        "quant_break_suite",
        "Run the unified Break Suite (Risk X-Ray + Adversarial Falsifier + optional 2x cost "
        "stress) over a stored experimentId and return exact breakCodes and invalidation triggers.",
        quant_break_suite_tool,
        {"type": "object", "properties": {
            "experimentId": {"type": "string"},
            "persona": {"type": "string"},
            "costStress2xSharpe": {"type": "number"},
            "minTrades": {"type": "integer"},
        }, "required": ["experimentId"]},
    )
    _def(
        "quant_mine_papers",
        "Search academic trading & math-alpha papers via arXiv (q-fin/stat.ML) and OpenAlex "
        "with strict point-in-time `asOf` filtering, DOI/arXiv dedupe, and citation ranking.",
        quant_mine_papers_tool,
        {"type": "object", "properties": {
            "topic": {"type": "string"},
            "regime": {"type": "string"},
            "assetClass": {"type": "string"},
            "asOf": {"type": "string"},
            "limit": {"type": "integer"},
            "live": {"type": "boolean"},
        }, "required": ["topic"]},
        timeout=45_000,
    )
    _def(
        "quant_parse_broker_csv",
        "Auto-detect broker CSV format (generic, ibkr, tradingview, schwab), parse fills without "
        "guessing missing values, report skipped rows with reasons, and summarize fees/notional.",
        quant_parse_broker_csv_tool,
        {"type": "object", "properties": {
            "csv": {"type": "string"},
            "format": {"type": "string"},
        }, "required": ["csv"]},
    )
    return list(RESEARCH_ENGINE_TOOLS)


__all__ = ["RESEARCH_ENGINE_TOOLS", "register_research_engine_tools"]
