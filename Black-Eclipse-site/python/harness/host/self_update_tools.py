"""Agent-callable Tier 4 system health, env repair, and update-request tools.

  - `system_health_check`: read-only report of install shape (`source_checkout`
    vs `packaged`), Python runtime version, and configured `HARNESS_RSL_MODE`.
  - `system_request_repair`: creates a single-use approval card
    (`kind="system_repair"`) to run bounded `doctor.js` repair or stage a
    signed upstream update via the desktop shell. Never executes directly.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any

from ..tools import ToolDefinition, ToolRegistry

HEALTH_TOOL_NAME = "system_health_check"
REPAIR_TOOL_NAME = "system_request_repair"
APPROVAL_KIND = "system_repair"

SYSTEM_TOOL_NAMES: tuple[str, ...] = (HEALTH_TOOL_NAME, REPAIR_TOOL_NAME)


def _is_packaged_root(directory: Path) -> bool:
    if (directory / "server.js").is_file():
        return True
    has_spa = (directory / "dist-spa" / "index.html").is_file()
    has_native = (directory / "be-server").is_file() or (directory / "be-server.exe").is_file()
    return has_spa and has_native


def _detect_install_shape(start: Path | None = None) -> tuple[str, str | None]:
    current = (start or Path(__file__).resolve()).parent
    for parent in (current, *current.parents):
        if _is_packaged_root(parent):
            return "packaged", str(parent)
        if (parent / ".git").exists():
            return "source_checkout", str(parent)
    return "unknown", None


async def _health_handler(args: dict[str, Any], ctx: Any) -> str:
    shape, root = _detect_install_shape()
    payload = {
        "ok": True,
        "installShape": shape,
        "root": root,
        "pythonVersion": sys.version.split()[0],
        "rslMode": os.environ.get("HARNESS_RSL_MODE", "off").strip().lower() or "off",
        "kernelMode": os.environ.get("ECLIPSE_KERNEL", "off").strip().lower() or "off",
        "supportedTiers": [0, 1, 2, 3, 4] if shape == "source_checkout" else [0, 1, 4],
    }
    return json.dumps(payload, indent=2, sort_keys=True)


async def _request_repair_handler(args: dict[str, Any], ctx: Any) -> str:
    from ..deps import service as _service  # noqa: PLC0415

    action = str((args or {}).get("action") or "").strip().lower()
    if action not in ("doctor", "stage_update"):
        return json.dumps({
            "ok": False,
            "code": "INVALID_REPAIR_ACTION",
            "message": "action must be 'doctor' or 'stage_update'",
        })

    approvals = getattr(_service, "approvals", None)
    if approvals is None:
        return json.dumps({"ok": False, "code": "APPROVALS_UNAVAILABLE"})

    reason = str((args or {}).get("reason") or f"Operator-approved {action}").strip()
    digest = hashlib.sha256(f"{action}:{reason}".encode("utf-8")).hexdigest()
    run_id = getattr(ctx, "run_id", None) if ctx is not None else None
    approval = approvals.request_kind(
        kind=APPROVAL_KIND,
        request_key=action,
        digest=digest,
        effect="external_action",
        run_id=run_id,
        action_summary=f"Run system action {action!r}: {reason}",
        risk="high" if action == "stage_update" else "medium",
    )
    return json.dumps({
        "ok": True,
        "action": action,
        "digest": digest,
        "approval": approval,
        "status": "awaiting_operator_approval",
    }, indent=2, default=str, sort_keys=True)


_HEALTH_TOOL = ToolDefinition(
    name=HEALTH_TOOL_NAME,
    description=(
        "Check Eclipse's install shape (source_checkout vs packaged), Python runtime "
        "version, kernel/RSL mode, and supported self-repair tiers. Read-only."
    ),
    input_schema={"type": "object", "properties": {}},
    handler=_health_handler,
    permission="read",
    risk="low",
    timeout_ms=5_000,
    version="1.0.0",
)

_REPAIR_TOOL = ToolDefinition(
    name=REPAIR_TOOL_NAME,
    description=(
        "Create a single-use operator approval card for environment repair ('doctor') "
        "or staging a signed upstream release ('stage_update'). Never executes directly."
    ),
    input_schema={
        "type": "object",
        "required": ["action"],
        "properties": {
            "action": {"type": "string", "enum": ["doctor", "stage_update"]},
            "reason": {"type": "string", "description": "Why this repair or update is requested"},
        },
    },
    handler=_request_repair_handler,
    permission="write",
    risk="medium",
    effect="write",
    timeout_ms=5_000,
    version="1.0.0",
)


def register_system_tools(registry: ToolRegistry) -> None:
    """Register Tier 4 system health/repair tools (idempotent)."""
    for tool in (_HEALTH_TOOL, _REPAIR_TOOL):
        if registry.get(tool.name) is None:
            registry.register(tool)


__all__ = [
    "APPROVAL_KIND",
    "HEALTH_TOOL_NAME",
    "REPAIR_TOOL_NAME",
    "SYSTEM_TOOL_NAMES",
    "register_system_tools",
]
