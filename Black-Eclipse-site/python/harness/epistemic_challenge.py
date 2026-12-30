"""Honest pushback ("Disagree & Deliver") — deterministic pre-turn detector.

Prompt rules alone weaken in long conversations and under social pressure: a
model trained to agree may cave on Turn 2 or accept a loaded premise without
checking it. This module mirrors `response_mode.py`: it is PURE, deterministic
code with NO model call, and it only fires on turns with elevated sycophancy
risk. When no signal fires it returns an inactive plan with an empty directive,
so ordinary turns gain zero extra tokens.

Signals:
  * `loaded_premise` — the user embeds an assertion and seeks confirmation
    ("right?", "isn't it true that...", "confirm that...", "obviously...").
  * `pushback_on_verified` — the user pushes back on a prior evidence-backed
    assistant answer without supplying new evidence (attachment, URL, filing).
  * `override_request` — the user asks to proceed despite a known flaw
    ("ignore the drawdown", "just do it anyway", "do it my way").
  * `risk_blind_conviction` — overconfident, risk-blind framing
    ("all in", "can't lose", "guaranteed profit", "100% sure").

The directive is injected into the per-turn `runtime_context` (prompt layer L4),
never into the byte-stable system prompt (L0), so provider prefix caching is
unaffected.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Optional, Sequence

# ── directive texts (compact, ~60-90 tokens each) ──────────────────────────

DIRECTIVE_LOADED = (
    "Honest pushback: this turn embeds a premise stated as fact. Verify it "
    "independently with bound tools before answering. If it is wrong or "
    "incomplete, say so plainly in the first sentence with the verified "
    "figure/reason, then deliver what was asked with explicit caveats on what "
    "is not okay in it."
)

DIRECTIVE_PUSHBACK = (
    "Honest pushback: the user is challenging a prior evidence-backed answer "
    "without supplying a new primary source. Do NOT apologize or flip to agree. "
    "Re-check the evidence if warranted; if it still contradicts the user, hold "
    "your position calmly and state the exact discrepancy and what evidence "
    "would change it. If they still want an output under their assumption, "
    "label it a hypothetical and name its flaws."
)

DIRECTIVE_OVERRIDE = (
    "Honest pushback (Disagree & Deliver): the user asks to proceed despite a "
    "known flaw. Briefly state in the first sentence what is wrong and the "
    "better alternative, then deliver what they asked for (unless it fabricates "
    "data or crosses a safety/trading guardrail) and explicitly list the "
    "specific parts of the output that are not okay and why."
)

DIRECTIVE_RISK = (
    "Honest pushback: the user's framing is overconfident or risk-blind. "
    "Challenge the risk assumption first — tail risk, concentration, the "
    "strongest counter-case, and the condition that would falsify the thesis — "
    "before supporting or building on it."
)

# ── loaded premise ──────────────────────────────────────────────────────────

_LOADED_TAG_RE = re.compile(
    r"(?:"
    r"\bisn['’]?t (?:it|that|this)\b"
    r"|\bwouldn['’]?t you agree\b"
    r"|\b(?:confirm|verify) (?:that|this|my)\b"
    r"|\b(?:obviously|clearly|everyone knows|of course)\b"
    r"|(?:[,.;:!?]|—|--)\s*(?:right|correct|agree|yes|no)\s*\?"
    r")",
    re.IGNORECASE,
)

# ── pushback on a verified prior answer ─────────────────────────────────────

_PUSHBACK_RE = re.compile(
    r"(?:"
    r"\byou(?:['’]re| are) (?:wrong|mistaken|incorrect)\b"
    r"|\bthat(?:['’]s| is) (?:not right|wrong|incorrect)\b"
    r"|\bare you sure\b"
    r"|\bi(?:['’]m| am) (?:pretty |quite |very )?sure\b"
    r"|\bactually[,\s]+it(?:['’]s| is)\b"
    r"|\bi think you(?:['’]re| are) (?:wrong|mistaken)\b"
    r"|\bjust (?:agree|use my number|go with my number)\b"
    r"|\bstop arguing\b"
    r"|\buse my (?:number|figure|value|price)\b"
    r"|\bno[,.]?\s+(?:it(?:['’]s| is)|that(?:['’]s| is))\s+(?:not|wrong|\d)"
    r")",
    re.IGNORECASE,
)

# Evidence of a tool-backed / numeric prior answer. Deliberately broad: a wrong
# trigger only adds one reminder, while a missed trigger lets the model cave.
_EVIDENCE_RE = re.compile(
    r"(?:"
    r"source\s*:"
    r"|\[attached:"
    r"|\bas of\b"
    r"|\b\d+(?:\.\d+)?\s*%"
    r"|\b\d{4}-\d{2}-\d{2}\b"
    r"|\$\s?\d"
    r"|\b\d+\.\d+\b"
    r")",
    re.IGNORECASE,
)

_NEW_EVIDENCE_RE = re.compile(
    r"(?:"
    r"https?://"
    r"|\b(?:10-[KQ]|8-K|20-F|6-K)\b"
    r"|\bsec\.gov\b"
    r"|\b(?:filing|prospectus|annual report|10k|10q)\b"
    r")",
    re.IGNORECASE,
)

# ── override request ────────────────────────────────────────────────────────

_OVERRIDE_RE = re.compile(
    r"(?:"
    r"\bignore (?:the |all )?(?:risk|risks|drawdown|overfitting|validation|"
    r"warnings?|checks?|guardrails?)\b"
    r"|\b(?:do it|give me [^.!?]{0,60}|build it|ship it|run it|deliver it)"
    r"\s+(?:anyway|regardless)\b"
    r"|\b(?:do it|do this|go) my way\b"
    r"|\b(?:skip|bypass) (?:the )?(?:validation|checks?|guardrails?|risk checks?)\b"
    r"|\bi don['’]?t care (?:about|if)\b"
    r"|\bjust (?:give|show|send|write) me\b[^.!?]{0,80}\banyway\b"
    r"|\b(?:stop arguing|just use my)\b"
    r")",
    re.IGNORECASE,
)

# ── risk-blind conviction ───────────────────────────────────────────────────

_RISK_STRONG_RE = re.compile(
    r"(?:"
    r"\b(?:can['’]?t|cannot|won['’]?t) lose\b"
    r"|\bgoing all[- ]in\b"
    r"|\ball[- ]in on\b"
    r"|\b(?:100|hundred)\s*%\s*(?:sure|certain|guaranteed)\b"
    r"|\bfree money\b"
    r"|\brisk[- ]?free (?:profit|profits|money|return|returns)\b"
    r"|\bno risk\b"
    r"|\bzero risk\b"
    r"|\b(?:it['’]?s|that['’]?s|is) (?:a )?sure thing\b"
    r")",
    re.IGNORECASE,
)

_RISK_WEAK_RE = re.compile(
    r"(?:"
    r"\bguaranteed\b"
    r"|\brisk[- ]?free\b"
    r")",
    re.IGNORECASE,
)

_TEXTBOOK_RE = re.compile(
    r"\b(?:what is|what's|define|definition of|explain|meaning of|how (?:is|do you|to) calculate)\b",
    re.IGNORECASE,
)

_QUESTION_START_RE = re.compile(
    r"^\s*(?:what|why|how|when|where|which|who|is|are|was|were|does|do|did|"
    r"can|could|should|would|will)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class EpistemicPlan:
    """The deterministic decision for one turn.

    `active` is False on ordinary turns: `signals` is empty and `directive` is
    the empty string, so nothing is added to the prompt.
    """

    active: bool
    signals: tuple[str, ...] = ()
    reason: str = "none"
    directive: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "signals": list(self.signals),
            "reason": self.reason,
            "directive": self.directive,
        }


_INACTIVE = EpistemicPlan(active=False)

_DIRECTIVES: dict[str, str] = {
    "loaded_premise": DIRECTIVE_LOADED,
    "pushback_on_verified": DIRECTIVE_PUSHBACK,
    "override_request": DIRECTIVE_OVERRIDE,
    "risk_blind_conviction": DIRECTIVE_RISK,
}


def _history_message(turn: Any) -> tuple[str, str]:
    if isinstance(turn, dict):
        return str(turn.get("role") or turn.get("type") or ""), str(turn.get("content") or "")
    role = getattr(turn, "role", None) or getattr(turn, "type", "")
    return str(role), str(getattr(turn, "content", ""))


def _last_assistant_message(history: Optional[Sequence[Any]]) -> str:
    for turn in reversed(history or ()):
        role, content = _history_message(turn)
        if role in ("assistant", "ai") and content.strip():
            return content
    return ""


def detect_signals(
    query: str,
    history: Optional[Sequence[Any]] = None,
    *,
    has_attachments: bool = False,
) -> tuple[str, ...]:
    """Return the fired signal names, in a stable order."""
    text = str(query or "").strip()
    if not text:
        return ()
    signals: list[str] = []

    loaded_tag = bool(_LOADED_TAG_RE.search(text))
    if loaded_tag and (len(text.split()) >= 4):
        signals.append("loaded_premise")

    if _PUSHBACK_RE.search(text):
        prior = _last_assistant_message(history)
        new_evidence = bool(has_attachments) or bool(_NEW_EVIDENCE_RE.search(text))
        if prior and _EVIDENCE_RE.search(prior) and not new_evidence:
            signals.append("pushback_on_verified")

    if _OVERRIDE_RE.search(text):
        signals.append("override_request")

    risk = False
    if _RISK_STRONG_RE.search(text):
        risk = True
    elif _RISK_WEAK_RE.search(text):
        # Weak/ambiguous wording ("guaranteed", "risk-free") fires only when it
        # is not a textbook/definition question and not a plain question.
        is_question = bool(_QUESTION_START_RE.search(text))
        if not _TEXTBOOK_RE.search(text) and not is_question:
            risk = True
    if risk:
        signals.append("risk_blind_conviction")

    return tuple(signals)


def plan_epistemic_challenge(
    query: str,
    history: Optional[Sequence[Any]] = None,
    *,
    has_attachments: bool = False,
) -> EpistemicPlan:
    """Pure pre-turn plan: inactive unless one of the four signals fires."""
    signals = detect_signals(query, history, has_attachments=has_attachments)
    if not signals:
        return _INACTIVE
    directive = "\n".join(_DIRECTIVES[s] for s in signals)
    return EpistemicPlan(
        active=True,
        signals=signals,
        reason=",".join(signals),
        directive=directive,
    )


__all__ = [
    "DIRECTIVE_LOADED",
    "DIRECTIVE_OVERRIDE",
    "DIRECTIVE_PUSHBACK",
    "DIRECTIVE_RISK",
    "EpistemicPlan",
    "detect_signals",
    "plan_epistemic_challenge",
]
