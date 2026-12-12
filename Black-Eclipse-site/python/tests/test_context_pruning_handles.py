"""A pruned metric/experiment result keeps the handle that pages it back."""

from __future__ import annotations

from langchain_core.messages import ToolMessage

from harness.context.pruning import prune_tool_messages


def _tool(name: str, content: str, call_id: str = "c1") -> ToolMessage:
    return ToolMessage(content=content, tool_call_id=call_id, name=name, id=f"m-{call_id}")


def test_a_pruned_result_preserves_the_handle_appended_at_the_end():
    content = "metric rows\n" * 400 + (
        '[FULL OUTPUT: 90000 chars. Call read_tool_output with id "tout_abc123def456" '
        "and offset 24000 to continue.]"
    )
    messages = [_tool("custom_metric_tool", content)]
    pruned, count = prune_tool_messages(messages, protect_last=0)
    assert count == 1
    assert "tout_abc123def456" in pruned[0].content
    assert "pruned tool result" in pruned[0].content


def test_a_metric_tool_is_compressed_not_blanked_and_keeps_the_handle():
    content = (
        "Metrics for exp_1:\n" + "k: v\n" * 900
        + '[FULL OUTPUT: 50000 chars. Call read_tool_output with id "tout_999aaa" '
        "and offset 24000 to continue.]"
    )
    messages = [_tool("calculate_metrics", content)]
    pruned, count = prune_tool_messages(messages, protect_last=0)
    assert count == 1
    assert "compressed tool result" in pruned[0].content
    assert "tout_999aaa" in pruned[0].content
    assert "Metrics for exp_1" in pruned[0].content
