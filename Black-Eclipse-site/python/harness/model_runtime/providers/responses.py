"""Native OpenAI Responses adapter (W13).

The Responses API is the same official endpoint as chat-completions but a
different wire shape. The adapter's only job is to select that shape and keep
the reasoning dial meaningful; construction stays in `models.build_chat_model`.

`preserve_reasoning` asks the API to return encrypted reasoning items. They are
provider-specific opaque blobs: `thinking.py` keeps them for a replay to the
same provider family and drops them (with a reason) for any other target.
"""

from __future__ import annotations

from typing import Any, Optional

from ..types import ReasoningRequest
from .openai import OpenAIAdapter, probe_openai_models


class ResponsesAdapter(OpenAIAdapter):
    """OpenAI's native Responses API, selected per provider row or per run."""

    kind = "openai_responses"

    def build(self, settings: Any) -> Any:
        # Force the Responses wire style regardless of what the caller left on
        # the row; the run's own explicit choice still wins when it says "chat".
        style = str(getattr(settings, "api_style", None) or "responses").lower()
        if style == "responses" and hasattr(settings, "model_copy"):
            settings = settings.model_copy(update={"api_style": "responses"})
        return super().build(settings)

    async def discover_models(self, settings) -> list[str]:  # type: ignore[override]
        # The Responses API and chat-completions share `GET /v1/models`.
        return await probe_openai_models(settings)

    def apply_reasoning(self, model: Any, reasoning: Optional[ReasoningRequest]) -> Any:
        # Same normalised dial and the same `max` -> `high` cap as chat-completions.
        return super().apply_reasoning(model, reasoning)


__all__ = ["ResponsesAdapter"]
