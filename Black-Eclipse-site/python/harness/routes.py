"""Router registry with lazy group loading.

All route groups are declared here rather than imported in ``main.py`` so
importing the app does not import every subsystem. Eager groups are registered
at app creation; lazy groups are imported and mounted the first time a request
for their first path segment arrives (or when ``/openapi.json`` is generated).
A group's routers stay in their original registration order when loaded.
"""

from __future__ import annotations

import importlib
import threading
from typing import Any

_SPEC = tuple[str, str]

# Original `main.py` order for groups that are cheap or whose ordering matters
# to existing route matching (wildcard routes, helpers used by `/health`, or
# boot-critical chat/session endpoints). All other routers live in `LAZY_GROUPS`
# and are imported on first request to keep cold boot fast and RSS lean.
EAGER_ROUTERS: list[_SPEC] = [
    ("agent_presets", "router"),
    ("auth", "router"),
    ("application", "router"),
    ("runs", "router"),
    ("browser", "router"),
    ("events", "router"),
    ("security", "router"),
    ("sessions", "router"),
    ("recovery", "router"),
    ("runtime", "router"),
]

# First path segment -> router specs in the order they would have been mounted.
_LAZY_SAME = (
    "personas", "a2a", "team", "conversations", "advisory", "canvas", "charts",
    "delegations", "sandbox", "dynamic", "execution", "fabric", "financial", "git",
    "jobs", "market", "observability", "orchestration", "portfolio", "ledger",
    "trading", "projects", "skills", "tasks", "terminal", "ui", "workspace",
    "artifacts", "presentations", "notebook", "channels", "computer", "evaluation",
    "grants", "graphs", "learning", "mcp", "ml", "openbb", "plugins", "sod",
    "options", "paper", "gallery", "research", "experiments", "search", "sources",
    "provenance", "video", "visuals", "capabilities",
)
LAZY_GROUPS: dict[str, list[_SPEC]] = {
    **{name: [(name, "router")] for name in _LAZY_SAME},
    "chart-tools": [("chart_tools", "router")],
    "automations": [("automation", "router"), ("bot_trading", "router")],
    "code": [("code", "router"), ("code_intel", "router")],
    "kernel": [("kernel_ui", "router")],
    "finance-guardrails": [("finance_guardrails", "router")],
    "eclipse-memory": [("memory", "router")],
    "memory-providers": [("memory", "router")],
    "voice": [("transcription", "router")],
    "autonomy": [("research_mode", "router"), ("autonomy", "router")],
    "goals": [("autonomy", "router")],
    "loops": [("autonomy", "router")],
    "onboarding": [("skills", "router")],
    "skill-bundles": [("skills", "router")],
    "plans": [("tasks", "router")],
    "criteria": [("tasks", "router")],
    "acp": [("harness_runtime", "router")],
    "agent-sessions": [("harness_runtime", "router")],
    "agui": [("harness_runtime", "router")],
    "ownership": [("harness_runtime", "router")],
    "queue": [("harness_runtime", "router")],
    "eval": [("eval_gates", "router")],
    "evolution": [("evolution", "router"), ("evolution_corpus", "router"), ("evolution_memory", "router")],
    "graph": [("graph_assets", "router")],
    "quant": [
        ("quant", "router"), ("quant_reports", "router"), ("quant_desk", "router"),
        ("quant_research", "router"), ("quant_live", "router"), ("quant_system", "router"),
        ("venues", "router"),
    ],
    "share": [("sharing", "router")],
    "shares": [("sharing", "router")],
    "research-data": [("research_data", "router")],
}

ALL_LAZY: list[_SPEC] = list(dict.fromkeys(spec for specs in LAZY_GROUPS.values() for spec in specs))
_loaded: set[tuple[str, str]] = set()
_load_lock = threading.Lock()


def _include(app: Any, spec: _SPEC) -> None:
    key = (spec[0], spec[1])
    if key in _loaded:
        return
    module = importlib.import_module(f".routers.{spec[0]}", __package__)
    app.include_router(getattr(module, spec[1]))
    _loaded.add(key)


def _load_specs(app: Any, specs: list[_SPEC]) -> None:
    for spec in specs:
        _include(app, spec)


class LazyRouterMiddleware:
    """Import a deferred router group before the request is routed."""

    def __init__(self, app: Any, *, fastapi_app: Any) -> None:
        self.app = app
        self.fastapi_app = fastapi_app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope.get("type") in ("http", "websocket"):
            path = str(scope.get("path") or "")
            first = path.split("/", 2)[1] if path.startswith("/") else ""
            if first in LAZY_GROUPS:
                key = (first, first)
                if key not in _loaded_keys:
                    with _load_lock:
                        if key not in _loaded_keys:
                            _load_specs(self.fastapi_app, LAZY_GROUPS[first])
                            _loaded_keys.add(key)
        await self.app(scope, receive, send)


_loaded_keys: set[tuple[str, str]] = set()
_orig_openapi: Any = None


def install_routes(app: Any) -> None:
    """Mount eager routers, lazy middleware, and load all routers for OpenAPI."""
    global _orig_openapi
    _load_specs(app, EAGER_ROUTERS)
    app.add_middleware(LazyRouterMiddleware, fastapi_app=app)
    # Generating the OpenAPI schema needs every path present: materialize all
    # deferred groups first, then delegate to FastAPI's cached schema builder.
    if _orig_openapi is None:
        _orig_openapi = app.openapi

    def _openapi() -> dict[str, Any]:
        for segment, specs in LAZY_GROUPS.items():
            key = (segment, segment)
            if key not in _loaded_keys:
                with _load_lock:
                    if key not in _loaded_keys:
                        for spec in specs:
                            _include(app, spec)
                        _loaded_keys.add(key)
        return _orig_openapi()

    app.openapi = _openapi  # type: ignore[method-assign]
