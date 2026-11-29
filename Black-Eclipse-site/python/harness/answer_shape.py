"""Bounded answer-shape recovery: a preamble is not an answer.

The prompt now asks for an answer-first reply, but a model can still open with
"great question" or "there are several factors" and spend the first screen not
answering. This module detects that ONE failure shape deterministically and
writes the rewrite directive the model sees next. It is deliberately narrow:

  * only a generic PREAMBLE opener triggers it (never a substantive first
    sentence, and never a short reply);
  * it fires at most once per run and never on a forced final turn;
  * it names no tool and can widen nothing — the model rewrites from evidence
    it already holds.

Pure: no model call, no I/O, no clock. The graph owns the bound.
"""

from __future__ import annotations

import re
from typing import Optional

#: How many times one run may be asked to re-open with the answer.
MAX_ANSWER_SHAPE_FIXES = 1

#: Short replies are never rewritten: a one-line answer cannot hide a survey.
MIN_ANSWER_CHARS = 320

#: A preamble sentence longer than this is treated as content, not throat-clearing.
MAX_PREAMBLE_CHARS = 180

_PREAMBLE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^(great|good|excellent|interesting)\s+question\b", re.I),
    re.compile(
        r"^that(?:'s| is)\s+(?:a|an)\s+(?:great|good|interesting|broad|complex|"
        r"complicated|nuanced|multi-faceted)\s+question\b",
        re.I,
    ),
    re.compile(r"^(?:let me|i'll|i will)\s+(?:walk|take|break|start|explain|outline)\b", re.I),
    re.compile(r"^(?:to answer|before (?:we|i) (?:answer|dive|begin|get))\b", re.I),
    re.compile(
        r"^this\s+is\s+(?:a|an)\s+(?:broad|complex|complicated|nuanced|"
        r"multi-faceted)\s+(?:question|topic)\b",
        re.I,
    ),
    re.compile(
        r"^there\s+are\s+(?:several|many|a few|multiple|a number of)\s+"
        r"(?:factors|things|considerations|ways|aspects)\b",
        re.I,
    ),
)

_INSTRUCTION = (
    "## Answer the question directly\n"
    "Your previous reply opened with a preamble instead of the answer. Rewrite "
    "it now: the first sentence must give the value, the verdict or the "
    "mechanism the user asked for. Keep only the evidence that supports it; drop "
    "the generic factors, background, process narration and closing summary. Do "
    "not call tools unless a required fact is missing, and do not repeat the "
    "preamble."
)


def _first_sentence(text: str) -> str:
    match = re.search(r"[.!?\n]", text)
    return text[: match.start()] if match else text


def needs_shape_fix(text: str) -> bool:
    """Whether a reply opens with a generic preamble instead of the answer."""
    answer = str(text or "").strip()
    if len(answer) < MIN_ANSWER_CHARS:
        return False
    opening = _first_sentence(answer).strip()
    if not opening or len(opening) > MAX_PREAMBLE_CHARS:
        return False
    return any(pattern.search(opening) for pattern in _PREAMBLE_PATTERNS)


def build_shape_instruction() -> str:
    """The deterministic rewrite directive for the next model turn."""
    return _INSTRUCTION


def shape_event(answer: str) -> dict[str, object]:
    """A bounded, redacted event payload (no model prose)."""
    return {
        "reason": "preamble",
        "answerChars": len(str(answer or "")),
    }


def should_fix(*, text: str, fixes: int, finalizing: bool, step: int, max_steps: int) -> bool:
    """The one decision the graph needs, kept pure and testable."""
    if finalizing or fixes >= MAX_ANSWER_SHAPE_FIXES or step >= max_steps:
        return False
    return needs_shape_fix(text)


__all__ = [
    "MAX_ANSWER_SHAPE_FIXES",
    "MIN_ANSWER_CHARS",
    "build_shape_instruction",
    "needs_shape_fix",
    "shape_event",
    "should_fix",
]
