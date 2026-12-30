"""The answer contract: prompt size, triage, shapes and JIT surface guides.

The base prompt is the product's most expensive instruction surface. These
tests pin the properties that keep it an answer brief instead of a rulebook:

  * it stays small (a deliberate ceiling; raised to 21k when the ML-figure
    guidance landed, and only with a recorded reason);
  * it opens on triage and the answer shape, not on specialist tooling;
  * specialist how-to lives in `prompt_guides` and loads only when its surface
    is bound;
  * every honesty and surface-honesty marker the runtime depends on survives.
"""

from __future__ import annotations

from harness.prompt_guides import apply_bound_guides, guide_keys
from harness.prompts import ECLIPSE_AGENT_SYSTEM_PROMPT as PROMPT
from harness.response_mode import response_mode_prompt_block, classify_response_mode


def test_prompt_stays_an_answer_brief():
    # 22k since the compact-fence/chart-contract guidance (2026-12-12); every
    # earlier raise needs the same justification, not silent drift.
    # 2026-12-23: raised to 23k / 3,700 words for the progress-line rule and the
    # attachment/trading guidance already in the prompt.
    # 2026-12-26: raised to 23.7k for the analytical-framing/retrieval-escalation
    # guidance (renamed Fiduciary block + multi-route public-source escalation).
    # 2026-12-30: raised to 25k / 3,900 words for the honest-pushback guidance
    # (disagree & deliver, verified-evidence pushback, override/risk-blind cases).
    assert len(PROMPT) <= 25_000, f"base prompt grew to {len(PROMPT)} chars"
    assert len(PROMPT.split()) <= 3_900, "base prompt grew past its word budget"


def test_prompt_opens_with_triage_answer_first_and_shapes():
    for marker in (
        "# Request triage",
        "# Answer first",
        "# Worked shapes",
        "## Clarity and readability",
        "A question never becomes a research task",
        "The FIRST sentence answers the request",
        "Stop when the shape is satisfied",
        "use `##` headings and short sections",
    ):
        assert marker in PROMPT, f"answer contract marker missing: {marker}"


def test_prompt_keeps_the_honesty_and_authority_markers():
    for marker in (
        "# Evidence",
        "# Inputs and authority",
        "# Market data semantics",
        "[attached:",
        "system policy",
        "conversation history",
        "UNAVAILABLE",
        "SIMULATED",
        "not a licensed financial advisor",
    ):
        assert marker.lower() in PROMPT.lower(), f"honesty marker missing: {marker}"
    assert "run instructions" not in PROMPT


def test_specialist_howto_is_not_in_the_base_head():
    for moved in (
        "## Computer Use",
        "## Pages, widgets",
        "## Machine learning",
        "## Quant research",
        "## MCP tools",
        "## Browser automation",
    ):
        assert moved not in PROMPT, f"specialist block still in the head: {moved}"


def test_a_plain_finance_surface_adds_no_specialist_guide():
    keys = guide_keys({"get_quote", "finance_metrics", "clarify"})
    assert keys == ()
    assert apply_bound_guides(PROMPT, {"get_quote"}) == PROMPT


def test_a_query_word_alone_never_loads_a_guide():
    # Surface honesty: the guide follows the BOUND tool, not the wording.
    assert guide_keys({"get_quote"}) == ()
    assert apply_bound_guides(PROMPT, {"get_quote"}) == PROMPT


def test_bound_surfaces_load_only_their_guides():
    ui = guide_keys({"ui_get_current_page", "computer_use"})
    assert "ui" in ui and "computer" in ui and "ml" not in ui
    desktop_only = guide_keys({"computer_use"})
    assert desktop_only == ("computer",)


def test_guide_block_is_idempotent_and_bounded(monkeypatch):
    composed = apply_bound_guides(PROMPT, {"ui_get_current_page"})
    assert composed.count("## Bound-surface guides") == 1
    assert apply_bound_guides(composed, {"ui_get_current_page"}) == composed
    import harness.prompt_guides as pg

    monkeypatch.setattr(pg, "MAX_GUIDE_CHARS", 100)
    assert pg.apply_bound_guides(PROMPT, {"ui_get_current_page"}) == PROMPT


def test_the_response_plan_keeps_the_verdict_in_prose():
    block = response_mode_prompt_block(classify_response_mode("compare BTC and ETH"))
    assert "Answer first" in block
    assert "outside any block" in block
    assert "Clarity:" in block
    # The existing figure bias is preserved for data answers.
    assert "Figures first" in block
