"""Agent-facing tools for the trading team.

These are read-only computations over data the caller already has (closed-trade
outcomes + an approved backtest baseline). They never touch a broker or a
strategy store, so a Monitor can run them every bar without side effects.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Optional

from ..tools import ToolDefinition, ToolRegistry
from .apply import ApplyError, apply_candidate, create_candidate
from .attribution import broker_outcomes
from .health import TradingTeamPolicy, outcomes_from_journal, review

#: The runtime service, bound once at boot (the same seam `automation/tools.py`
#: uses). Tools are no-ops with an honest refusal when it is absent.
_SERVICE: Any = None


def set_trading_team_service(service: Any) -> None:
    global _SERVICE
    _SERVICE = service

_OUTCOMES_SCHEMA = {
    "type": "array",
    "description": "Closed trades attributed to one bot/strategy version.",
    "items": {
        "type": "object",
        "properties": {
            "tradeId": {"type": "string"},
            "botId": {"type": "string"},
            "strategyId": {"type": "string"},
            "strategyVersion": {"type": "string"},
            "symbol": {"type": "string"},
            "side": {"type": "string"},
            "entryTs": {"type": "string"},
            "exitTs": {"type": "string"},
            "realizedPnl": {"type": "number"},
            "rMultiple": {"type": "number"},
            "fees": {"type": "number"},
            "slippage": {"type": "number"},
            "regime": {"type": "string"},
            "mode": {"type": "string"},
            "decisionId": {"type": "string"},
        },
    },
}

_REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "outcomes": _OUTCOMES_SCHEMA,
        "baseline": {
            "type": "object",
            "description": "The approved backtest expectation for this strategy version.",
            "properties": {
                "strategyId": {"type": "string"},
                "version": {"type": "string"},
                "expectedAvgR": {"type": "number"},
                "expectedWinRate": {"type": "number"},
                "expectedStdR": {"type": "number"},
                "expectedSlippage": {"type": "number"},
                "expectedProfitFactor": {"type": "number"},
                "expectedAvgRByRegime": {"type": "object"},
                "outOfSample": {"type": "boolean"},
                "source": {"type": "string"},
            },
        },
        "policy": {
            "type": "object",
            "description": "Optional threshold overrides (the agreed policy is the default).",
        },
        "changesInWindow": {"type": "integer"},
        "lastChangeAt": {"type": "string"},
        "now": {"type": "string"},
    },
    "required": ["outcomes"],
}


async def _review_handler(args: dict[str, Any], _ctx: Any) -> tuple[str, Any]:
    result = review(
        args.get("outcomes") or [],
        args.get("baseline"),
        args.get("policy"),
        last_change_at=args.get("lastChangeAt"),
        changes_in_window=int(args.get("changesInWindow") or 0),
        now=args.get("now"),
    )
    return json.dumps(result, indent=2), result


_JOURNAL_REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "strategyId": {"type": "string"},
        "strategyVersion": {"type": "string"},
        "botId": {"type": "string"},
        "mode": {"type": "string"},
        "limit": {"type": "integer"},
        "baseline": _REVIEW_SCHEMA["properties"]["baseline"],
        "policy": _REVIEW_SCHEMA["properties"]["policy"],
        "changesInWindow": {"type": "integer"},
        "lastChangeAt": {"type": "string"},
        "now": {"type": "string"},
    },
    "required": ["strategyId"],
}


async def _journal_review_handler(args: dict[str, Any], _ctx: Any) -> tuple[str, Any]:
    # Imported lazily: this tool is optional and the journal bridge may be down.
    from ..journal_tools import _journal_request  # noqa: PLC0415

    status, payload = await _journal_request("GET", "/api/journal/trades")
    if status >= 400:
        return (
            f"The Journal is unavailable (HTTP {status}); no strategy judgement is possible.",
            {"status": "unavailable", "httpStatus": status},
        )
    rows = payload.get("trades") or []
    limit = max(1, min(1000, int(args.get("limit") or 200)))
    outcomes = outcomes_from_journal(
        rows[-limit:],
        bot_id=str(args.get("botId") or ""),
        strategy_id=str(args.get("strategyId") or ""),
        strategy_version=str(args.get("strategyVersion") or ""),
        mode=str(args.get("mode") or "journal"),
    )
    result = review(
        outcomes,
        args.get("baseline"),
        args.get("policy"),
        last_change_at=args.get("lastChangeAt"),
        changes_in_window=int(args.get("changesInWindow") or 0),
        now=args.get("now"),
    )
    result["source"] = {
        "kind": "journal",
        "rows": len(rows),
        "used": len(outcomes),
        "note": "Only closed trades with a recorded R-multiple are judged.",
    }
    return json.dumps(result, indent=2), result


_BROKER_REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "botId": {"type": "string"},
        "connectionId": {"type": "string"},
        "strategyId": {"type": "string"},
        "strategyVersion": {"type": "string"},
        "baseline": _REVIEW_SCHEMA["properties"]["baseline"],
        "policy": _REVIEW_SCHEMA["properties"]["policy"],
        "changesInWindow": {"type": "integer"},
        "lastChangeAt": {"type": "string"},
        "now": {"type": "string"},
    },
    "required": ["botId"],
}


async def _broker_review_handler(args: dict[str, Any], _ctx: Any) -> tuple[str, Any]:
    if _SERVICE is None:
        return ("The runtime service is not available.", {"status": "unavailable"})
    store = getattr(_SERVICE, "quant_store", None)
    brokers = getattr(_SERVICE, "brokers", None)
    if store is None or brokers is None:
        return ("The strategy store or broker layer is not available.",
                {"status": "unavailable"})
    bot_id = str(args.get("botId") or "")
    definition = _SERVICE.automation_service().get(bot_id) if bot_id else None
    config = definition.action.config if definition is not None and isinstance(
        definition.action.config, dict) else {}
    connection_id = str(args.get("connectionId") or config.get("connectionId") or "")
    if not connection_id:
        return ("This bot has no broker connection; there are no broker outcomes to read.",
                {"status": "unavailable", "reason": "no connection"})
    outcomes = broker_outcomes(
        brokers,
        connection_id,
        automation_id=bot_id,
        strategy_id=str(args.get("strategyId") or config.get("strategyId") or ""),
        strategy_version=str(
            args.get("strategyVersion") or config.get("strategyVersion") or ""
        ),
        mode=str(config.get("mode") or "demo"),
    )
    result = review(
        outcomes,
        args.get("baseline"),
        args.get("policy"),
        last_change_at=args.get("lastChangeAt"),
        changes_in_window=int(args.get("changesInWindow") or 0),
        now=args.get("now"),
    )
    result["source"] = {
        "kind": "broker",
        "connectionId": connection_id,
        "used": len(outcomes),
        "note": "Closed positions with an entry and an exit; R only when the entry order recorded a stop.",
    }
    return json.dumps(result, indent=2), result


_APPLY_SCHEMA = {
    "type": "object",
    "properties": {
        "botId": {"type": "string"},
        "strategyId": {"type": "string"},
        "candidateVersion": {"type": "string"},
        "symbols": {"type": "array", "items": {"type": "string"}},
        "timeframe": {"type": "string"},
    },
    "required": ["botId", "strategyId", "candidateVersion"],
}


async def _apply_candidate_handler(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    if _SERVICE is None:
        return ("The runtime service is not available.", {"status": "unavailable"})
    bot_id = str(args.get("botId") or "")
    strategy_id = str(args.get("strategyId") or "")
    candidate_version = str(args.get("candidateVersion") or "")
    summary = (
        f"Bind strategy {strategy_id} v{candidate_version} to SHADOW bot {bot_id} "
        "and re-prepare it. This cannot place an order or bind a live/demo bot."
    )
    approvals = getattr(ctx, "approvals", None)
    if approvals is None:
        return (
            "Binding a candidate needs an operator approval, and no approval channel "
            "is available in this run. Nothing changed.",
            {"status": "approval_unavailable", "changed": False},
        )
    digest = hashlib.sha256(
        f"{bot_id}:{strategy_id}:{candidate_version}:{summary}".encode("utf-8")
    ).hexdigest()
    key = f"{getattr(ctx, 'run_id', '') or 'bot'}:{bot_id}:{strategy_id}:{candidate_version}"
    kind = "trading_strategy_apply"
    try:
        if approvals.consume_kind(kind=kind, request_key=key, digest=digest) is None:
            pending = approvals.request_kind(
                kind=kind, request_key=key, digest=digest,
                effect="external_action", run_id=str(getattr(ctx, "run_id", "") or ""),
                action_summary=summary, risk="high",
            )
            try:
                from ..code.events import emit_code_event  # noqa: PLC0415

                await emit_code_event(ctx, "approval.requested", {
                    "approvalId": (pending or {}).get("id"),
                    "kind": kind,
                    "title": "Bind a strategy candidate to a shadow bot",
                    "summary": summary,
                    "effect": "external_action",
                    "risk": "high",
                })
            except Exception:  # noqa: BLE001
                pass
            if pending is not None:
                from ..mcp.approvals import pause_for_decision  # noqa: PLC0415

                grant = await pause_for_decision(
                    approvals, ctx, pending.get("id"),
                    lambda: approvals.consume_kind(kind=kind, request_key=key, digest=digest),
                    emitter=getattr(ctx, "emitter", None), digest=digest,
                    event_type="trading.strategy.apply.approved",
                    approved_payload={"kind": kind, "botId": bot_id,
                                      "strategyId": strategy_id,
                                      "version": candidate_version},
                )
                if not grant:
                    return (
                        "The operator did not approve the strategy bind; nothing changed.",
                        {"status": "not_approved", "changed": False},
                    )
    except Exception as exc:  # noqa: BLE001 - a store error is a refusal, never a bypass
        return (f"Could not obtain approval: {exc}. Nothing changed.",
                {"status": "approval_error", "changed": False})

    store = getattr(_SERVICE, "quant_store", None)
    if store is None:
        return ("The strategy store is not available.", {"status": "unavailable"})
    try:
        from ..quant.live import LiveStrategyService  # noqa: PLC0415 - lazy heavy import

        result = apply_candidate(
            store=store,
            automations=_SERVICE.automation_service(),
            live=LiveStrategyService(store),
            bot_id=bot_id,
            strategy_id=strategy_id,
            candidate_version=candidate_version,
            mode="shadow",
            symbols=list(args.get("symbols") or []) or None,
            timeframe=str(args.get("timeframe") or ""),
            confirmation=f"APPLY SHADOW {strategy_id} {candidate_version}",
            actor="trading-team",
            require_research=True,
        )
    except ApplyError as exc:
        return (f"Refused: {exc.message}", {"status": "refused", **exc.to_dict()})
    except Exception as exc:  # noqa: BLE001
        return (f"Apply failed: {exc}", {"status": "error", "message": str(exc)})
    return json.dumps(result, indent=2), result


async def _policy_handler(_args: dict[str, Any], _ctx: Any) -> tuple[str, Any]:
    policy = TradingTeamPolicy().to_dict()
    return json.dumps({"policy": policy}, indent=2), {"policy": policy}


_CREATE_CANDIDATE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "strategyId": {"type": "string", "description": "Existing strategy id to branch from."},
        "baseVersion": {"type": "string", "description": "Base strategy version (e.g. '1.0.0')."},
        "updates": {
            "type": "object",
            "description": "Bounded top-level StrategySpec fields to patch (id/version are ignored).",
        },
        "bump": {
            "type": "string",
            "enum": ["patch", "minor", "major"],
            "description": "Semver bump for the new candidate version (default 'patch').",
        },
    },
    "required": ["strategyId", "baseVersion", "updates"],
}


async def _create_candidate_handler(
    args: dict[str, Any], _ctx: ToolContext,
) -> tuple[str, Any]:
    svc = _SERVICE
    store = getattr(svc, "quant_store", None) if svc is not None else None
    if store is None:
        return json.dumps({"error": "quant store is not available"}), {"error": "quant store is not available"}
    try:
        saved = create_candidate(
            store,
            str(args.get("strategyId") or "").strip(),
            str(args.get("baseVersion") or "").strip(),
            dict(args.get("updates") or {}),
            bump=str(args.get("bump") or "patch"),
        )
    except ApplyError as exc:
        err = exc.to_dict()
        return json.dumps({"created": False, "error": err}), {"created": False, "error": err}
    payload = {"created": True, "candidate": saved}
    return json.dumps(payload, indent=2, default=str), payload


TRADING_TEAM_TOOLS: tuple[str, ...] = (
    "trading_team_review",
    "trading_team_policy",
    "trading_team_journal_review",
    "trading_team_broker_review",
    "trading_team_create_candidate",
    "trading_team_apply_candidate",
)


def register_trading_team_tools(registry: ToolRegistry) -> list[str]:
    """Register the trading-team tools. Idempotent per name."""
    definitions = [
        ToolDefinition(
            name="trading_team_review",
            description=(
                "Judge a closed-trade sample against an approved backtest baseline. "
                "Returns a health verdict (INCONCLUSIVE / HEALTHY / WATCH / REGIME_OUT / "
                "BROKEN_OPS / DEGRADED), the inefficiency owner, the next action, and a "
                "bounded change proposal ONLY when the edge is statistically degraded. "
                "Read-only: it changes nothing."
            ),
            input_schema=_REVIEW_SCHEMA,
            handler=_review_handler,
            permission="read",
            risk="none",
            timeout_ms=15_000,
        ),
        ToolDefinition(
            name="trading_team_policy",
            description=(
                "The agreed trading-team thresholds: minimum sample, degraded/watch "
                "expectancy ratios, z threshold, execution-cost ceiling, and the change "
                "budget. Read-only."
            ),
            input_schema={"type": "object", "properties": {}},
            handler=_policy_handler,
            permission="read",
            risk="none",
            timeout_ms=10_000,
        ),
        ToolDefinition(
            name="trading_team_journal_review",
            description=(
                "Read the user's Journal trades and judge the closed, R-recorded trades "
                "for one strategy against its approved baseline. Same verdicts and change "
                "gate as trading_team_review, with no manual row copying. Read-only."
            ),
            input_schema=_JOURNAL_REVIEW_SCHEMA,
            handler=_journal_review_handler,
            permission="read",
            risk="low",
            timeout_ms=25_000,
        ),
        ToolDefinition(
            name="trading_team_broker_review",
            description=(
                "Read the broker ledger for one bot and judge its closed, R-recorded "
                "positions against the approved baseline. Broker orders are attributed "
                "by the bot id already stamped on the one order path. Read-only."
            ),
            input_schema=_BROKER_REVIEW_SCHEMA,
            handler=_broker_review_handler,
            permission="read",
            risk="low",
            timeout_ms=30_000,
        ),
        ToolDefinition(
            name="trading_team_create_candidate",
            description=(
                "Create a new immutable candidate strategy version from a bounded spec "
                "patch on an existing strategy. Validates the spec before saving; does "
                "not approve or bind it to any bot."
            ),
            input_schema=_CREATE_CANDIDATE_SCHEMA,
            handler=_create_candidate_handler,
            permission="write",
            risk="low",
            timeout_ms=30_000,
        ),
        ToolDefinition(
            name="trading_team_apply_candidate",
            description=(
                "Bind an already approved, backtested strategy candidate to a SHADOW "
                "bot and re-prepare it. Requires a single-use operator approval; refuses "
                "demo/live, an unbacktested version and an unapproved version. This never "
                "places an order."
            ),
            input_schema=_APPLY_SCHEMA,
            handler=_apply_candidate_handler,
            permission="write",
            risk="high",
            effect="external_action",
            timeout_ms=90_000,
        ),
    ]
    added: list[str] = []
    for definition in definitions:
        if registry.get(definition.name) is None:
            registry.register(definition)
            added.append(definition.name)
    return added


__all__ = ["register_trading_team_tools", "set_trading_team_service"]
