"""Agent-facing Plugin Platform tools.

Read-only discovery + on-demand invocation, so a plugin's capabilities are
reachable by the agent through capability search rather than by loading every
plugin tool into every prompt. Management operations (install/enable/disable/
update/rollback/uninstall) are deliberately NOT agent tools — they are operator
actions on the CLI/API surface.

`plugin_invoke` executes the target through the ONE `ToolRegistry`, so the
target tool's own permission and effect authorizer apply unchanged.
"""

from __future__ import annotations

import json
from typing import Any

from ..tools import ToolContext, ToolRegistry

# A tool contributed by a plugin is registered as `plug_<id>_<name>`; the agent
# discovers them through these tools (and, for the eclipse agent, the `plug_`
# prefix allowlist expansion).
PLUGIN_TOOLS = [
    "plugin_list",
    "plugin_inspect",
    "plugin_capabilities",
    "plugin_health",
    "plugin_invoke",
    "plugin_run_command",
    "plugin_bundle_import",
    "plugin_bundle_export",
]


def _manager(ctx: ToolContext) -> Any:
    manager = getattr(ctx, "plugin_manager", None)
    if manager is None:
        from .bootstrap import get_plugin_manager

        manager = get_plugin_manager()
    return manager


def _dumps(value: Any) -> str:
    return json.dumps(value, default=str, indent=2)


