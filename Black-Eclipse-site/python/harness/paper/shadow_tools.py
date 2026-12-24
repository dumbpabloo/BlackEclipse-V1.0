"""Agent tools for shadow / personal strategy (simulation only).

Rules are validated data; nothing is executed. The tools never import a broker
and never place live orders.
"""

from __future__ import annotations

from typing import Any

from .shadow import (
    ShadowError,
    bind_shadow_account,
    compare,
    extract_rules,
    replay,
)
from .store import PaperError, get_default_ledger

READ = "read"
WRITE = "write"
EFFECT = "paper.write"


def _fail(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, (ShadowError, PaperError)):
        return f"Shadow error ({exc.code}): {exc.message}", {
            "ok": False, "error": exc.to_dict()}
    return f"Shadow error: {exc}", {"ok": False, "error": {
        "code": "SHADOW_ERROR", "message": str(exc)}}


async def shadow_learn(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = extract_rules(
            args.get("trades") or [],
            proposed_rules=args.get("proposed_rules"),
        )
        ledger = get_default_ledger()
        account_id = str(args.get("account_id") or "").strip()
        if account_id:
            result["binding"] = bind_shadow_account(
                ledger, account_id, result["rules"],
                universe=args.get("universe") or None,
            )
        return (
            f"Extracted shadow rules ({result['ruleHash']}) from "
            f"{result['sampleSize']} journal trade(s).",
            result,
        )
    except (ShadowError, PaperError) as exc:
        return _fail(exc)


async def shadow_replay(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        result = replay(args.get("rules") or {}, args.get("trades") or [])
        included = result["included"]["tradeCount"]
        excluded = result["excluded"]["tradeCount"]
        return (
            f"Replayed shadow rules ({result['ruleHash']}): {included} included, "
            f"{excluded} excluded.",
            result,
        )
    except ShadowError as exc:
        return _fail(exc)


async def shadow_compare(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    try:
        ledger = get_default_ledger()
        result = compare(
            args.get("rules") or {},
            args.get("trades") or [],
            journal_marks=args.get("journal_marks"),
            paper_ledger=ledger,
            paper_account_id=str(args.get("account_id") or ""),
        )
        unresolved = len(result.get("unresolved") or [])
        return (
            f"Shadow comparison ({result['ruleHash']}) complete; "
            f"{unresolved} unresolved assumption/mark item(s).",
            result,
        )
    except (ShadowError, PaperError) as exc:
        return _fail(exc)


def register_shadow_tools(registry: Any) -> None:
    from ..tools import ToolDefinition

    registry.register(ToolDefinition(
        name="shadow_learn",
        description="Extract validated shadow-strategy rule JSON from journal trades "
                    "(deterministic; LLM-proposed rules stay data). Optionally bind a "
                    "paper account to the rule hash.",
        input_schema={"type": "object", "properties": {
            "trades": {"type": "array"},
            "proposed_rules": {"type": "object"},
            "account_id": {"type": "string"},
            "universe": {"type": "array"},
        }},
        handler=shadow_learn, permission=WRITE, risk="low",
        effect=EFFECT, effect_metadata={"simulationOnly": True},
        tags=("paper", "shadow", "simulation"), domain="trade",
    ))
    registry.register(ToolDefinition(
        name="shadow_replay",
        description="Replay validated shadow rules over journal trades and return "
                    "included/excluded decisions with explicit assumptions.",
        input_schema={"type": "object", "properties": {
            "rules": {"type": "object"}, "trades": {"type": "array"},
        }, "required": ["rules", "trades"]},
        handler=shadow_replay, permission=READ, risk="none",
        tags=("paper", "shadow", "simulation"), domain="trade",
    ))
    registry.register(ToolDefinition(
        name="shadow_compare",
        description="Compare a shadow rule strategy against the user's actual "
                    "journal outcomes and paper marks; missing marks are explicit.",
        input_schema={"type": "object", "properties": {
            "rules": {"type": "object"}, "trades": {"type": "array"},
            "journal_marks": {"type": "object"}, "account_id": {"type": "string"},
        }, "required": ["rules", "trades"]},
        handler=shadow_compare, permission=READ, risk="none",
        tags=("paper", "shadow", "simulation"), domain="trade",
    ))


SHADOW_TOOLS = ("shadow_learn", "shadow_replay", "shadow_compare")

__all__ = [
    "SHADOW_TOOLS", "register_shadow_tools", "shadow_compare", "shadow_learn",
    "shadow_replay",
]
