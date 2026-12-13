"""Replaceable AgentLoop service seam (`ctx.agent_loop`).

Wraps the default `graph.py` loop behind a thin registry so plugins and
per-session presets can register, select, and cleanly unload alternative agent
loops without mutating the `graph.py` monolith.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Optional, Protocol


class AgentLoopRunner(Protocol):
    def __call__(self, *args: Any, **kwargs: Any) -> Any: ...


@dataclass(frozen=True)
class RegisteredAgentLoop:
    name: str
    runner: AgentLoopRunner
    plugin_id: str = "builtin"
    description: str = ""


class AgentLoopService:
    """Registry of named agent loops with reversible registration."""

    def __init__(self, default_name: str = "default") -> None:
        self._loops: dict[str, RegisteredAgentLoop] = {}
        self._default_name = default_name

    def register(
        self,
        name: str,
        runner: AgentLoopRunner,
        *,
        plugin_id: str = "builtin",
        description: str = "",
        replace: bool = False,
    ) -> Callable[[], None]:
        if not name or not callable(runner):
            raise ValueError("an agent loop requires a non-empty name and callable runner")
        existing = self._loops.get(name)
        if existing is not None and not replace:
            raise ValueError(f"agent loop {name!r} is already registered")
        entry = RegisteredAgentLoop(
            name=name,
            runner=runner,
            plugin_id=plugin_id,
            description=description,
        )
        self._loops[name] = entry

        def dispose() -> None:
            if self._loops.get(name) is entry:
                if existing is None:
                    self._loops.pop(name, None)
                else:
                    self._loops[name] = existing

        return dispose

    def get(self, name: Optional[str] = None) -> RegisteredAgentLoop:
        target = name or self._default_name
        entry = self._loops.get(target)
        if entry is None:
            raise KeyError(f"unknown agent loop {target!r}")
        return entry

    def names(self) -> list[str]:
        return sorted(self._loops)

    def describe(self) -> list[dict[str, Any]]:
        return [
            {
                "name": item.name,
                "pluginId": item.plugin_id,
                "description": item.description,
                "default": item.name == self._default_name,
            }
            for item in self._loops.values()
        ]


__all__ = ["AgentLoopRunner", "AgentLoopService", "RegisteredAgentLoop"]
