"""Unit tests for EclipseUIMiddleware (strip-and-restore + safe HITL resume)."""

from __future__ import annotations

from harness.ui_middleware import (
    CANCELLED_SENTINEL_KEY,
    ContextItem,
    ResumeEntry,
    build_resume_payload,
    inject_context_prompt,
    merge_tools,
    restore_frontend_tool_calls,
    strip_frontend_tool_calls,
)


def test_inject_context_prompt_appends_readable_items() -> None:
    prompt = inject_context_prompt(
        "You are Eclipse.",
        [ContextItem("Active tab", "order-flow"), {"description": "Symbol", "value": "AAPL"}],
    )
    assert "App Context:" in prompt
    assert "- Active tab: order-flow" in prompt
    assert "- Symbol: AAPL" in prompt


def test_merge_tools_filters_wildcard_and_duplicates() -> None:
    backend = [{"name": "get_quote"}]
    frontend = [{"name": "get_quote"}, {"name": "*"}, {"name": "navigate_tab"}]
    merged = merge_tools(backend, frontend)
    assert [t["name"] for t in merged] == ["get_quote", "navigate_tab"]


def test_strip_and_restore_frontend_tool_calls() -> None:
    calls = [
        {"id": "1", "name": "get_quote", "args": {"symbol": "AAPL"}},
        {"id": "2", "name": "navigate_tab", "args": {"tab": "home"}},
    ]
    split = strip_frontend_tool_calls(calls, {"navigate_tab"})
    assert [c["name"] for c in split.backend] == ["get_quote"]
    assert [c["name"] for c in split.frontend] == ["navigate_tab"]

    restored = restore_frontend_tool_calls(split.backend, split.frontend)
    assert [c["id"] for c in restored] == ["1", "2"]


def test_build_resume_payload_handles_single_multi_and_cancelled() -> None:
    assert build_resume_payload(
        [ResumeEntry("int_1", payload={"approved": True})],
        open_interrupt_ids=["int_1"],
    ) == {"approved": True}

    cancelled = build_resume_payload(
        [ResumeEntry("int_1", cancelled=True)],
        open_interrupt_ids=["int_1"],
    )
    assert cancelled["int_1"][CANCELLED_SENTINEL_KEY] is True

    multi = build_resume_payload(
        [ResumeEntry("int_1", payload="yes"), ResumeEntry("int_2", payload=None)],
        open_interrupt_ids=["int_1", "int_2"],
    )
    assert multi == {"int_1": "yes", "int_2": {"acknowledged": True}}
