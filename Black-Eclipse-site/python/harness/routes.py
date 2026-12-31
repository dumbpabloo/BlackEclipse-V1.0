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
# to existing route matching (wildcard routes, helpers used by `/health`).
EAGER_ROUTERS: list[_SPEC] = [
    ("agent_presets", "router"),
    ("auth", "router"),
    ("personas", "router"),
    ("a2a", "router"),
    ("team", "router"),
    ("conversations", "router"),
    ("advisory", "router"),
    ("application", "router"),
    ("canvas", "router"),
    ("charts", "router"),
    ("chart_tools", "router"),
    ("automation", "router"),
    ("bot_trading", "router"),
    ("code", "router"),
    ("delegations", "router"),
    ("code_intel", "router"),
    ("runs", "router"),
    ("sandbox", "router"),
    ("browser", "router"),
    ("events", "router"),
    ("dynamic", "router"),
    ("kernel_ui", "router"),
    ("execution", "router"),
    ("fabric", "router"),
    ("financial", "router"),
    ("finance_guardrails", "router"),
    ("git", "router"),
    ("jobs", "router"),
    ("market", "router"),
    ("memory", "router"),
    ("observability", "router"),
    ("orchestration", "router"),
    ("portfolio", "router"),
    ("ledger", "router"),
    ("trading", "router"),
    ("transcription", "router"),
    ("projects", "router"),
    ("research_mode", "router"),
    ("security", "router"),
    ("sessions", "router"),
    ("skills", "router"),
    ("tasks", "router"),
    ("terminal", "router"),
    ("ui", "router"),
    ("workspace", "router"),
    ("recovery", "router"),
    ("runtime", "router"),
    ("autonomy", "router"),
    ("harness_runtime", "router"),
]

# First path segment -> router specs in the order they would have been mounted.
LAZY_GROUPS: dict[str, list[_SPEC]] = {
    "artifacts": [("artifacts", "router")],
    "presentations": [("presentations", "router")],
    "notebook": [("notebook", "router")],
    "channels": [("channels", "router")],
    "computer": [("computer", "router")],
    "evaluation": [("evaluation", "router")],
    "eval": [("eval_gates", "router")],
    "evolution": [
        ("evolution", "router"),
        ("evolution_corpus", "router"),
        ("evolution_memory", "router"),
    ],
    "grants": [("grants", "router")],
    "graph": [("graph_assets", "router")],
    "graphs": [("graphs", "router")],
    "learning": [("learning", "router")],
    "mcp": [("mcp", "router")],
    "ml": [("ml", "router")],
    "openbb": [("openbb", "router")],
    "plugins": [("plugins", "router")],
    "sod": [("sod", "router")],
    "quant": [
        ("quant", "router"),
        ("quant_reports", "router"),
        ("quant_desk", "router"),
        ("quant_research", "router"),
        ("quant_live", "router"),
        ("quant_system", "router"),
        ("venues", "router"),
    ],
    "options": [("options", "router")],
    "paper": [("paper", "router")],
    "gallery": [("gallery", "router")],
    "share": [("sharing", "router")],
    "shares": [("sharing", "router")],
    "research": [("research", "router")],
    "experiments": [("experiments", "router")],
    "research-data": [("research_data", "router")],
    "search": [("search", "router")],
    "sources": [("sources", "router")],
    "provenance": [("provenance", "router")],
    "video": [("video", "router")],
    "visuals": [("visuals", "router")],
    "capabilities": [("capabilities", "router")],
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
        if scope.get("type") == "http":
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
