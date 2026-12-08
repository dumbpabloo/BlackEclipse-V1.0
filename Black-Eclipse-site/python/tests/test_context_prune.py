"""W2: prune old tool output without losing evidence/provenance."""

from __future__ import annotations

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.graph.message import add_messages

from harness.checkpoint_io import dedupe_tool_messages
from harness.context.pruning import prune_tool_messages


def test_prune_old_tool_results_keeps_last_and_evidence():
    messages = [
        HumanMessage(content="q"),
        ToolMessage(content="old code output " * 100, tool_call_id="c1", name="terminal"),
        ToolMessage(content='{"handles":["a"]} ' * 100, tool_call_id="c2", name="get_quote"),
        ToolMessage(content="recent " * 100, tool_call_id="c3", name="patch"),
        AIMessage(content="answer"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=1)
    assert count == 1
    assert "pruned tool result" in pruned[1].content
    assert "handles" in pruned[2].content
    assert "recent" in pruned[3].content


def test_prune_is_a_noop_for_short_context():
    messages = [ToolMessage(content="short", tool_call_id="c1", name="terminal")]
    pruned, count = prune_tool_messages(messages)
    assert count == 0
    assert pruned[0].content == "short"


def test_pruned_message_keeps_its_id_so_add_messages_replaces_not_appends():
    """The duplicate-tool-result regression: `GraphState.messages` uses
    LangGraph's `add_messages`, which replaces by message id. A pruned
    replacement without the original id is appended, so every step grows the
    conversation with another copy of the same tool result."""
    human = HumanMessage(content="q", id="lc_human")
    original = ToolMessage(
        content="old output " * 100, tool_call_id="c1", name="terminal", id="lc_tool",
    )
    state = [human, original]

    pruned, count = prune_tool_messages(state, protect_last=0)
    assert count == 1
    assert pruned[1].id == "lc_tool"
    assert "pruned tool result" in pruned[1].content

    merged = add_messages(state, pruned)
    assert len(merged) == 2
    assert merged[1].content.startswith("[pruned tool result")


def test_pruned_message_without_a_runtime_id_still_gets_a_stable_id():
    original = ToolMessage(content="old output " * 100, tool_call_id="c1", name="terminal")
    pruned, _ = prune_tool_messages([original], protect_last=0)
    assert pruned[0].id  # stable fallback, never None
    assert pruned[0].id == prune_tool_messages([original], protect_last=0)[0][0].id


def test_repeated_prune_turns_do_not_grow_the_conversation():
    """Simulates the graph's prune-and-merge loop. Before the id fix each pass
    appended a duplicate of every old tool result, so the list grew by more than
    the two messages a step actually adds."""
    state = [HumanMessage(content="q", id="lc_h")]
    for step in range(1, 6):
        ai = AIMessage(content="", id=f"lc_ai{step}")
        tool = ToolMessage(
            content="tool output " * 100,
            tool_call_id=f"c{step}", name="terminal", id=f"lc_t{step}",
        )
        state = add_messages(state, [ai, tool])

        pruned, _ = prune_tool_messages(state, protect_last=1)
        state = add_messages(state, pruned)

        assert len(state) == 1 + step * 2
        assert len({message.id for message in state}) == len(state)


def test_dedupe_keeps_the_longest_copy_per_tool_call_on_resume():
    placeholder = ToolMessage(
        content="[pruned tool result]", tool_call_id="c1", name="terminal", id="lc_a",
    )
    original = ToolMessage(
        content="full output " * 100, tool_call_id="c1", name="terminal", id="lc_b",
    )
    other = ToolMessage(content="x", tool_call_id="c2", name="terminal", id="lc_c")
    out = dedupe_tool_messages([placeholder, original, other])
    assert [message.id for message in out] == ["lc_b", "lc_c"]


def test_discovery_results_are_never_pruned():
    """Searching, getting the schema pruned, and searching again was the visible
    loop. The schema that answers a search must survive the prune stage."""
    messages = [
        ToolMessage(
            content='{"tools": [{"name": "sdk_theme_apply", ...}]} ' * 100,
            tool_call_id="c1", name="tool_search", id="lc_search",
        ),
        ToolMessage(content="short", tool_call_id="c2", name="terminal", id="lc_term"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=0)
    assert count == 0
    assert pruned[0].content.startswith('{"tools"')
