"""MCP integration — lazy package facade.

Heavy modules (`client`, `manager`) import the optional MCP SDK (and its
OpenTelemetry dependency). Importing this package or a lightweight submodule
(`config`, `install_tools`, `approvals`) must not pull the SDK until a manager
or client is actually constructed; build the real objects through
`harness.mcp_lazy`, which calls back into these names on first use.
"""

from __future__ import annotations

import importlib
from typing import Any

_EXPORTS: dict[str, str] = {
    "MCPCallError": ".client",
    "MCPCallOutcome": ".client",
    "MCPClosedError": ".client",
    "MCPConnection": ".client",
    "MCPDiscoveredTool": ".client",
    "MCPError": ".client",
    "MCPProtocolError": ".client",
    "MCPSessionError": ".client",
    "MCPStartupError": ".client",
    "MCPTimeoutError": ".client",
    "EffectClass": ".config",
    "MCPConfigError": ".config",
    "MCPServerConfig": ".config",
    "config_path": ".config",
    "load_mcp_configs": ".config",
    "redact_secrets": ".config",
    "RetryBudget": ".lifecycle",
    "MCPManager": ".manager",
    "namespace_tool": ".naming",
    "normalize_input_schema": ".naming",
}

__all__ = list(_EXPORTS)


def __getattr__(name: str) -> Any:
    module_name = _EXPORTS.get(name)
    if module_name is not None:
        module = importlib.import_module(module_name, __name__)
        value = getattr(module, name)
        globals()[name] = value
        return value
    # Permit `from harness.mcp import <submodule>` without importing the SDK.
    try:
        return importlib.import_module(f".{name}", __name__)
    except ImportError as exc:
        raise AttributeError(name) from exc


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
