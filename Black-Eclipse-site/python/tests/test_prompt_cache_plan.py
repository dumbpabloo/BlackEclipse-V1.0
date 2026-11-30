"""W2.6: provider-gated prompt cache plan + marker application."""

from __future__ import annotations

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

from harness.prompt_segments import (
    PromptCachePlan,
    apply_cache_markers,
    build_cache_plan,
    build_prompt_plan,
)


def _plan(provider: str = "anthropic"):
    return build_prompt_plan(
        system_prompt="You are Eclipse Agent.",
        agent_id="eclipse-agent",
        tool_names=["memory", "session_search"],
        user_message="hello",
        provider=provider,
    )


def test_anthropic_gets_up_to_four_cache_points():
    plan = _plan("anthropic")
    assert plan.cache_plan is not None
    assert plan.cache_plan.marker_kind == "anthropic_ephemeral"
    assert plan.cache_plan.marker_count == 3  # system_policy, agent_identity, tool_schemas
    assert "system_policy" in plan.cache_plan.stable_segment_ids
    assert "system_policy" in plan.cache_plan.cache_points
    assert len(plan.cache_plan.cache_points) <= 4


def test_openai_compatible_gets_prefix_ordering_only():
    plan = _plan("openai")
    assert plan.cache_plan.marker_kind == "openai_prefix"
    assert plan.cache_plan.marker_count == 0
    assert plan.cache_plan.cache_points == ("prefix",)


def test_google_names_its_implicit_cache_point():
    plan = _plan("google")
    assert plan.cache_plan.marker_kind == "google_implicit"
    assert plan.cache_plan.marker_count == 0
    assert plan.cache_plan.cache_points == ("implicit",)


def test_unknown_provider_gets_no_marker():
    plan = _plan("some-new-provider")
    assert plan.cache_plan.marker_kind == "none"
    assert plan.cache_plan.marker_count == 0


def test_markers_fill_up_to_the_provider_breakpoint_budget():
    plan = _plan("anthropic")
    messages = [
        SystemMessage(content="stable policy"),
        SystemMessage(content="profile"),
        SystemMessage(content="skill"),
        AIMessage(content="a"),
        HumanMessage(content="q"),
    ]
    marked = apply_cache_markers(messages, plan.cache_plan)
    assert isinstance(marked[0].content, list)
    assert marked[0].content[0]["cache_control"] == {"type": "ephemeral"}
    assert marked[0].content[0]["text"] == "stable policy"
    assert isinstance(marked[1].content, list)
    assert isinstance(marked[2].content, list)
    assert marked[3].content == "a"  # non-system history untouched
    assert marked[4].content == "q"  # the user turn is never marked
    # Anthropic allows at most four breakpoints; the plan never exceeds it.
    assert plan.cache_plan.marker_count <= 4
    # The input is not mutated.
    assert messages[0].content == "stable policy"


def test_marker_is_idempotent():
    plan = _plan("anthropic")
    messages = [SystemMessage(content="stable policy"), HumanMessage(content="q")]
    once = apply_cache_markers(messages, plan.cache_plan)
    twice = apply_cache_markers(once, plan.cache_plan)
    assert twice[0].content == once[0].content


def test_no_marker_for_non_anthropic_providers():
    for provider in ("openai", "google", "ollama", "unknown"):
        plan = _plan(provider)
        messages = [SystemMessage(content="policy"), HumanMessage(content="q")]
        marked = apply_cache_markers(messages, plan.cache_plan)
        assert marked[0].content == "policy"


def test_direct_provider_shorthand_is_capability_gated():
    messages = [SystemMessage(content="policy"), HumanMessage(content="q")]
    direct = apply_cache_markers(
        [SystemMessage(content="policy"), SystemMessage(content="profile"), HumanMessage(content="q")],
        provider="anthropic",
    )
    assert isinstance(direct[0].content, list) and isinstance(direct[1].content, list)
    assert apply_cache_markers(messages, provider="google")[0].content == "policy"


def test_cache_plan_is_serialised_without_content():
    payload = build_cache_plan("anthropic", _plan("anthropic")).to_dict()
    assert payload["markerKind"] == "anthropic_ephemeral"
    assert payload["markerCount"] == 3
    assert payload["cachePoints"]
    assert "You are Eclipse Agent" not in str(payload)


def test_plan_without_provider_has_no_cache_plan():
    plan = build_prompt_plan(system_prompt="s", agent_id="a", user_message="u")
    assert plan.cache_plan is None
    assert PromptCachePlan(provider="x").marker_kind == "none"

# ── W25: five layers and real boundary placement ────────────────────────────

def test_the_plan_exposes_five_named_layers():
    plan = _plan("anthropic")
    layers = plan.layers()
    assert [layer["id"] for layer in layers] == ["L0", "L1", "L2", "L3", "L4"]
    assert [layer["label"] for layer in layers] == [
        "static", "project", "capability", "history", "turn",
    ]
    assert [layer["cacheable"] for layer in layers] == [True, True, True, False, False]
    assert layers[0]["segments"] == ["system_policy", "agent_identity", "tool_schemas"]
    assert plan.to_dict()["layers"][1]["id"] == "L1"


def test_markers_land_on_layer_ends_including_the_history_tail():
    from langchain_core.messages import HumanMessage, SystemMessage

    plan = PromptCachePlan(
        provider="anthropic", marker_count=4, marker_kind="anthropic_ephemeral",
    )
    messages = [
        SystemMessage(content="policy"),      # L0
        SystemMessage(content="profile"),     # L1
        SystemMessage(content="skills"),      # L2
        HumanMessage(content="earlier turn"), # L3 tail
        SystemMessage(content="run date"),    # L4
        HumanMessage(content="now"),          # L4 user
    ]
    marked = apply_cache_markers(messages, plan)
    for index in (0, 1, 2, 3):
        assert isinstance(marked[index].content, list), index
        assert marked[index].content[0]["cache_control"] == {"type": "ephemeral"}
    # The volatile turn is never marked.
    assert marked[4].content == "run date"
    assert marked[5].content == "now"
    assert plan.marker_count <= 4


def test_a_tool_call_message_is_never_chosen_as_the_history_tail():
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    plan = _plan("anthropic")
    messages = [
        SystemMessage(content="policy"),
        SystemMessage(content="profile"),
        SystemMessage(content="skills"),
        AIMessage(content="", tool_calls=[{"name": "x", "args": {}, "id": "1"}]),
        SystemMessage(content="run date"),
        HumanMessage(content="now"),
    ]
    marked = apply_cache_markers(messages, plan.cache_plan)
    assert marked[3].content == ""
    assert marked[3].tool_calls

