"""Challenge stance preference — balanced / red_team / direct."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

import pytest

from harness.challenge_stance import (
    CHALLENGE_STANCE_KEY,
    DIRECT_BLOCK,
    RED_TEAM_BLOCK,
    apply_challenge_context,
    normalize_stance,
    stance_block,
)


@dataclass
class _Input:
    context: Optional[dict[str, Any]] = None


@dataclass
class _Request:
    input: _Input


def test_balanced_adds_nothing():
    assert stance_block("balanced") == ""
    context = "Runtime context"
    request = _Request(_Input(context={CHALLENGE_STANCE_KEY: "balanced"}))
    assert apply_challenge_context(request, context) == context


def test_red_team_appends_block():
    context = "Runtime context"
    request = _Request(_Input(context={CHALLENGE_STANCE_KEY: "red_team"}))
    out = apply_challenge_context(request, context)
    assert out.startswith(context)
    assert RED_TEAM_BLOCK in out
    assert "falsification" in out.lower()


def test_direct_appends_block():
    context = "Runtime context"
    request = _Request(_Input(context={CHALLENGE_STANCE_KEY: "direct"}))
    out = apply_challenge_context(request, context)
    assert DIRECT_BLOCK in out
    assert "pleasantries" in out.lower()


def test_absent_or_unknown_context_is_balanced():
    context = "Runtime context"
    assert apply_challenge_context(_Request(_Input(context=None)), context) == context
    assert apply_challenge_context(_Request(_Input(context={})), context) == context
    assert apply_challenge_context(
        _Request(_Input(context={CHALLENGE_STANCE_KEY: "nonsense"})), context,
    ) == context


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("red-team", "red_team"),
        ("redteam", "red_team"),
        ("RED_TEAM", "red_team"),
        ("direct", "direct"),
        ("balanced", "balanced"),
        ("on", "red_team"),
        (None, "balanced"),
        ("", "balanced"),
    ],
)
def test_normalize_stance(raw, expected):
    assert normalize_stance(raw) == expected


def test_never_raises_on_broken_request():
    class _Broken:
        @property
        def input(self):
            raise RuntimeError("boom")

    assert apply_challenge_context(_Broken(), "ctx") == "ctx"
