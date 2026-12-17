"""Agent-facing Chart Tool harness tools (registered on the ONE registry)."""

from __future__ import annotations

from typing import Any, Optional

from ..tools import ToolContext, ToolDefinition, ToolRegistry
from .service import ChartToolError, ChartToolService


def _ok(text: str, data: Optional[dict[str, Any]] = None) -> tuple[str, Any]:
    return text, data or {}


def _err(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, ChartToolError):
        payload: dict[str, Any] = {"error": exc.code, "message": exc.message}
        if exc.issues:
            payload["issues"] = exc.issues
        return f"{exc.code}: {exc.message}", payload
    return f"CHART_TOOL_ERROR: {exc}", {"error": "CHART_TOOL_ERROR"}


def _service(ctx: ToolContext) -> ChartToolService:
    svc = getattr(ctx, "chart_tools_service", None)
    if svc is None:
        from .bootstrap import get_chart_tools_service  # noqa: PLC0415

        svc = get_chart_tools_service()
    if svc is None:
        raise ChartToolError("CHART_TOOLS_UNAVAILABLE", "the Chart Tool service is not available", status_code=503)
    return svc


async def _get_state(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        state = _service(ctx).get_state()
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    if not state:
        return _ok(
            "No Charts page state has been published yet. Open Terminal > Charts so the page can report its symbol, timeframe and capabilities.",
            {"state": None},
        )
    return _ok("Current Charts page state.", state)


async def _catalog(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        cat = _service(ctx).catalog()
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(
        "Chart Tool catalog: kinds, data needs, display-list primitives, expression functions and examples.",
        {"catalog": cat},
    )


async def _list(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        svc = _service(ctx)
        tools = svc.list_tools()
        attachments = svc.snapshot()["attachments"]
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"{len(tools)} user chart tool(s), {len(attachments)} attached.", {"tools": tools, "attachments": attachments})


async def _get(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        slug = str(args.get("slug") or "").strip()
        svc = _service(ctx)
        tool = svc.get_tool(slug, args.get("version"))
        versions = svc.list_versions(slug)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"Chart tool {tool['slug']}@{tool['version']} ({tool['status']}).", {"tool": tool, "versions": versions})


async def _create(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        result = _service(ctx).create({"manifest": args.get("manifest"), "source": args.get("source")})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    tool = result["tool"]
    return _ok(
        f"Created chart tool {tool['slug']}@{tool['version']} (status: {tool['status']}). "
        + ("It is active; attach it with chart_tool_attach." if tool["status"] == "active"
           else "It passed validation and is waiting for explicit activation (chart_tool_activate) before attach."),
        result,
    )


async def _update(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        slug = str(args.get("slug") or "").strip()
        result = _service(ctx).update(slug, {"manifest": args.get("manifest"), "source": args.get("source")})
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"Updated chart tool {slug} -> version {result['tool']['version']}.", result)


async def _activate(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        slug = str(args.get("slug") or "").strip()
        result = _service(ctx).activate(slug, args.get("version"))
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"Activated chart tool {slug}@{result['tool']['version']}.", result)


async def _rollback(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        slug = str(args.get("slug") or "").strip()
        result = _service(ctx).rollback(slug, str(args.get("version") or ""))
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"Activated chart tool {slug}@{result['tool']['version']} (rollback).", result)


async def _delete(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        slug = str(args.get("slug") or "").strip()
        result = _service(ctx).delete(slug)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"Deleted chart tool {slug} and its attachments.", result)


async def _attach(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        result = _service(ctx).attach(args)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok(f"Attached chart tool {args.get('slug') or args.get('id')} to the Charts page.", result)


async def _detach(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        result = _service(ctx).detach(args)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    return _ok("Detached chart tool.", result)


async def _preview(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        slug = str(args.get("slug") or "").strip()
        result = _service(ctx).preview(slug, args.get("version"))
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    fit = result.get("fit") or {}
    note = fit.get("note") or "The tool fits the current chart's capabilities."
    return _ok(
        f"Preview of {slug}@{result['tool']['version']} ({result['tool']['status']}): contract test "
        + ("passed" if result["test"]["ok"] else "failed")
        + f"; {len(fit.get('attachments') or [])} attached. {note}",
        result,
    )


async def _layout_get(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        result = _service(ctx).layout_get()
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    state = result.get("state")
    if not state:
        return _ok("No Charts page state published yet; open Terminal > Charts.", result)
    return _ok("Current Charts layout state, attachments and pending patch.", result)


async def _layout_update(args: dict[str, Any], ctx: ToolContext) -> Any:
    try:
        payload = args.get("patch") if isinstance(args.get("patch"), dict) else args
        result = _service(ctx).layout_update(payload)
    except Exception as exc:  # noqa: BLE001
        return _err(exc)
    patch = result["layoutPatch"]
    return _ok(
        f"Queued chart layout patch revision {patch['revision']}: {', '.join(sorted(patch['patch'].keys()))}. "
        "The Charts page applies it on its next poll.",
        result,
    )


_DEFS: list[tuple[str, str, dict[str, Any]]] = [
    ("chart_get_state", "Read the current Terminal > Charts state: symbol, market, timeframe, chart type, capabilities, active indicators, attached tools and visible range.", {"type": "object", "properties": {}}),
    ("chart_tool_catalog", "Read the Chart Tool authoring catalog: tool kinds, placements, data needs, capabilities, display-list primitives, expression functions and working examples.", {"type": "object", "properties": {}}),
    ("chart_tool_list", "List user chart tools and tools currently attached to the Charts page.", {"type": "object", "properties": {}}),
    ("chart_tool_get", "Read one chart tool's manifest, source and version history.", {"type": "object", "properties": {"slug": {"type": "string"}, "version": {"type": "string"}}}),
    ("chart_tool_create", "Create a chart tool. Pass manifest (id/name/version/kind/params/dataNeeds/capabilities/render) and source (declarative {compute,draw} or sandbox {source} JavaScript). Declarative tools are contract-tested and auto-activated; sandboxed tools are tested and require chart_tool_activate.", {"type": "object", "properties": {"manifest": {"type": "object"}, "source": {"type": ["object", "string"]}}, "required": ["manifest", "source"]}),
    ("chart_tool_update", "Create a new version of an existing chart tool from a manifest and/or source. Re-runs validation and contract tests.", {"type": "object", "properties": {"slug": {"type": "string"}, "manifest": {"type": "object"}, "source": {"type": ["object", "string"]}}, "required": ["slug"]}),
    ("chart_tool_activate", "Activate a tested chart tool version so it can be attached to the chart.", {"type": "object", "properties": {"slug": {"type": "string"}, "version": {"type": "string"}}, "required": ["slug"]}),
    ("chart_tool_rollback", "Re-activate an earlier version of a chart tool.", {"type": "object", "properties": {"slug": {"type": "string"}}, "required": ["slug"]}),
    ("chart_tool_delete", "Delete a user chart tool and detach its instances.", {"type": "object", "properties": {"slug": {"type": "string"}}, "required": ["slug"]}),
    ("chart_tool_preview", "Inspect a chart tool's contract test, versions, current attachments and whether its declared capabilities fit the active chart (with the missing inputs named).", {"type": "object", "properties": {"slug": {"type": "string"}, "version": {"type": "string"}}, "required": ["slug"]}),
    ("chart_layout_get", "Read the current Charts page state, attached tools and any pending layout patch.", {"type": "object", "properties": {}}),
    ("chart_layout_update", "Queue a chart layout patch for the Charts page: symbol, market, timeframe (1m/3m/5m/15m/30m/1H/2H/4H/1D/1W/1M), chartType, panes (1|2|4), indicators [{id,settings}], studies, or tools instances. The page applies it on its next poll and acknowledges it.", {"type": "object", "properties": {"symbol": {"type": "string"}, "market": {"type": "string"}, "timeframe": {"type": "string"}, "chartType": {"type": "string"}, "panes": {"type": "integer"}, "indicators": {"type": "array"}, "studies": {"type": "object"}, "tools": {"type": "array"}, "patch": {"type": "object"}}}),
    ("chart_tool_attach", "Attach an active chart tool to the Charts page. placement: overlay (main price pane), pane (auxiliary pane sharing x-axis) or dock (right panel). params/settings are optional; instanceId updates an existing instance.", {"type": "object", "properties": {"slug": {"type": "string"}, "placement": {"type": "string", "enum": ["overlay", "pane", "dock"]}, "params": {"type": "object"}, "settings": {"type": "object"}, "instanceId": {"type": "string"}, "visible": {"type": "boolean"}}, "required": ["slug"]}),
    ("chart_tool_detach", "Detach a chart tool instance from the Charts page by instanceId.", {"type": "object", "properties": {"instanceId": {"type": "string"}}, "required": ["instanceId"]}),
]

_HANDLERS = {
    "chart_get_state": _get_state,
    "chart_tool_catalog": _catalog,
    "chart_tool_list": _list,
    "chart_tool_get": _get,
    "chart_tool_create": _create,
    "chart_tool_update": _update,
    "chart_tool_activate": _activate,
    "chart_tool_rollback": _rollback,
    "chart_tool_delete": _delete,
    "chart_tool_attach": _attach,
    "chart_tool_detach": _detach,
    "chart_tool_preview": _preview,
    "chart_layout_get": _layout_get,
    "chart_layout_update": _layout_update,
}

READ_TOOLS = frozenset({
    "chart_get_state", "chart_tool_catalog", "chart_tool_list", "chart_tool_get",
    "chart_tool_preview", "chart_layout_get",
})
CHART_TOOLS = tuple(name for name, _, _ in _DEFS)


def register_chart_tools(registry: ToolRegistry) -> list[str]:
    registered: list[str] = []
    for name, description, schema in _DEFS:
        if registry.get(name) is not None:
            continue
        registry.register(ToolDefinition(
            name=name, description=description, input_schema=schema,
            handler=_HANDLERS[name], permission="read", risk="low", timeout_ms=20_000,
        ))
        registered.append(name)
    return registered


__all__ = ["CHART_TOOLS", "READ_TOOLS", "register_chart_tools"]
