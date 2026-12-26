"""Per-provider runtime-context channel (W13).

The per-run context block (date/time, trading intent, UI focus, project brief…)
must not always ride as a trailing `system` message: OpenAI's newer APIs accept a
`developer` role, Anthropic/GLM conversations expect `system` at the head, and an
unknown OpenAI-compatible gateway is safest with a `user` message.

`context_role` is the ONE mapping; `build_context_message` is the ONE constructor.
The graph keeps the block in the same SLOT (after history, before the user turn),
so prompt-cache ordering is unchanged — only the role adapts.
"""

from __future__ import annotations

from typing import Any, Optional

from langchain_core.messages import BaseMessage, ChatMessage, HumanMessage, SystemMessage

#: Providers whose own API documents a `developer` role.
_DEVELOPER_PROVIDERS = frozenset({"openai", "azure-openai", "azure"})
#: Providers whose API takes a `system` instruction (mid-conversation included
#: for the ones that document it, e.g. GLM).
_SYSTEM_PROVIDERS = frozenset({"anthropic", "glm", "zhipu", "z-ai", "zai"})


def context_role(provider: str, *, kind: str = "", api_style: str = "", model: str = "") -> str:
    """`developer` | `system` | `user` for this provider's runtime context."""
    clean = str(provider or "").strip().lower()
    style = str(api_style or "").strip().lower()
    provider_kind = str(kind or "").strip().lower()
    model_lower = str(model or "").strip().lower()
    # Mid-conversation SystemMessages crash ChatAnthropic ("multiple non-consecutive
    # system messages") and are rejected/misplaced by Gemini; ride as a user turn.
    if provider_kind in ("anthropic", "google") or clean in _SYSTEM_PROVIDERS:
        return "user"
    # Legacy OpenAI/Azure models reject role="developer".
    if clean in _DEVELOPER_PROVIDERS and model_lower and any(
        model_lower.startswith(p) for p in ("gpt-3.5", "gpt-4-", "gpt-4 ")
    ):
        return "user"
    # The native Responses API is an OpenAI protocol and accepts `developer`.
    if style == "responses" or clean in _DEVELOPER_PROVIDERS:
        return "developer"
    return "user"


def build_context_message(text: str, role: str) -> BaseMessage:
    """The one channel constructor. Unknown roles degrade to `system`."""
    body = str(text or "")
    if role == "developer":
        return ChatMessage(role="developer", content=body)
    if role == "user":
        return HumanMessage(content=body)
    return SystemMessage(content=body)


def model_context_role(settings: Any) -> str:
    """The role for a `ModelSettings`, resolving the catalog `kind` when needed."""
    provider = str(getattr(settings, "provider", "") or "")
    kind = ""
    try:
        from ..models import PROVIDER_CATALOG  # noqa: PLC0415

        spec = PROVIDER_CATALOG.get(provider)
        kind = str(getattr(spec, "kind", "") or "") if spec is not None else ""
    except Exception:  # noqa: BLE001 - a catalog read must never break a run
        kind = ""
    return context_role(
        provider,
        kind=kind,
        api_style=str(getattr(settings, "api_style", "") or ""),
    )


def context_channel_name(settings: Any) -> str:
    """A short, stable label for telemetry/tests (e.g. `openai:developer`)."""
    provider = str(getattr(settings, "provider", "") or "") or "unknown"
    return f"{provider}:{model_context_role(settings)}"


__all__ = [
    "build_context_message",
    "context_channel_name",
    "context_role",
    "model_context_role",
]