async def _plugin_list(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    plugins = manager.list()
    return _dumps({"plugins": plugins}), {"status": "OK", "plugins": plugins}


async def _plugin_inspect(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    plugin_id = str(args.get("pluginId") or "")
    try:
        data = manager.inspect(plugin_id)
    except Exception as exc:  # noqa: BLE001 - a missing plugin is data
        return f"Could not inspect plugin {plugin_id!r}: {exc}", {"status": "ERROR", "error": str(exc)}
    return _dumps(data), {"status": "OK", **data}


async def _plugin_capabilities(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    query = str(args.get("query") or "").strip().lower()
    caps = manager.capabilities()
    if query:
        caps = [c for c in caps if query in c["capability"].lower() or query in c["plugin_id"].lower()]
    return _dumps({"capabilities": caps}), {"status": "OK", "capabilities": caps}


async def _plugin_health(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    plugin_id = args.get("pluginId")
    if plugin_id:
        data = manager.health_report(str(plugin_id))
        return _dumps(data), {"status": "OK", **data}
    from . import health

    data = health.summarize(manager.store, manager.store.list_plugins())
    return _dumps(data), {"status": "OK", **data}


async def _plugin_invoke(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    capability = str(args.get("capability") or "")
    payload = args.get("arguments") or {}
    if not isinstance(payload, dict):
        return "arguments must be an object", {"status": "ERROR", "error": "arguments must be an object"}
    try:
        result = await manager.invoke_capability(capability, payload, ctx)
    except Exception as exc:  # noqa: BLE001 - a capability error is data
        return f"Plugin capability {capability!r} failed: {exc}", {"status": "ERROR", "error": str(exc)}
    return result.text, {"status": "OK", "result": result.data}


async def _plugin_run_command(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    plugin_id = str(args.get("pluginId") or "")
    command = str(args.get("command") or "")
    payload = args.get("arguments") or {}
    try:
        data = await manager.run_command(plugin_id, command, payload if isinstance(payload, dict) else {})
    except Exception as exc:  # noqa: BLE001
        return f"Plugin command {command!r} failed: {exc}", {"status": "ERROR", "error": str(exc)}
    return _dumps(data), {"status": "OK", **data}


_HANDLERS = {
    "plugin_list": _plugin_list,
    "plugin_inspect": _plugin_inspect,
    "plugin_capabilities": _plugin_capabilities,
    "plugin_health": _plugin_health,
    "plugin_invoke": _plugin_invoke,
    "plugin_run_command": _plugin_run_command,
}



async def _plugin_bundle_import(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    """Validate an Agent Plugins 1.0 bundle and install it inert (W17)."""
    from .bundle import BundleError, bundle_summary, read_bundle_source

    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    path = str(args.get("path") or "").strip() or None
    zip_base64 = str(args.get("zipBase64") or "").strip() or None
    git_url = str(args.get("gitUrl") or "").strip() or None
    if not (path or zip_base64 or git_url):
        return "PLUGIN_BUNDLE_SOURCE_REQUIRED: give a path, zipBase64, or gitUrl.", {"status": "ERROR"}
    try:
        bundle = read_bundle_source(path=path, zip_base64=zip_base64, git_url=git_url)
    except BundleError as exc:
        return f"{exc.code}: {exc.message}", {"status": "ERROR", "error": {"code": exc.code, "message": exc.message}}
    package = bundle.to_package()
    try:
        installed = await manager.install_package(package["manifest"], package["files"], enable=False)
    except Exception as exc:  # noqa: BLE001 - a duplicate/refused install is reported honestly
        return f"PLUGIN_INSTALL_FAILED: {exc}", {"status": "ERROR", "error": {"code": "PLUGIN_INSTALL_FAILED", "message": str(exc)}}

    skills_installed: list[dict[str, Any]] = []
    skills_skipped: list[dict[str, Any]] = []
    registry = getattr(ctx, "skill_registry", None)
    memory = getattr(registry, "store", None) or getattr(ctx, "memory_store", None)
    if memory is not None:
        try:
            from ..skills.bundle_install import install_bundle_skills

            skill_result = install_bundle_skills(
                memory, bundle.files,
                bundle_id=bundle.manifest.id,
                source_label=f"bundle:{bundle.manifest.id}",
            )
            skills_installed = skill_result.get("installed", [])
            skills_skipped = skill_result.get("skipped", [])
        except Exception as exc:  # noqa: BLE001 - the plugin still installs
            skills_skipped = [{"folder": "skills", "reason": str(exc)[:200]}]

    mcp_added: list[str] = []
    if bundle.mcp_servers:
        try:
            from ..mcp.config import MCPServerConfig, upsert_mcp_config

            for server in bundle.mcp_servers:
                upsert_mcp_config(MCPServerConfig(
                    id=server.id, name=server.id, command=server.command,
                    args=list(server.args), url=server.url,
                ))
                mcp_added.append(server.id)
        except Exception:  # noqa: BLE001 - MCP config is optional; the plugin still installed
            mcp_added = []
    summary = bundle_summary(bundle)
    return _dumps({
        "status": "OK",
        "installed": installed.get("plugin", {}).get("id"),
        "bundle": summary,
        "mcpServersConfigured": mcp_added,
        "skillsFound": summary["skills"],
        "skillsInstalled": skills_installed,
        "skillsSkipped": skills_skipped,
        "note": "MCP servers are disabled and select no tools; imported skills are draft until activated.",
    }), {"status": "OK", **summary, "mcpServersConfigured": mcp_added}


async def _plugin_bundle_export(args: dict[str, Any], ctx: ToolContext) -> tuple[str, Any]:
    """Write an installed plugin back as an Agent Plugins 1.0 bundle (W17)."""
    from pathlib import Path

    from .bundle import BundleError, export_bundle

    manager = _manager(ctx)
    if manager is None:
        return "The plugin platform is unavailable.", {"status": "UNAVAILABLE"}
    plugin_id = str(args.get("pluginId") or "").strip()
    if not plugin_id:
        return "PLUGIN_ID_REQUIRED: give the plugin id to export.", {"status": "ERROR"}
    manifest = manager.manifest_of(plugin_id)
    if manifest is None:
        return f"PLUGIN_NOT_FOUND: no installed plugin {plugin_id!r}.", {"status": "ERROR"}
    destination = str(args.get("destination") or "").strip()
    if not destination:
        destination = str(Path.home() / ".black-eclipse" / "plugin-bundles" / plugin_id)
    files: dict[str, str] = {}
    try:
        for directory in manager.installed_dirs():
            if directory.name != plugin_id:
                continue
            for candidate in sorted(Path(directory).rglob("*")):
                if candidate.is_file() and candidate.name not in ("plugin.json", "plugin.yaml", "plugin.yml"):
                    files[candidate.relative_to(directory).as_posix()] = candidate.read_text(
                        encoding="utf-8", errors="replace",
                    )
            break
        written = export_bundle(manifest, files, destination=destination)
    except BundleError as exc:
        return f"{exc.code}: {exc.message}", {"status": "ERROR", "error": {"code": exc.code, "message": exc.message}}
    except Exception as exc:  # noqa: BLE001
        return f"PLUGIN_EXPORT_FAILED: {exc}", {"status": "ERROR"}
    return _dumps({"status": "OK", "pluginId": plugin_id, "destination": str(written), "fileCount": len(files)}), {
        "status": "OK", "pluginId": plugin_id, "destination": str(written), "fileCount": len(files),
    }


def register_plugin_tools(registry: ToolRegistry) -> None:
    from ..tools import ToolDefinition

    definitions = [
        ToolDefinition(
            name="plugin_list",
            description="List every installed plugin with its state, version, trust and permissions.",
            input_schema={"type": "object", "properties": {}},
            handler=_plugin_list,
            permission="read",
            risk="low",
        ),
        ToolDefinition(
            name="plugin_inspect",
            description="Inspect one plugin: state, health, contributions, config, dependencies and logs.",
            input_schema={
                "type": "object",
                "properties": {"pluginId": {"type": "string", "description": "the plugin id"}},
                "required": ["pluginId"],
            },
            handler=_plugin_inspect,
            permission="read",
            risk="low",
        ),
        ToolDefinition(
            name="plugin_capabilities",
            description=(
                "List capabilities contributed by plugins (tool names, plugin id/version provenance). "
                "Use this to discover a plugin capability before invoking it."
            ),
            input_schema={
                "type": "object",
                "properties": {"query": {"type": "string", "description": "optional substring filter"}},
            },
            handler=_plugin_capabilities,
            permission="read",
            risk="low",
        ),
        ToolDefinition(
            name="plugin_health",
            description="Health of one plugin, or a summary across all plugins (measured counters, never fabricated).",
            input_schema={
                "type": "object",
                "properties": {"pluginId": {"type": "string", "description": "optional plugin id"}},
            },
            handler=_plugin_health,
            permission="read",
            risk="low",
        ),
        ToolDefinition(
            name="plugin_invoke",
            description=(
                "Invoke a capability provided by an enabled plugin. Use `plugin_capabilities` first. "
                "The target's own permission and approval rules apply."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "capability": {"type": "string", "description": "bare name, plugin.name, or full plug_* name"},
                    "arguments": {"type": "object", "description": "arguments for the capability"},
                },
                "required": ["capability"],
            },
            handler=_plugin_invoke,
            permission="read",
            risk="low",
        ),
        ToolDefinition(
            name="plugin_run_command",
            description="Run a command contributed by an enabled plugin.",
            input_schema={
                "type": "object",
                "properties": {
                    "pluginId": {"type": "string"},
                    "command": {"type": "string"},
                    "arguments": {"type": "object"},
                },
                "required": ["pluginId", "command"],
            },
            handler=_plugin_run_command,
            permission="read",
            risk="low",
        ),
        ToolDefinition(
            name="plugin_bundle_import",
            description=(
                "Validate and install an Agent Plugins 1.0 bundle directory "
                "(plugin.json + optional mcp.json + skills/). The manifest is the SAME "
                "permission-checked contract; an unknown permission or key is refused. "
                "MCP servers are installed disabled with no selected tools, and skills "
                "are reported for explicit activation. Never executes bundle code."
            ),
            input_schema={
                "type": "object",
                "properties": {"path": {"type": "string", "description": "absolute bundle directory"}},
                "required": ["path"],
            },
            handler=_plugin_bundle_import,
            permission="write",
            effect="write",
            risk="medium",
        ),
        ToolDefinition(
            name="plugin_bundle_export",
            description=(
                "Export an installed plugin as an Agent Plugins 1.0 bundle "
                "(plugin.json + its files) for distribution or a lossless round-trip."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "pluginId": {"type": "string"},
                    "destination": {"type": "string", "description": "folder to write (defaults to ~/.black-eclipse/plugin-bundles/<id>)"},
                },
                "required": ["pluginId"],
            },
            handler=_plugin_bundle_export,
            permission="write",
            effect="write",
            risk="medium",
        ),
    ]
    for definition in definitions:
        if registry.get(definition.name) is None:
            registry.register(definition)


__all__ = ["PLUGIN_TOOLS", "register_plugin_tools"]
