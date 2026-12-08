"""Per-run latency summary: setup, TTFT and token cadence in ONE trace event."""

from __future__ import annotations

import os
import tempfile

import pytest

from harness.events import RunEmitter
from harness.persistence import AgentMemoryStore
from harness.run_timings import RunTimings, percentile


class FakeClock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def test_summary_measures_setup_ttft_and_cadence():
    clock = FakeClock()
    timings = RunTimings(clock)

    timings.observe("run.started", {})
    clock.advance(0.4)  # prompt/memory/surface assembly
    timings.observe("model.requested", {})
    clock.advance(0.9)  # provider latency
    timings.observe("model.first_token", {"ttftMs": 900})
    for _ in range(3):
        clock.advance(0.05)
        timings.observe("model.delta", {"text": "abc"})
    clock.advance(0.2)
    summary = timings.summary()

    assert summary["setupMs"] == 400
    assert summary["ttftMs"] == 900
    assert summary["firstDeltaMs"] == 1350
    assert summary["deltaCount"] == 3
    assert summary["streamedChars"] == 9
    assert summary["modelCalls"] == 1
    # Two observed gaps (50 ms, 50 ms) plus the gap into the first delta.
    assert summary["deltaGapP50Ms"] == 50
    assert summary["deltaGapMaxMs"] == 50
    assert summary["totalMs"] == 1650


def test_summary_measures_model_and_retrieval_time():
    timings = RunTimings()
    timings.observe("run.started", {}, at=0.0)
    timings.observe("model.requested", {}, at=0.5)
    timings.observe("model.completed", {}, at=2.0)  # 1 500 ms in the model
    timings.observe("retrieval.source_start", {"source": "VAULT"}, at=2.0)
    timings.observe("retrieval.source_unavailable", {"source": "VAULT"}, at=5.0)
    timings.observe("retrieval.source_start", {"source": "WEB"}, at=5.0)
    timings.observe("retrieval.source_ok", {"source": "WEB"}, at=5.5)
    summary = timings.summary(at=6.0)
    assert summary["modelMs"] == 1_500
    assert summary["retrievalAttempts"] == 2
    assert summary["retrievalMs"] == 3_500


def test_summary_omits_what_was_never_observed():
    timings = RunTimings(FakeClock())
    timings.observe("run.started", {})
    summary = timings.summary()
    assert "setupMs" not in summary
    assert "ttftMs" not in summary
    assert summary["deltaCount"] == 0


def test_summary_reports_the_cached_input_ratio_when_the_provider_did():
    timings = RunTimings(FakeClock())
    timings.observe("model.completed", {"promptTokens": 10_000, "cachedTokens": 7_500})
    timings.observe("model.completed", {"promptTokens": 2_000, "cachedTokens": 500})
    summary = timings.summary()
    assert summary["promptTokens"] == 12_000
    assert summary["cachedTokens"] == 8_000
    assert summary["cachedRatio"] == round(8_000 / 12_000, 4)


def test_a_provider_that_reports_no_usage_gets_no_invented_ratio():
    timings = RunTimings(FakeClock())
    timings.observe("model.completed", {})
    timings.observe("model.completed", {"promptTokens": 0, "cachedTokens": 5_000})
    summary = timings.summary()
    assert "cachedRatio" not in summary
    assert "cachedTokens" not in summary


def test_cached_tokens_can_never_exceed_the_prompt_they_belong_to():
    timings = RunTimings(FakeClock())
    timings.observe("model.completed", {"promptTokens": 1_000, "cachedTokens": 9_999})
    summary = timings.summary()
    assert summary["cachedTokens"] == 1_000
    assert summary["cachedRatio"] == 1.0


def test_percentile_interpolates_and_handles_small_samples():
    assert percentile([], 50) is None
    assert percentile([4.0], 95) == 4.0
    assert percentile([1.0, 2.0, 3.0], 50) == 2.0
    assert percentile([1.0, 2.0], 100) == 2.0


@pytest.fixture()
def store():
    directory = tempfile.mkdtemp(prefix="be-run-timings-")
    s = AgentMemoryStore(os.path.join(directory, "agent-memory.db"))
    yield s
    s.close()


@pytest.mark.asyncio
async def test_emitter_writes_one_run_timings_after_the_terminal_event(store):
    store.create_run("run_t", "a", {"query": "x"})
    emitter = RunEmitter("run_t", store)

    await emitter.emit("run.started", {"maxSteps": 4})
    await emitter.emit("model.requested", {"step": 1})
    await emitter.emit("model.first_token", {"ttftMs": 250})
    emitter.emit_transient("model.delta", {"text": "Hello"})
    emitter.emit_transient("model.delta", {"text": " world"})
    await emitter.emit("run.completed", {"status": "completed"})
    # A second terminal event must not write a second summary.
    await emitter.emit("run.completed", {"status": "completed"})

    persisted = store.list_events("run_t")
    types = [e["type"] for e in persisted]
    assert types.count("run.timings") == 1
    assert types.index("run.timings") > types.index("run.completed")
    # Token deltas stay live-only; the summary carries their cadence instead.
    assert "model.delta" not in types

    summary = next(e for e in persisted if e["type"] == "run.timings")["data"]
    assert summary["ttftMs"] == 250
    assert summary["deltaCount"] == 2
    assert summary["streamedChars"] == 11
    assert "setupMs" in summary

def test_code_mode_summary_is_aggregated_from_tool_events():
    timings = RunTimings()
    timings.observe("run.started", {}, at=0.0)
    timings.observe("tool.completed", {
        "name": "tool_code",
        "codeMode": {"codeCalls": 1, "bridgedToolCalls": 6, "durationMs": 480},
    }, at=1.0)
    timings.observe("tool.completed", {
        "name": "tool_code",
        "codeMode": {"codeCalls": 1, "bridgedToolCalls": 2, "durationMs": 120},
    }, at=2.0)
    summary = timings.summary(at=3.0)
    assert summary["codeMode"] == {
        "programs": 2, "bridgedToolCalls": 8, "durationMs": 600,
    }


def test_an_ordinary_run_has_no_code_mode_block():
    timings = RunTimings()
    timings.observe("run.started", {}, at=0.0)
    timings.observe("tool.completed", {"name": "market_get_quote"}, at=1.0)
    assert "codeMode" not in timings.summary(at=2.0)

