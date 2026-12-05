"""Dependency preflight for a tool call — refuse an unmet prerequisite.

The known failure class this closes: a compute/format tool is called before the
retrieval that produces its input ("compute before fetch"). A model cannot be
trusted to serialize the calls, so the runtime checks two EXPLICIT signals before
a call is dispatched:

  * a declared prerequisite: `ToolDefinition.requires = ("market_get_prices",)`;
  * an explicit output reference in an argument: `"$tool:market_get_prices"`
    (also `@tool:` / `tool://`). This is the convention a multi-step tool or a
    future MCP adapter can use instead of hand-building a static declaration.

Both are intentionally explicit. The preflight does NOT guess a dependency from
an argument's shape: a compute tool with user-supplied numbers is legitimate and
must not be blocked. Only a declared requirement or a literal tool reference can
trip it.

Satisfaction comes from the run's persisted tool executions (a successful prior
call) plus calls EARLIER IN THE SAME MODEL TURN. The tool turn dispatches calls
in the order the model issued them, so an earlier sibling is a valid prerequisite
even though no result is persisted yet. A blocked call does not satisfy anything
and is never added to the available set.
"""

from __future__ import annotations

import re
from typing import Any, Iterable

#: A literal output reference. Kept narrow on purpose: an ordinary argument that
#: merely mentions a tool name is not a dependency.
_REFERENCE_RE = re.compile(r"(?:\$tool:|@tool:|tool://)([a-z0-9_]{1,64})", re.IGNORECASE)


def referenced_tools(value: Any) -> set[str]:
    """Every `$tool:<name>` reference anywhere in a (nested) argument value."""
    found: set[str] = set()
    if isinstance(value, str):
        found.update(match.group(1).lower() for match in _REFERENCE_RE.finditer(value))
    elif isinstance(value, dict):
        for key, item in value.items():
            found.update(referenced_tools(key))
            found.update(referenced_tools(item))
    elif isinstance(value, (list, tuple, set)):
        for item in value:
            found.update(referenced_tools(item))
    return found


def declared_requirements(registry: Any, name: str) -> tuple[str, ...]:
    """The prerequisites a tool declares, or () when it declares none."""
    tool = registry.get(name) if hasattr(registry, "get") else None
    raw = getattr(tool, "requires", ()) or ()
    if isinstance(raw, str):  # a single declared name is accepted
        raw = (raw,)
    return tuple(str(item).strip().lower() for item in raw if str(item).strip())


def unmet_requirements(
    registry: Any,
    name: str,
    args: Any,
    available: Iterable[str],
) -> list[str]:
    """The declared/referenced prerequisites that have NOT completed yet.

    Empty means the call may proceed. The tool's own name is ignored, and a
    requirement is satisfied when it appears in `available` (prior successful
    executions plus earlier same-turn calls).
    """
    have = {str(item).strip().lower() for item in available}
    required = set(declared_requirements(registry, name))
    required.update(referenced_tools(args))
    required.discard(str(name).strip().lower())
    return sorted(item for item in required if item and item not in have)


def preflight_message(name: str, unmet: list[str]) -> str:
    """The ToolMessage content when a call is refused for an unmet prerequisite."""
    needed = ", ".join(f"`{item}`" for item in unmet)
    return (
        f"Tool {name!r} was NOT run: it requires {needed} to complete first, and no "
        "successful result for it exists in this run. Call the prerequisite tool "
        "first, then retry this call with its actual output. Do not invent the "
        "missing value."
    )


__all__ = [
    "declared_requirements",
    "preflight_message",
    "referenced_tools",
    "unmet_requirements",
]
