"""Non-finite floats must never reach SSE: JSON.parse rejects bare NaN."""

from __future__ import annotations

import asyncio
import json

from harness.code.execution import _bounded_outputs
from harness.json_safe import json_safe
from harness.run_stream import run_event_frames


def test_json_safe_replaces_non_finite_floats_recursively():
    value = {"a": float("nan"), "b": [1.0, float("inf"), {"c": float("-inf")}]}
    safe = json_safe(value)
    assert safe == {"a": None, "b": [1.0, None, {"c": None}]}
    json.dumps(safe, allow_nan=False)


def test_json_safe_handles_self_referential_and_shared_containers():
    cyclic_dict = {"ok": float("nan")}
    cyclic_dict["self"] = cyclic_dict
    cyclic_list = [1.0, float("inf")]
    cyclic_list.append(cyclic_list)
    shared = {"v": float("nan")}
    safe = json_safe({"d": cyclic_dict, "l": cyclic_list, "a": shared, "b": shared})
    assert safe["d"]["ok"] is None and safe["d"]["self"] == "[Circular]"
    assert safe["l"] == [1.0, None, "[Circular]"]
    assert safe["a"] == {"v": None} and safe["b"] == {"v": None}
    json.dumps(safe, allow_nan=False)


def test_bounded_outputs_handles_cyclic_result():
    cyclic = {"y": [1.0, float("nan")]}
    cyclic["self"] = cyclic
    out = _bounded_outputs({"result": cyclic})
    assert "[Circular]" in json.dumps(out, allow_nan=False)


def test_bounded_outputs_sanitizes_plotly_figures():
    out = _bounded_outputs({
        "result": float("nan"),
        "__plotly_figures__": [{"data": [{"y": [1.0, float("nan"), float("inf")]}]}],
    })
    text = json.dumps(out, allow_nan=False)
    assert "NaN" not in text and "Infinity" not in text
    assert out["__plotly_figures__"][0]["data"][0]["y"] == [1.0, None, None]


def test_run_stream_frames_are_standard_json():
    event = {
        "runId": "r1", "type": "analysis.completed", "seq": 1, "at": "now",
        "data": {"result": {"y": [1.0, float("nan")]}},
    }

    class Bus:
        def close_stream(self, run_id, queue):
            return None

    class Svc:
        bus = Bus()

        def list_events(self, run_id, since=0):
            return [event]

        def is_active(self, run_id):
            return False

    async def collect():
        return [frame async for frame in run_event_frames(Svc(), "r1", asyncio.Queue(), 0)]

    frames = asyncio.run(collect())
    assert frames
    assert "NaN" not in frames[0]
    payload = frames[0].split("data: ", 1)[1].strip()
    parsed = json.loads(payload)
    assert parsed["data"]["result"]["y"] == [1.0, None]
