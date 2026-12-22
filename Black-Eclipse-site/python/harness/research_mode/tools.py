"""Agent tools for native Research Mode (start/status/stop)."""

from __future__ import annotations

from typing import Any

from ..tools import ToolDefinition, ToolRegistry
from .service import ResearchService
from .model import ResearchError


def _service(ctx: Any) -> ResearchService:
    svc = getattr(ctx, "research_service", None)
    if svc is not None:
        return svc
    host = getattr(ctx, "host_service", None)
    if host is not None and getattr(host, "research", None) is not None:
        return host.research
    # Production: the ONE process-wide service owns the installed research layer.
    try:
        from ..deps import service as global_service  # noqa: PLC0415

        installed = getattr(global_service, "research", None)
        if installed is not None:
            return installed
    except Exception:  # noqa: BLE001 - tests may run without deps bootstrap
        pass
    memory = getattr(ctx, "memory_store", None)
    if memory is None:
        raise ResearchError("RESEARCH_STORE_UNAVAILABLE", "no agent-memory store is bound")
    # Tool calls in tests may lack a full host; build a minimal host around the
    # shared memory store + registry so the service still persists to the ONE db.
    from types import SimpleNamespace  # noqa: PLC0415

    host = SimpleNamespace(
        store=memory,
        registry=getattr(ctx, "tool_registry", None),
        bus=getattr(ctx, "bus", None),
        artifacts=getattr(ctx, "artifact_service", None),
        tasks=getattr(ctx, "task_manager", None),
    )
    svc = ResearchService(host)
    return svc


def _err(exc: Exception) -> tuple[str, dict[str, Any]]:
    code = getattr(exc, "code", "ERROR")
    msg = getattr(exc, "message", str(exc))
    return (f"REFUSED: {code}: {msg}", {"status": "REFUSED", "code": code, "error": msg})


def _session_id(ctx: Any, args: dict[str, Any]) -> str:
    caller = str(getattr(ctx, "session_id", "") or "")
    requested = str(args.get("sessionId") or "")
    if requested and caller and requested != caller:
        raise ResearchError("RESEARCH_SESSION_MISMATCH", "a chat may only control its own research session")
    return caller or requested


async def research_start(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    try:
        svc = _service(ctx)
        session_id = _session_id(ctx, args)
        budget = args.get("budget") if isinstance(args.get("budget"), dict) else {}
        if args.get("maxWorkTurns") is not None:
            budget = {**budget, "maxWorkTurns": args.get("maxWorkTurns")}
        workspace = str(
            args.get("workspaceId") or getattr(ctx, "workspace_id", "") or ""
        ).strip() or None
        result = svc.start(
            session_id, str(args.get("goal") or ""),
            budget=budget, workspace_id=workspace,
            reviewer_model=args.get("reviewerModel"),
            model_settings=getattr(ctx, "model_settings", None),
            started_by="agent",
            approval_id=getattr(ctx, "research_approval_id", None),
        )
        session = result.get("session", result)
        return (
            f"Research Mode started for {session.get('id')} (goal: {session.get('goal')}). "
            "Work turns are scheduled through the task runtime; bounded experiments are allowed.",
            {"status": "OK", **result},
        )
    except ResearchError as exc:
        return _err(exc)


async def research_status(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    try:
        svc = _service(ctx)
        session_id = _session_id(ctx, args)
        data = svc.status(session_id)
        session = data.get("session")
        if not session:
            return "No Research Mode session for this chat.", {"status": "UNAVAILABLE", "data": data}
        return (
            f"Research {session.get('id')} [{session.get('status')}/{session.get('phase')}] "
            f"work={session.get('workTurns')} review={session.get('reviewTurns')} "
            f"quiet={session.get('quietWakes')}.",
            {"status": "OK", "data": data},
        )
    except ResearchError as exc:
        return _err(exc)


async def research_stop(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    try:
        svc = _service(ctx)
        session_id = _session_id(ctx, args)
        reason = str(args.get("reason") or "agent stopped research")
        result = svc.stop(session_id, reason=reason, by="agent")
        session = result.get("session", result)
        return (
            f"Research Mode stopped for {session.get('id')}: {reason}.",
            {"status": "OK", **result},
        )
    except ResearchError as exc:
        return _err(exc)


_READ = {"permission": "read", "risk": "low"}
_WRITE = {"permission": "write", "risk": "medium", "effect": "write"}


def register_research_tools(registry: ToolRegistry) -> list[str]:
    specs = [
        (
            "research_start",
            "Start autonomous Research Mode for THIS chat: a bounded durable loop of work turns, "
            "experiment runs and a fresh read-only reviewer. Requires operator approval; default off.",
            research_start,
            {
                "type": "object",
                "properties": {
                    "goal": {"type": "string", "minLength": 1, "maxLength": 500},
                    "budget": {"type": "object"},
                    "maxWorkTurns": {"type": "integer", "minimum": 1, "maximum": 100},
                    "workspaceId": {"type": "string"},
                    "reviewerModel": {"type": "string"},
                },
                "required": ["goal"],
            },
            _WRITE,
        ),
        (
            "research_status",
            "Read the Research Mode state for this chat (status, phase, turns, budget, latest review).",
            research_status,
            {
                "type": "object",
                "properties": {"sessionId": {"type": "string"}},
            },
            _READ,
        ),
        (
            "research_stop",
            "Stop Research Mode for THIS chat with a concise reason (safe de-escalation; no approval card).",
            research_stop,
            {
                "type": "object",
                "properties": {
                    "reason": {"type": "string", "maxLength": 500},
                    "sessionId": {"type": "string"},
                },
            },
            _WRITE,
        ),
    ]
    added: list[str] = []
    for name, description, handler, schema, opts in specs:
        if registry.get(name) is not None:
            continue
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema,
            handler=handler, timeout_ms=30_000, **opts,
        ))
        added.append(name)
    return added


__all__ = ["register_research_tools"]
