"""Agent tools for the per-project workspace.

Five tools, one seam: list, read, write, search and append a note. Every path is
resolved by `ProjectWorkspace`, which enforces the project root and caps; the
handlers never open a path themselves. `projectId` defaults to the run's bound
project, so the agent can say "notes/thesis.md" instead of repeating an id.
"""

from __future__ import annotations

from typing import Any, Optional

from ..tools import ToolContext, ToolDefinition
from .workspace import ProjectWorkspace, WorkspaceError

WORKSPACE_TOOLS: tuple[str, ...] = (
    "project_workspace_list",
    "project_workspace_read",
    "project_workspace_write",
    "project_workspace_search",
    "project_workspace_note",
)


def _workspace(ctx: ToolContext) -> ProjectWorkspace:
    service = getattr(ctx, "project_workspace", None)
    if service is not None:
        return service
    store = getattr(ctx, "project_store", None)
    if store is None:
        raise WorkspaceError(
            "WORKSPACE_UNAVAILABLE",
            "the project workspace is not configured in this runtime",
        )
    workspace = ProjectWorkspace(store)
    try:
        ctx.project_workspace = workspace  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass
    return workspace


def _project(args: dict[str, Any], ctx: ToolContext) -> str:
    project_id = str(args.get("projectId") or getattr(ctx, "project_id", "") or "").strip()
    if not project_id:
        raise WorkspaceError(
            "WORKSPACE_PROJECT_REQUIRED",
            "name a projectId or bind the run to a project",
        )
    return project_id


def _err(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, WorkspaceError):
        return (f"{exc.code}: {exc.message}",
                {"status": "ERROR", "error": {"code": exc.code, "message": exc.message}})
    return (f"WORKSPACE_ERROR: {exc}",
            {"status": "ERROR", "error": {"code": "WORKSPACE_ERROR", "message": str(exc)}})


