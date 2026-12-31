"""Agent-callable Tier 2/3 self-hosting handoff tools.

Connects a code task's worktree to `code/selfhost.py`:
  - `harness_prepare_code_fix`: runs `plan_landing`, `preflight_python_syntax`,
    and `preflight_python_boot` on a task's promotion preview.
    - For Tier 2 (`python/harness/**`, `src/**`): returns the preflight verdict
      and `LandingPlan` so the operator can approve promotion.
    - For Tier 3 (authority paths): refuses live landing honestly, exports the
      maintenance preview JSON via `export_maintenance_preview`, and returns the
      exact offline `npm run self:maintenance` command.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ..tools import ToolDefinition, ToolRegistry
from . import promotion, selfhost

PREPARE_FIX_TOOL_NAME = "harness_prepare_code_fix"
SELFHOST_TOOL_NAMES: tuple[str, ...] = (PREPARE_FIX_TOOL_NAME,)


async def _prepare_fix_handler(args: dict[str, Any], ctx: Any) -> str:
    from ..deps import service as _service  # noqa: PLC0415

    task_id = str((args or {}).get("task_id") or "").strip()
    if not task_id:
        return json.dumps({"ok": False, "code": "TASK_ID_REQUIRED"})

    code_store = getattr(_service, "code_store", None)
    if code_store is None:
        return json.dumps({"ok": False, "code": "CODE_STORE_UNAVAILABLE"})

    try:
        preview = promotion.build_preview(task_id, code_store=code_store)
    except promotion.PromotionError as exc:
        return json.dumps({"ok": False, "code": exc.code, "message": str(exc)})

    files = [str(f.get("path") or "") for f in (preview.get("files") or []) if isinstance(f, dict)]
    plan = selfhost.plan_landing(files)

    if plan.maintenanceRequired:
        export_flag = bool((args or {}).get("export_maintenance", False))
        payload: dict[str, Any] = {
            "ok": False,
            "tier": 3,
            "code": "SELFHOST_AUTHORITY_REFUSED",
            "message": "Touches protected authority files; cannot be hot-swapped live.",
            "landingPlan": plan.to_dict(),
        }
        if export_flag:
            checkout = Path(str(preview.get("checkoutRoot") or ".")).resolve()
            try:
                saved = selfhost.export_maintenance_preview(preview, checkout)
            except selfhost.SelfHostError as exc:
                payload["code"] = exc.code
                payload["message"] = exc.reason
                return json.dumps(payload, indent=2, sort_keys=True)
            try:
                rel_path = str(saved.relative_to(checkout)).replace("\\", "/")
            except ValueError:
                rel_path = str(saved)
            payload["maintenancePreviewPath"] = rel_path
            payload["command"] = f"npm run self:maintenance -- execute --preview {rel_path}"
        else:
            payload["nextStep"] = (
                "Re-run harness_prepare_code_fix with export_maintenance=true to write "
                "the offline maintenance bundle for npm run self:maintenance."
            )
        return json.dumps(payload, indent=2, sort_keys=True)

    syntax_errors = selfhost.preflight_python_syntax(preview)
    if syntax_errors:
        return json.dumps({
            "ok": False,
            "tier": 2,
            "code": "SELFHOST_SYNTAX_ERROR",
            "errors": syntax_errors,
            "landingPlan": plan.to_dict(),
        }, indent=2, sort_keys=True)

    boot = selfhost.preflight_python_boot(preview)
    if not boot.get("ok"):
        return json.dumps({
            "ok": False,
            "tier": 2,
            "code": "SELFHOST_BOOT_ERROR",
            "error": str(boot.get("error") or "shadow import failed")[:400],
            "landingPlan": plan.to_dict(),
        }, indent=2, sort_keys=True)

    return json.dumps({
        "ok": True,
        "tier": 2,
        "taskId": task_id,
        "previewDigest": preview.get("previewDigest"),
        "filesChanged": preview.get("filesChanged"),
        "landingPlan": plan.to_dict(),
        "preflight": {"syntax": "ok", "boot": boot},
        "requiresOperatorApproval": True,
        "nextStep": f"Open the promotion review card for task {task_id!r} to approve and land.",
    }, indent=2, default=str, sort_keys=True)


_PREPARE_FIX_TOOL = ToolDefinition(
    name=PREPARE_FIX_TOOL_NAME,
    description=(
        "Validate a code task's worktree changes against self-host safety gates "
        "(plan_landing, Python syntax check, shadow boot import). For protected "
        "authority files, refuses live apply and exports an offline maintenance bundle."
    ),
    input_schema={
        "type": "object",
        "required": ["task_id"],
        "properties": {
            "task_id": {"type": "string", "description": "Code task id with worktree edits"},
            "export_maintenance": {
                "type": "boolean",
                "description": "When true and authority files are touched, export the offline maintenance preview JSON.",
            },
        },
    },
    handler=_prepare_fix_handler,
    permission="write",
    risk="medium",
    effect="write",
    timeout_ms=30_000,
    version="1.0.0",
)


def register_selfhost_tools(registry: ToolRegistry) -> None:
    """Register Tier 2/3 self-host handoff tools (idempotent)."""
    if registry.get(_PREPARE_FIX_TOOL.name) is None:
        registry.register(_PREPARE_FIX_TOOL)


__all__ = [
    "PREPARE_FIX_TOOL_NAME",
    "SELFHOST_TOOL_NAMES",
    "register_selfhost_tools",
]
