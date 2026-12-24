"""Streaming usage accounting must not sum per-chunk usage_metadata."""

from __future__ import annotations

import pytest
from langchain_core.messages import AIMessageChunk

from harness.model_stream import ainvoke_streaming, merge_chunks
from harness.model_runtime.streaming import _stream_normalized


class _Emitter:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []
        self.deltas: list[str] = []

    async def emit(self, event_type: str, data=None):  # noqa: ANN001
        self.events.append((event_type, data or {}))
        return {"type": event_type, "data": data or {}}

    def emit_transient(self, event_type: str, data=None) -> None:  # noqa: ANN001
        if event_type == "model.delta":
            self.deltas.append(str((data or {}).get("text") or ""))


class _UsageRepeatingModel:
    """Every chunk repeats cumulative usage, as some OpenAI-compatible providers do."""

    async def astream(self, _messages):  # noqa: ANN001
        for index, text in enumerate(("Hel", "lo", " world")):
            yield AIMessageChunk(
                content=text,
                usage_metadata={
                    "input_tokens": 1000,
                    "output_tokens": index + 1,
                    "total_tokens": 1000 + index + 1,
                },
            )


def test_merge_chunks_does_not_sum_usage_metadata():
    a = AIMessageChunk(
        content="a",
        usage_metadata={"input_tokens": 100, "output_tokens": 1, "total_tokens": 101},
    )
    b = AIMessageChunk(
        content="b",
        usage_metadata={"input_tokens": 100, "output_tokens": 2, "total_tokens": 102},
    )
    merged = merge_chunks(a, b)
    assert merged.content == "ab"
    assert getattr(merged, "usage_metadata", None) is None


@pytest.mark.asyncio
async def test_ainvoke_streaming_reports_last_chunk_usage_not_sum():
    result = await ainvoke_streaming(
        _UsageRepeatingModel(),
        [],
        timeout_s=30.0,
        emitter=_Emitter(),
        finalizing=False,
        first_token_timeout_s=5.0,
        chunk_idle_timeout_s=5.0,
    )
    assert result.content == "Hello world"
    assert result.usage_metadata["input_tokens"] == 1000
    assert result.usage_metadata["output_tokens"] == 3
    assert result.usage_metadata["total_tokens"] == 1003


@pytest.mark.asyncio
async def test_runtime_stream_emits_last_chunk_usage_not_sum():
    events = [
        event
        async for event in _stream_normalized(_UsageRepeatingModel(), [], timeout_s=30.0)
    ]
    usage = [event.usage for event in events if event.type == "usage"]
    assert len(usage) == 1
    assert usage[0].input_tokens == 1000
    assert usage[0].output_tokens == 3
    assert usage[0].total_tokens == 1003
