"""W16: context-window presets and the pre-compaction warning."""

from __future__ import annotations

import pytest

from harness.context_budget import (
    COMPACTION_WARN_RATIO,
    CONTEXT_PRESETS,
    compute_history_budget,
    preset_for_window,
)


def _budget(window: int, *, used_chars: int = 0, **kwargs):
    return compute_history_budget(
        provider="openai",
        model="gpt-5",
        system_prompt="s" * used_chars if used_chars else "system",
        absolute_max_turns=20,
        absolute_max_chars=40_000,
        window_override=window,
        **kwargs,
    )


def test_the_presets_cover_the_declared_window_bands():
    assert [preset.id for preset in CONTEXT_PRESETS] == [
        "100k", "128k", "200k", "272k", "400k", "500k", "640k", "750k",
    ]
    assert [preset.window for preset in CONTEXT_PRESETS] == [
        100_000, 128_000, 200_000, 272_000, 400_000, 500_000, 640_000, 750_000,
    ]
    # Bigger bands keep a longer verbatim tail.
    tails = [preset.keep_tail_tokens for preset in CONTEXT_PRESETS]
    assert tails == sorted(tails) and len(set(tails)) == len(tails)


def test_preset_for_window_picks_the_largest_band_that_fits():
    assert preset_for_window(100_000).id == "100k"
    assert preset_for_window(128_000).id == "128k"
    assert preset_for_window(199_999).id == "128k"
    assert preset_for_window(200_000).id == "200k"
    assert preset_for_window(400_000).id == "400k"
    assert preset_for_window(1_000_000).id == "750k"
    # A tiny/unknown window is either the smallest band or honestly unknown.
    assert preset_for_window(8_192).id == "100k"
    assert preset_for_window(None) is None
    assert preset_for_window(0) is None


def test_a_known_window_scales_the_tail_and_names_its_preset():
    small = _budget(100_000)
    large = _budget(750_000)
    assert small.effective and large.effective
    assert small.preset_id == "100k" and large.preset_id == "750k"
    assert large.keep_tail_tokens > small.keep_tail_tokens
    assert large.compact_at_tokens == int(750_000 * 0.80)
    assert small.compact_at_tokens == 80_000
    payload = large.to_dict()
    assert payload["presetId"] == "750k"
    assert payload["compactAtTokens"] == 600_000
    assert payload["summaryReserveTokens"] > 0


def test_an_unknown_window_stays_conservative():
    budget = compute_history_budget(
        provider="ollama", model="unknown-local", system_prompt="system",
        absolute_max_turns=20, absolute_max_chars=40_000,
    )
    assert budget.effective is False
    assert budget.preset_id == ""
    assert budget.compact_at_tokens == 0
    assert budget.to_dict()["compactionWarning"] is None


def test_an_explicit_override_still_wins():
    budget = compute_history_budget(
        provider="openai", model="gpt-5", system_prompt="system",
        absolute_max_turns=20, absolute_max_chars=40_000,
        window_override=750_000, keep_tail_tokens=5_000, summary_reserve_tokens=1_000,
    )
    assert budget.preset_id == "750k"
    assert budget.keep_tail_tokens <= 5_000
    assert budget.summary_reserve_tokens <= 1_000


def test_the_warning_appears_before_truncation_not_after():
    # The warning is driven by measured pressure, so a large system prompt at
    # 70%+ of the window must warn while there is still room.
    window = 100_000
    heavy = _budget(window, used_chars=int(window * 0.72) * 4)
    assert heavy.pressure is not None
    assert heavy.pressure >= COMPACTION_WARN_RATIO
    warning = heavy.to_dict()["compactionWarning"]
    assert warning is not None
    assert warning["preset"] == "100k"
    assert "older turns" in warning["folds"]

    light = _budget(window, used_chars=1_000)
    assert light.to_dict()["compactionWarning"] is None
