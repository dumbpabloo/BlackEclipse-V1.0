"""Tests for bot personality schema, prompt compilation, and stance tag parsing."""

from __future__ import annotations

from harness.automation.personality import (
    ARCHETYPE_DEFAULTS,
    HONESTY_ANCHOR,
    compile_personality_block,
    extract_stance_tag,
    parse_personality,
)


def test_parse_personality_missing_or_invalid_returns_none():
    assert parse_personality(None) is None
    assert parse_personality("not-a-dict") is None
    assert parse_personality([]) is None


def test_compile_personality_includes_traits_format_and_honesty_anchor():
    raw = {
        "version": 1,
        "archetypeId": "dry-contrarian",
        "traits": ARCHETYPE_DEFAULTS["dry-contrarian"]["traits"],
        "voice": {
            "tagline": "Sharp skeptic who inverts every thesis",
            "formatStyle": "punchy-memo",
            "mentalModel": "Invert, always invert.",
            "catchphrases": ["Invert it."],
            "avoidPhrases": ["To the moon"],
            "petPeeves": ["Adjusted EBITDA"],
        },
        "chemistry": {"roomRole": "devil-advocate"},
    }
    p = parse_personality(raw)
    assert p is not None
    block = compile_personality_block(p, in_room=True, room_vibe="spirited-debate", include_stance_hint=True)
    assert "Dry Contrarian" in block
    assert "Challenge the premise first" in block
    assert "Invert it." in block
    assert "To the moon" in block
    assert "devil-advocate" in block
    assert "Spirited debate" in block
    assert "[STANCE:" in block
    assert HONESTY_ANCHOR in block


def test_extract_stance_tag_strips_footer_and_parses_values():
    raw = "Overpriced relative to cash flow.\n[STANCE: SKEPTICAL | CONVICTION: 84 | MOOD: skeptical]"
    cleaned, meta = extract_stance_tag(raw)
    assert cleaned == "Overpriced relative to cash flow."
    assert meta == {"stance": "SKEPTICAL", "conviction": 84, "mood": "skeptical"}


def test_extract_stance_tag_clamps_conviction_and_handles_plain_text():
    cleaned, meta = extract_stance_tag("Plain answer with no tag.")
    assert cleaned == "Plain answer with no tag."
    assert meta is None

    _, meta2 = extract_stance_tag("Bold take. [STANCE: bullish | CONVICTION: 150 | MOOD: excited]")
    assert meta2 == {"stance": "BULLISH", "conviction": 100, "mood": "excited"}
