"""O7 same-provider fallback ordering (QA O7)."""

from __future__ import annotations

from harness.model_runtime.routing import RouteCandidate, order_fallbacks
from harness.model_runtime.types import ModelInfo


def _cand(model_id: str, provider_id: str, score: float) -> RouteCandidate:
    return RouteCandidate(model=ModelInfo(id=model_id, provider_id=provider_id), score=score)


def test_same_provider_fallbacks_come_before_higher_scoring_cross_provider_ones():
    # Reproduces the live plan: google/gemini outscore opencode-go models but have
    # no credential; the reachable same-provider models must fill the chain.
    selected = _cand("deepseek-v4.1-flash", "opencode-go", 1.0)
    eligible = [
        _cand("gemini-2.0-flash", "google", 3.64),
        _cand("gemini-2.0-flash-lite", "google", 3.64),
        _cand("gemini-2.5-pro", "google", 3.61),
        _cand("qwen3.8-max", "opencode-go", 3.55),
        _cand("kimi-k3", "opencode-go", 3.28),
        _cand("deepseek-v4.1-flash", "opencode-go", 3.28),
    ]
    out = order_fallbacks(eligible, selected, 3)
    assert [c.qualified_id for c in out] == [
        "opencode-go/qwen3.8-max",
        "opencode-go/kimi-k3",
        "google/gemini-2.0-flash",
    ]


def test_embedding_models_are_never_chat_fallbacks():
    selected = _cand("deepseek-v4.1-flash", "opencode-go", 1.0)
    eligible = [
        _cand("qwen3-embedding-8b", "opencode-go", 3.55),
        _cand("qwen3.8-max", "opencode-go", 3.55),
    ]
    out = order_fallbacks(eligible, selected, 3)
    assert [c.qualified_id for c in out] == ["opencode-go/qwen3.8-max"]


def test_depth_bounds_the_chain_and_cross_provider_models_still_fill_remaining_slots():
    selected = _cand("deepseek-v4.1-flash", "opencode-go", 1.0)
    eligible = [
        _cand("gemini-2.0-flash", "google", 3.64),
        _cand("qwen3.8-max", "opencode-go", 3.55),
        _cand("glm-5.3-flash", "opencode-go", 3.2),
        _cand("gpt-4o-mini", "openai", 3.1),
    ]
    out = order_fallbacks(eligible, selected, 3)
    assert [c.qualified_id for c in out] == [
        "opencode-go/qwen3.8-max",
        "opencode-go/glm-5.3-flash",
        "google/gemini-2.0-flash",
    ]


def test_without_a_selected_model_the_original_score_order_is_kept():
    eligible = [
        _cand("gemini-2.0-flash", "google", 3.64),
        _cand("gpt-4o-mini", "openai", 3.1),
    ]
    out = order_fallbacks(eligible, None, 2)
    assert [c.qualified_id for c in out] == ["google/gemini-2.0-flash", "openai/gpt-4o-mini"]