async def workspace_list(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    try:
        project_id = _project(args, ctx)
        entries = _workspace(ctx).list(
            project_id,
            prefix=str(args.get("prefix") or ""),
            limit=int(args.get("limit") or 200),
        )
        if not entries:
            return ("The project workspace is empty.", {"status": "OK", "projectId": project_id, "entries": []})
        lines = [f"- `{entry.path}` ({entry.size} bytes)" for entry in entries]
        return ("\n".join(lines),
                {"status": "OK", "projectId": project_id,
                 "entries": [entry.to_dict() for entry in entries]})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def workspace_read(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    try:
        project_id = _project(args, ctx)
        path = str(args.get("path") or "")
        result = _workspace(ctx).read(project_id, path)
        note = " (truncated)" if result["truncated"] else ""
        return (f"`{result['path']}`{note}\n\n{result['text']}",
                {"status": "OK", "projectId": project_id, **result})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def _emit_workspace_change(
    ctx: ToolContext,
    *,
    tool: str,
    project_id: str,
    path: str,
    before: Optional[str],
    after: str,
) -> None:
    """Publish one bounded, redacted diff for a project-workspace write.

    The project workspace is where a non-code-profile chat turn actually writes
    files (notes, prompts, generated code). Without this event those writes were
    invisible to the chat diff UI, unlike the fs/patch tools.
    """
    try:
        from ..code.events import diff_event_payload, emit_code_event  # noqa: PLC0415
        from ..code.fs.diff import preview_for  # noqa: PLC0415

        preview = preview_for(path, before, after)
        payload = diff_event_payload(preview)
        if not payload:
            return
        previews = [{
            "path": preview.get("path") or path,
            "op": preview.get("operation") or "modify",
            **payload,
        }]
        await emit_code_event(ctx, f"fs.{tool}", {
            "tool": tool,
            "projectId": project_id,
            "path": previews[0]["path"],
            "previews": previews,
        })
    except Exception:  # noqa: BLE001 - a preview must never break a write
        return


async def workspace_write(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    try:
        project_id = _project(args, ctx)
        path = str(args.get("path") or "")
        workspace = _workspace(ctx)
        append = bool(args.get("append") or False)
        before: Optional[str] = None
        try:
            before = str(workspace.read(project_id, path).get("text") or "")
        except Exception:  # noqa: BLE001 - a new file has no before text
            before = None
        content = str(args.get("content") or "")
        result = workspace.write(
            project_id, path, content,
            run_id=str(getattr(ctx, "run_id", "") or "") or None,
            append=append,
        )
        after = (before or "") + content if append and before is not None else content
        await _emit_workspace_change(
            ctx, tool="project_workspace_write", project_id=project_id,
            path=result["path"], before=before, after=after,
        )
        return (f"Wrote `{result['path']}` ({result['bytes']} bytes).",
                {"status": "OK", "projectId": project_id, **result})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def workspace_search(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    try:
        project_id = _project(args, ctx)
        hits = _workspace(ctx).search(
            project_id, str(args.get("query") or ""),
            limit=int(args.get("limit") or 50),
        )
        if not hits:
            return ("No matches in the project workspace.",
                    {"status": "OK", "projectId": project_id, "hits": []})
        lines = [f"- `{hit['path']}:{hit['line']}` {hit['text']}" for hit in hits]
        return ("\n".join(lines),
                {"status": "OK", "projectId": project_id, "count": len(hits), "hits": hits})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


async def workspace_append_note(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    try:
        project_id = _project(args, ctx)
        result = _workspace(ctx).append_note(
            project_id,
            str(args.get("title") or "note"),
            str(args.get("content") or ""),
            run_id=str(getattr(ctx, "run_id", "") or "") or None,
        )
        return (f"Appended to `{result['path']}` ({result['bytes']} bytes).",
                {"status": "OK", "projectId": project_id, **result})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)


def register_project_workspace_tools(registry: Any) -> list[str]:
    registry.register(ToolDefinition(
        name="project_workspace_list",
        description=(
            "List files in this project's working directory (`agent.md`, `data/`, "
            "`notes/`, `tasks/<runId>/`). Use it to see what earlier threads left "
            "before re-deriving it."
        ),
        input_schema={"type": "object", "properties": {
            "projectId": {"type": "string"},
            "prefix": {"type": "string"},
            "limit": {"type": "integer"}},
            "required": []},
        handler=workspace_list, permission="read", risk="low", timeout_ms=20_000,
    ))
    registry.register(ToolDefinition(
        name="project_workspace_read",
        description="Read one text file from this project's working directory.",
        input_schema={"type": "object", "properties": {
            "projectId": {"type": "string"},
            "path": {"type": "string"}},
            "required": ["path"]},
        handler=workspace_read, permission="read", risk="low", timeout_ms=20_000,
    ))
    registry.register(ToolDefinition(
        name="project_workspace_write",
        description=(
            "Write a text file inside this project's working directory. The path is "
            "confined to the project root; absolute paths and `..` are refused. Use "
            "`agent.md` for durable goals/notes, `notes/` for written notes, and "
            "`tasks/<runId>/` for per-run outputs."
        ),
        input_schema={"type": "object", "properties": {
            "projectId": {"type": "string"},
            "path": {"type": "string"},
            "content": {"type": "string"},
            "append": {"type": "boolean"}},
            "required": ["path", "content"]},
        handler=workspace_write, permission="write", risk="low",
        effect="write", timeout_ms=30_000,
    ))
    registry.register(ToolDefinition(
        name="project_workspace_search",
        description="Search the text files in this project's working directory.",
        input_schema={"type": "object", "properties": {
            "projectId": {"type": "string"},
            "query": {"type": "string"},
            "limit": {"type": "integer"}},
            "required": ["query"]},
        handler=workspace_search, permission="read", risk="low", timeout_ms=30_000,
    ))
    registry.register(ToolDefinition(
        name="project_workspace_note",
        description=(
            "Append a timestamped note to `notes/<title>.md` in this project's "
            "working directory."
        ),
        input_schema={"type": "object", "properties": {
            "projectId": {"type": "string"},
            "title": {"type": "string"},
            "content": {"type": "string"}},
            "required": ["content"]},
        handler=workspace_append_note, permission="write", risk="low",
        effect="write", timeout_ms=30_000,
    ))
    return list(WORKSPACE_TOOLS)


__all__ = ["WORKSPACE_TOOLS", "register_project_workspace_tools"]
