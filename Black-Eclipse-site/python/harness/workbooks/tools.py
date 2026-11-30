"""Agent tools for live workbook creation and verification."""

from __future__ import annotations

from typing import Any

from ..documents.edit.tools import _read_artifact, _read_path, _read_session
from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .service import WorkbookError, build_workbook, verify_workbook

WORKBOOK_TOOLS: tuple[str, ...] = ("workbook_create", "workbook_verify")


def _service(ctx: ToolContext) -> Any:
    service = getattr(ctx, "artifact_service", None)
    if service is None:
        from ..artifacts.bootstrap import get_artifact_service  # noqa: PLC0415

        service = get_artifact_service()
    if service is None:
        raise WorkbookError("ARTIFACT_UNAVAILABLE", "the artifact service is not available")
    return service


def _owner(ctx: ToolContext) -> str:
    return str(getattr(ctx, "workspace_id", None) or "local")


def _err(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, WorkbookError):
        return f"{exc.code}: {exc.message}", {"status": "ERROR", "error": {"code": exc.code, "message": exc.message}}
    return f"WORKBOOK_ERROR: {exc}", {"status": "ERROR", "error": {"code": "WORKBOOK_ERROR", "message": str(exc)}}


def _filename(spec: dict[str, Any], value: str = "") -> str:
    name = str(value or spec.get("filename") or spec.get("title") or "workbook").strip()
    if not name.lower().endswith(".xlsx"):
        name += ".xlsx"
    safe = "".join(char for char in name if char not in '\\/:*?"<>|').strip() or "workbook.xlsx"
    return safe[:120]


async def workbook_create(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    spec = args.get("spec")
    try:
        data = build_workbook(spec)
        artifact = _service(ctx).register_bytes(
            data,
            name=_filename(spec, str(args.get("filename") or "")),
            owner_id=_owner(ctx),
            description=str((spec or {}).get("title") or "Live workbook"),
            mime_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            source_tool="workbook_create",
            agent_id=str(getattr(getattr(ctx, "agent", None), "id", "") or "eclipse-agent"),
            conversation_id=getattr(ctx, "conversation_id", None),
            run_id=getattr(ctx, "run_id", None),
            tags=["workbook", "model"],
        )
        return (
            f"Created live workbook {artifact.name!r} ({len(data)} bytes) as artifact {artifact.id}. "
            "Call workbook_verify with the same spec before presenting it.",
            {"status": "OK", "artifactId": artifact.id, "name": artifact.name, "bytes": len(data)},
        )
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def workbook_verify(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    artifact_id = str(args.get("artifactId") or "").strip()
    path = str(args.get("source") or args.get("path") or "").strip()
    session_file = str(args.get("sessionFile") or "").strip()
    if not artifact_id and not path and not session_file:
        return _err(WorkbookError("WORKBOOK_SOURCE_REQUIRED", "provide artifactId, sessionFile, or source/path"))
    try:
        if artifact_id:
            data, name, _artifact = _read_artifact(ctx, artifact_id)
        elif session_file:
            data, name = _read_session(ctx, session_file, str(args.get("sessionKind") or "output"))
        else:
            data, name = _read_path(path)
        result = verify_workbook(
            data,
            spec=args.get("spec") if isinstance(args.get("spec"), dict) else None,
            render=bool(args.get("render", True)),
            recalc=args.get("recalc") if isinstance(args.get("recalc"), bool) else None,
        )
        failed = [check for check in result["checks"] if check["status"] == "fail"]
        warned = [check for check in result["checks"] if check["status"] in ("warn", "unavailable")]
        if result["status"] == "fail":
            head = f"Workbook FAILED verification ({len(failed)} failing check(s))."
        elif result["status"] == "warn":
            head = f"Workbook verified with {len(warned)} warning(s)."
        else:
            head = "Workbook verified."
        lines = [head, f"File: {name}"]
        for check in result["checks"]:
            lines.append(f"- [{check['status']}] {check['id']}: {check['detail']}")
        return "\n".join(lines), {"status": "OK", **result, "name": name, "sha256": _sha(data)}
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


def _sha(data: bytes) -> str:
    import hashlib

    return hashlib.sha256(data).hexdigest()


def register_workbook_tools(registry: ToolRegistry) -> list[str]:
    registry.register(ToolDefinition(
        name="workbook_create",
        description=(
            "Build a real Excel workbook with live formulas, named ranges and explicit "
            "sensitivity grids. `spec` = {title, sheets:[{name, cells:{\"A1\": value|\"=formula\"}}], "
            "inputs:[refs], namedRanges:{name:ref}, sensitivity:[{sheet, topLeft, grid, center, expected}]}. "
            "Derived cells must be formulas; a typed value where a formula is expected is a defect. "
            "Returns an Artifact Center artifact. Call workbook_verify with the same spec before delivery."
        ),
        input_schema={"type": "object", "properties": {
            "spec": {"type": "object"},
            "filename": {"type": "string"}},
            "required": ["spec"]},
        handler=workbook_create, permission="read", risk="low", timeout_ms=60_000,
    ))
    registry.register(ToolDefinition(
        name="workbook_verify",
        description=(
            "Verify a workbook independently of its writer: read formulas back, scan for "
            "error values, confirm required formula cells (a typed value there fails), "
            "recalculate with the deterministic mini evaluator, assert each "
            "sensitivity grid's centre equals its expected model value, and render page 1 "
            "when a renderer is available. A missing recalculator/renderer is `unavailable`, "
            "never a pass."
        ),
        input_schema={"type": "object", "properties": {
            "artifactId": {"type": "string"},
            "sessionFile": {"type": "string"},
            "sessionKind": {"type": "string", "enum": ["output", "context"]},
            "source": {"type": "string"},
            "path": {"type": "string"},
            "spec": {"type": "object"},
            "recalc": {"type": "boolean"},
            "render": {"type": "boolean"}},
            "required": []},
        handler=workbook_verify, permission="read", risk="low", timeout_ms=120_000,
    ))
    return list(WORKBOOK_TOOLS)


__all__ = ["WORKBOOK_TOOLS", "register_workbook_tools"]
