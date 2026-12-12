"""Stream event finalizer for the Python harness SSE pipeline.

Modeled on CopilotKit's EventFinalizer: tracks open tool calls and terminal
run status as events flow through `iter_run_events`. If an upstream run exits
abnormally or is aborted mid-stream, `finalize()` emits compensating
`tool.call.end` / `tool.call.result` and terminal events so the frontend never
hangs with an orphaned spinner or half-open tool call.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .persistence import now_iso
from .run_timings import TERMINAL_EVENT_TYPES


@dataclass
class _OpenToolCall:
    tool_call_id: str
    name: str
    ended: bool = False
    has_result: bool = False


@dataclass
class EventFinalizer:
    """Tracks in-flight tool calls and terminal state for one run stream."""

    run_id: str
    _tool_calls: dict[str, _OpenToolCall] = field(default_factory=dict)
    _terminal_seen: bool = False

    def observe(self, event: dict[str, Any]) -> None:
        """Record an outgoing event before it is yielded to the SSE consumer."""
        etype = event.get("type")
        if etype in TERMINAL_EVENT_TYPES:
            self._terminal_seen = True
            return

        data = event.get("data") or {}
        if etype == "tool.call.start":
            tc_id = str(data.get("toolCallId") or "")
            if tc_id:
                self._tool_calls[tc_id] = _OpenToolCall(
                    tool_call_id=tc_id,
                    name=str(data.get("name") or ""),
                )
        elif etype == "tool.call.end":
            tc_id = str(data.get("toolCallId") or "")
            if tc_id in self._tool_calls:
                self._tool_calls[tc_id].ended = True
        elif etype == "tool.call.result":
            tc_id = str(data.get("toolCallId") or "")
            if tc_id in self._tool_calls:
                self._tool_calls[tc_id].ended = True
                self._tool_calls[tc_id].has_result = True

    def finalize(self, *, stopped: bool = False) -> list[dict[str, Any]]:
        """Return synthetic closing events for any unclosed tool calls or run."""
        closing: list[dict[str, Any]] = []
        ts = now_iso()

        for tc in self._tool_calls.values():
            if not tc.ended:
                closing.append({
                    "id": f"evt_{self.run_id}_fin_end_{tc.tool_call_id}",
                    "runId": self.run_id,
                    "type": "tool.call.end",
                    "seq": 0,
                    "at": ts,
                    "data": {
                        "toolCallId": tc.tool_call_id,
                        "name": tc.name,
                        "synthetic": True,
                    },
                    "transient": True,
                })
            if not tc.has_result:
                closing.append({
                    "id": f"evt_{self.run_id}_fin_res_{tc.tool_call_id}",
                    "runId": self.run_id,
                    "type": "tool.call.result",
                    "seq": 0,
                    "at": ts,
                    "data": {
                        "toolCallId": tc.tool_call_id,
                        "name": tc.name,
                        "status": "interrupted",
                        "result": None,
                        "synthetic": True,
                    },
                    "transient": True,
                })

        if not self._terminal_seen:
            closing.append({
                "id": f"evt_{self.run_id}_fin_terminal",
                "runId": self.run_id,
                "type": "run.cancelled" if stopped else "run.failed",
                "seq": 0,
                "at": ts,
                "data": {
                    "code": "STREAM_STOPPED" if stopped else "INCOMPLETE_STREAM",
                    "message": (
                        "Run stream stopped by client."
                        if stopped
                        else "Run stream ended without a terminal event."
                    ),
                    "synthetic": True,
                },
                "transient": True,
            })

        return closing


__all__ = ["EventFinalizer"]
