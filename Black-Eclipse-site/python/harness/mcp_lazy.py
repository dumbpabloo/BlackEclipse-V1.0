"""Lazy construction of the optional MCP SDK objects.

`MCPManager` pulls in the `mcp` package (and its OpenTelemetry dependency)
at import time. The default zero-config runtime has no configured MCP servers,
so `AgenticService` gets a proxy that imports/builds the manager only when MCP
is actually configured or a manager method is called.
"""

from __future__ import annotations

import importlib.util
import logging
import threading
from typing import Any

log = logging.getLogger("harness.mcp")

MCP_AVAILABLE = importlib.util.find_spec("mcp") is not None
MCP_IMPORT_ERROR: str | None = None if MCP_AVAILABLE else "the MCP SDK ('mcp') is not installed"

_DEFAULT_SUMMARY = {
    "configured": 0,
    "connected": 0,
    "lazy": 0,
    "registeredTools": 0,
    "loadDiagnostics": [],
}


class _LazyObject:
    def __init__(self, loader: Any) -> None:
        object.__setattr__(self, "_loader", loader)
        object.__setattr__(self, "_obj", None)
        object.__setattr__(self, "_lock", threading.RLock())
        object.__setattr__(self, "_pending", {})

    def _get(self) -> Any:
        obj = object.__getattribute__(self, "_obj")
        if obj is None:
            with object.__getattribute__(self, "_lock"):
                obj = object.__getattribute__(self, "_obj")
                if obj is None:
                    obj = object.__getattribute__(self, "_loader")()
                    for key, value in object.__getattribute__(self, "_pending").items():
                        setattr(obj, key, value)
                    object.__setattr__(self, "_pending", {})
                    object.__setattr__(self, "_obj", obj)
        return obj

    def __getattr__(self, name: str) -> Any:
        if name.startswith("_") and name in (
            "_loader", "_obj", "_lock", "_pending",
        ):
            raise AttributeError(name)
        return getattr(self._get(), name)

    def __setattr__(self, name: str, value: Any) -> None:
        if name in ("_loader", "_obj", "_lock", "_pending"):
            object.__setattr__(self, name, value)
            return
        obj = object.__getattribute__(self, "_obj")
        if obj is None:
            object.__getattribute__(self, "_pending")[name] = value
        else:
            setattr(obj, name, value)

    def __repr__(self) -> str:
        obj = object.__getattribute__(self, "_obj")
        return f"<LazyMCP built={obj is not None}>"


def _load_manager(registry: Any = None) -> Any:
    from .mcp.manager import MCPManager  # noqa: PLC0415

    mgr = MCPManager()
    if registry is not None:
        mgr.set_registry(registry)
    return mgr


def build_mcp_manager(registry: Any = None) -> Any:
    if not MCP_AVAILABLE:
        return None
    return _LazyObject(lambda: _load_manager(registry))


def _config_state() -> tuple[bool, list[Any]]:
    try:
        from .mcp.config import load_mcp_configs  # noqa: PLC0415

        configs, diagnostics = load_mcp_configs()
        return bool(configs), list(diagnostics)
    except Exception:  # noqa: BLE001 - config failure must not hide configured MCP
        return True, []


def has_configured_mcp_servers() -> bool:
    """True when at least one MCP server config exists (cheap: config only)."""
    present, _diagnostics = _config_state()
    return present


def mcp_summary(service: Any) -> dict[str, Any]:
    """`/health` MCP summary without importing the SDK when no servers exist."""
    manager = getattr(service, "mcp", None)
    if manager is None:
        return dict(_DEFAULT_SUMMARY)
    if isinstance(manager, _LazyObject):
        present, diagnostics = _config_state()
        if not present and object.__getattribute__(manager, "_obj") is None:
            return {**_DEFAULT_SUMMARY, "loadDiagnostics": diagnostics}
    try:
        return {"success": True, **manager.summary()}
    except Exception:  # noqa: BLE001 - health must stay up if MCP is broken
        return {**_DEFAULT_SUMMARY, "loadDiagnostics": [str("MCP summary unavailable")]}
