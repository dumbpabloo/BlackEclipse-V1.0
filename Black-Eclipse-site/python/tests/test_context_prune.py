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


def test_acon_duplicate_tool_results_are_deduped_even_when_protected():
    """ACON: an earlier exact duplicate is replaced with a pointer to the newer copy."""
    payload = '{"ticker": "AAPL", "price": 225.4, "sourceUrl": "https://example.com/aapl"} ' * 20
    messages = [
        ToolMessage(content=payload, tool_call_id="c1", name="market_quote", id="lc_1"),
        ToolMessage(content="other " * 60, tool_call_id="c2", name="terminal", id="lc_2"),
        ToolMessage(content=payload, tool_call_id="c3", name="market_quote", id="lc_3"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=2)
    assert count == 1
    assert pruned[0].content.startswith("[pruned duplicate tool result: market_quote, same_as=c3")
    assert pruned[0].id == "lc_1"
    assert pruned[2].content == payload


def test_coact_action_cues_survive_pruning():
    """CoACT: durable handle IDs and error/exit-code cues survive observation masking."""
    body = (
        "running tests...\n"
        + ("log line\n" * 40)
        + "exit code: 1\n"
        + "[tool output tout_abcdef1234567890 | terminal | chars 0-12000 of 50000]\n"
    )
    messages = [
        ToolMessage(content=body, tool_call_id="c1", name="terminal", id="lc_1"),
        ToolMessage(content="recent", tool_call_id="c2", name="terminal", id="lc_2"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=1)
    assert count == 1
    assert pruned[0].content.startswith("[pruned tool result: terminal, original_chars=")
    assert "tout_abcdef1234567890" in pruned[0].content
    assert "exit code: 1" in pruned[0].content


def test_tool_code_computed_values_are_not_masked_by_pruning():
    """GX-1 computed EMA/RSI/ATR inside tool_code; masking that short result
    left the bot unable to report the numbers it had just computed."""
    computed = (
        '{"side":"BUY","cross":"2026-12-14T22:25:00","ema9":3664.762,'
        '"ema21":3664.675,"rsi":54.45,"atr":3.2681,"entry":3666.89,'
        '"stop":3660.35,"target":3676.69}'
    )
    messages = [
        ToolMessage(content=computed, tool_call_id="c1", name="tool_code", id="lc_1"),
        ToolMessage(content="old terminal output " * 40, tool_call_id="c2", name="terminal", id="lc_2"),
        ToolMessage(content="recent", tool_call_id="c3", name="terminal", id="lc_3"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=1)
    assert count == 1  # only the old terminal output is masked
    assert pruned[0].content == computed
    assert "pruned tool result: terminal" in pruned[1].content


def test_large_bridged_evidence_is_compressed_not_blanked():
    payload = "bar data " * 700 + "\nLAST BAR close=3664.87\n"
    messages = [
        ToolMessage(content=payload, tool_call_id="c1", name="tool_invoke", id="lc_1"),
        ToolMessage(content="recent", tool_call_id="c2", name="terminal", id="lc_2"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=1)
    assert count == 1
    assert pruned[0].content.startswith("[compressed tool result: tool_invoke")
    assert "LAST BAR close=3664.87" in pruned[0].content


def test_large_protected_finance_output_is_structurally_compressed_keeping_evidence():
    """Large protected finance/research outputs (>2.4k) are compressed while keeping provenance."""
    head = "SEC 10-K Filing Summary for ACME Corp\n" + ("H" * 380) + "\n"
    middle = (
        ("filler financial table row 12345.67\n" * 120)
        + '{"sourceUrl": "https://sec.gov/acme-10k", "recordId": "rec_99"}\n'
        + ("more filler row 98765.43\n" * 120)
    )
    tail = "\nCONCLUSION: Gross margin 42.1%." + ("T" * 220)
    full = head + middle + tail
    assert len(full) > 5_000

    messages = [
        ToolMessage(content=full, tool_call_id="c1", name="research_filing", id="lc_1"),
        ToolMessage(content="recent", tool_call_id="c2", name="market_quote", id="lc_2"),
    ]
    pruned, count = prune_tool_messages(messages, protect_last=1)
    assert count == 1
    compressed = pruned[0].content
    assert compressed.startswith("[compressed tool result: research_filing,")
    assert len(compressed) < len(full) // 3
    assert "SEC 10-K Filing Summary" in compressed
    assert "https://sec.gov/acme-10k" in compressed
    assert "Gross margin 42.1%" in compressed


async def test_strided_pruning_defers_small_batches_to_preserve_kv_cache():
    """Beyond Token Savings: defer 1-message prunes until stride or savings threshold."""
    from harness.context.pruning import maybe_prune_for_run

    events: list[tuple[str, dict]] = []

    class _Emitter:
        async def emit(self, event_type: str, data: dict):
            events.append((event_type, data))

    # 1 small prunable message (500 chars) + 4 protected recent messages -> below stride=4 and savings=6000
    small_msgs = [
        ToolMessage(content="x" * 500, tool_call_id="c0", name="terminal", id="lc_0"),
        *[
            ToolMessage(content="recent", tool_call_id=f"r{i}", name="terminal", id=f"lc_r{i}")
            for i in range(4)
        ],
    ]
    out, committed = await maybe_prune_for_run(small_msgs, _Emitter(), step=5, stride=4, min_savings_chars=6_000)
    assert committed == 0
    assert out[0].content == "x" * 500
    assert events[-1][1]["deferred"] is True
    assert events[-1][1]["pendingPruneCount"] == 1

    # 1 huge prunable message (8,000 chars) -> exceeds min_savings_chars=6000, commits immediately
    big_msgs = [
        ToolMessage(content="y" * 8_000, tool_call_id="c0", name="terminal", id="lc_0"),
        *[
            ToolMessage(content="recent", tool_call_id=f"r{i}", name="terminal", id=f"lc_r{i}")
            for i in range(4)
        ],
    ]
    out_big, committed_big = await maybe_prune_for_run(big_msgs, _Emitter(), step=6, stride=4, min_savings_chars=6_000)
    assert committed_big == 1
    assert out_big[0].content.startswith("[pruned tool result: terminal")
    assert events[-1][1]["deferred"] is False
    assert events[-1][1]["savedChars"] > 7_000
