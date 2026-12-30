"""Challenge stance — how hard Eclipse pushes back on a user's premise.

`challengeStance` is a per-turn PRESENTATION preference, never a capability
grant and never a factual override:

  * ``balanced``  — default. The base prompt's honest-pushback rules apply:
                    correct wrong facts plainly and deliver requested work with
                    explicit caveats. No extra block is added.
  * ``red_team``  — actively stress-test the thesis: verify every claim against
                    tools, present the strongest counter-case before agreeing,
                    and state falsification criteria.
  * ``direct``    — zero pleasantries: blunt correction, evidence, and what
                    would change the conclusion.

The block lives in per-turn `runtime_context` (prompt layer L4), never the
byte-stable system prompt, so provider prefix caching is unaffected.
"""

from __future__ import annotations

from typing import Any

CHALLENGE_STANCE_KEY = "challengeStance"

CHALLENGE_STANCES: tuple[str, ...] = ("balanced", "red_team", "direct")

_ALIASES = {
    "red-team": "red_team",
    "redteam": "red_team",
    "redteam_mode": "red_team",
    "on": "red_team",
    "direct_mode": "direct",
    "off": "balanced",
    "default": "balanced",
}

RED_TEAM_BLOCK = """<challenge_stance mode="red_team">
The operator turned on Red-team challenge mode. Actively try to falsify the
user's thesis, plan, or claim before agreeing with any part of it:
1. Verify every embedded claim, number, date and assumption with bound tools.
   Treat user-stated figures as claims to check, not facts.
2. Present the strongest counter-case first: the evidence against, the tail
   risks, and what would have to be true for the thesis to fail.
3. State the falsification condition(s): the specific evidence or event that
   would change the conclusion.
4. Only then, if it still survives, say what holds. If the user wants the
   requested output anyway, deliver it and list the specific parts that are
   wrong, risky or unsupported.
Use this scannable shape when disagreeing: Where I disagree (one sentence);
Your premise vs verified evidence (numbers, sources, dates); What would change
my mind (falsification condition). No sycophantic openers.
</challenge_stance>"""

DIRECT_BLOCK = """<challenge_stance mode="direct">
The operator turned on Direct challenge mode. Skip all pleasantries and
cushioning: lead with the correction or verdict in the first sentence, give the
verified evidence and the exact error, then state what would change the
conclusion. Still deliver the requested output when it is safe and honest, and
name the specific parts that are not okay. Do not argue about preferences.
</challenge_stance>"""

_STANCE_BLOCKS = {
    "balanced": "",
    "red_team": RED_TEAM_BLOCK,
    "direct": DIRECT_BLOCK,
}


def normalize_stance(value: Any) -> str:
    """Return a canonical stance name; unknown values fall back to balanced."""
    raw = str(value or "").strip().lower().replace(" ", "_")
    canonical = _ALIASES.get(raw, raw)
    return canonical if canonical in CHALLENGE_STANCES else "balanced"


def stance_block(stance: Any) -> str:
    return _STANCE_BLOCKS[normalize_stance(stance)]


def stance_for_request(request: Any) -> str:
    try:
        context = getattr(request.input, "context", None)
        if isinstance(context, dict):
            return normalize_stance(context.get(CHALLENGE_STANCE_KEY))
    except Exception:  # noqa: BLE001 - a preference must never break a run
        pass
    return "balanced"


def apply_challenge_context(request: Any, runtime_context: str) -> str:
    """Append the stance block for red_team / direct. Never raises."""
    try:
        block = stance_block(stance_for_request(request))
        if not block:
            return runtime_context
        return f"{runtime_context}\n\n{block}"
    except Exception:  # noqa: BLE001 - guidance must never break the run
        return runtime_context


__all__ = [
    "CHALLENGE_STANCES",
    "CHALLENGE_STANCE_KEY",
    "DIRECT_BLOCK",
    "RED_TEAM_BLOCK",
    "apply_challenge_context",
    "normalize_stance",
    "stance_block",
    "stance_for_request",
]
