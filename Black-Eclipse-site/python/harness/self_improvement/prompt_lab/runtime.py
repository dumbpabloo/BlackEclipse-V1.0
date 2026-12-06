"""Runtime application of a scoped Prompt Lab binding.

The graph owns the system prompt, so it is the only place a system block, full
system prompt or tool-guidance binding can be applied. This module is a small
adapter: no model, no activation, no write. An absent/disabled/unknown binding
returns the byte-identical base prompt.
"""

from __future__ import annotations

import os
from typing import Any, Mapping, Optional

from .binding import apply_prompt_binding


def _enabled(env: Optional[Mapping[str, str]] = None) -> bool:
    values = os.environ if env is None else env
    return str(values.get("HARNESS_PROMPT_BINDINGS", "on")).strip().lower() not in (
        "0", "off", "false", "no",
    )


def apply_runtime_prompt_binding(
    system_prompt: str,
    *,
    store: Any,
    agent_id: str,
    provider: Optional[str] = None,
    model: Optional[str] = None,
    context: Optional[Mapping[str, Any]] = None,
    env: Optional[Mapping[str, str]] = None,
) -> str:
    """Apply the most specific active binding for this run, or return base."""
    if not _enabled(env) or store is None:
        return system_prompt
    lookup = dict(context or {})
    lookup.setdefault("agent", str(agent_id or ""))
    if provider or model:
        lookup.setdefault("model_family", f"{provider or ''}/{model or ''}".strip("/"))
    try:
        from .store import PromptLabStore  # noqa: PLC0415

        bindings = PromptLabStore(store, ensure_schema=False).list_bindings()
    except Exception:  # noqa: BLE001 - no table/bad store means the base prompt
        return system_prompt
    try:
        return apply_prompt_binding(system_prompt, bindings, context=lookup)
    except Exception:  # noqa: BLE001 - a bad binding never breaks a run
        return system_prompt


__all__ = ["apply_runtime_prompt_binding"]
