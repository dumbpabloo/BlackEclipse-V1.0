"""Self-diagnostics tool (`eclipse_diagnostics`) for live self-debugging & growth.

Read-only tool that gives Eclipse visibility into its own live runtime state:
  1. Recent frontend / Rust / Python / tool errors from `be-server`'s bounded
     ring buffer (`GET /api/harness/diagnostics`).
  2. Recent capability gaps / unverified capability requests from the local
     `capabilities` store, so Eclipse can see recurring missing capabilities.

Never fabricates errors; if the loopback front door is unreachable, reports
that honestly and still returns local capability-gap signals if present.
"""

from __future__ import annotations

import json
import os
import urllib.parse
import urllib.request
from typing import Any

ECLIPSE_DIAGNOSTICS_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "source": {
            "type": "string",
            "enum": ["all", "frontend", "python", "rust", "tool"],
            "description": "Filter live errors by source (default 'all').",
        },
        "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 50,
            "description": "Maximum number of recent diagnostic events to return (default 15).",
        },
        "includeCapabilityGaps": {
            "type": "boolean",
            "description": "Also include recent unfulfilled capability requests/gaps (default true).",
        },
    },
    "additionalProperties": False,
}


def _front_door_base(ctx: Any) -> str:
    base = str(getattr(ctx, "callback_base_url", "") or "").strip()
    if base:
        return base.rstrip("/")
    port = os.environ.get("BE_PORT") or "3100"
    return f"http://127.0.0.1:{port}"


def _fetch_live_events(base_url: str, *, source: str, limit: int) -> tuple[list[dict[str, Any]], str | None]:
    params: dict[str, Any] = {"limit": limit}
    if source and source != "all":
        params["source"] = source
    url = f"{base_url}/api/harness/diagnostics?{urllib.parse.urlencode(params)}"
    try:
        with urllib.request.urlopen(url, timeout=3.0) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
        if isinstance(payload, dict) and isinstance(payload.get("events"), list):
            return list(payload["events"]), None
        return [], "unexpected diagnostics payload"
    except Exception as exc:  # noqa: BLE001 - loopback may not be running in tests
        return [], str(exc)


def _recent_capability_gaps(limit: int = 10) -> list[dict[str, Any]]:
    try:
        from ..deps import service  # noqa: PLC0415
        from ..capabilities.store import CapabilityStore  # noqa: PLC0415

        store = CapabilityStore(getattr(service, "store", None))
        rows = store.list_requests(limit=limit) if hasattr(store, "list_requests") else []
        gaps: list[dict[str, Any]] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            status = str(row.get("status") or "")
            if status in ("unverified", "handoff_required", "blocked", "failed", "requested"):
                gaps.append({
                    "id": row.get("id"),
                    "kind": row.get("kind"),
                    "status": status,
                    "title": row.get("title") or row.get("slug") or row.get("query"),
                })
        return gaps[:limit]
    except Exception:  # noqa: BLE001 - optional store
        return []


def eclipse_diagnostics_tool(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
    """Read recent live errors and capability gaps for self-debugging."""
    source = str(args.get("source") or "all").strip().lower()
    if source not in ("all", "frontend", "python", "rust", "tool"):
        source = "all"
    limit = max(1, min(int(args.get("limit") or 15), 50))
    include_gaps = bool(args.get("includeCapabilityGaps", True))

    base_url = _front_door_base(ctx)
    events, fetch_err = _fetch_live_events(base_url, source=source, limit=limit)
    gaps = _recent_capability_gaps(limit=10) if include_gaps else []

    lines: list[str] = []
    if fetch_err:
        lines.append(f"Live front-door diagnostics unavailable ({fetch_err}).")
    elif not events:
        lines.append("No recent live errors recorded.")
    else:
        lines.append(f"Recent live diagnostics ({len(events)}):")
        for ev in events[:limit]:
            route = f" [{ev.get('route')}]" if ev.get("route") else ""
            comp = f" ({ev.get('component')})" if ev.get("component") else ""
            lines.append(
                f"- [{ev.get('source', '?')}/{ev.get('severity', 'error')}]{route}{comp}: "
                f"{ev.get('message', '')}"
            )
            stack = str(ev.get("stack") or "").strip()
            if stack:
                first_lines = "\n    ".join(stack.splitlines()[:4])
                lines.append(f"    {first_lines}")

    if gaps:
        lines.append(f"\nRecent capability gaps ({len(gaps)}):")
        for g in gaps:
            lines.append(f"- [{g.get('kind', '?')}/{g.get('status', '?')}] {g.get('title', '')}")

    return "\n".join(lines), {
        "status": "ok",
        "source": source,
        "events": events,
        "liveUnavailable": bool(fetch_err),
        "liveError": fetch_err,
        "capabilityGaps": gaps,
    }


def register_diagnostics_tools(registry: Any) -> list[str]:
    """Register the read-only `eclipse_diagnostics` tool. Returns the names added."""
    from ..tools import ToolDefinition  # noqa: PLC0415

    if registry.get("eclipse_diagnostics") is not None:
        return []
    registry.register(ToolDefinition(
        name="eclipse_diagnostics",
        description=(
            "Read recent live Eclipse runtime, frontend, Rust, and tool errors "
            "(plus recent capability gaps) for self-debugging and self-improvement. "
            "Read-only and secret-redacted."
        ),
        input_schema=ECLIPSE_DIAGNOSTICS_SCHEMA,
        handler=eclipse_diagnostics_tool,
        permission="read",
        risk="low",
        timeout_ms=10_000,
    ))
    return ["eclipse_diagnostics"]


__all__ = [
    "ECLIPSE_DIAGNOSTICS_SCHEMA",
    "eclipse_diagnostics_tool",
    "register_diagnostics_tools",
]
