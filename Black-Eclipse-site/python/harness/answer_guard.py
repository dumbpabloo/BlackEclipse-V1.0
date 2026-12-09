"""Bounded answer recovery: do not end on the first blocked route.

The graph accepts a model reply with no tool calls as the final answer. That is
correct for a real answer and wrong for a bare refusal: "I could not retrieve
X" is a ROUTING fact, not a verdict, and the runtime usually still has steps and
an untried route.

This module is PURE: it classifies the reply, decides whether recovery is
permitted, and writes the deterministic directive the model sees next. It never
calls a tool, a model or the clock, and it never widens the allowlist. The graph
owns the loop and the bound (`MAX_ANSWER_RECOVERIES`).

Honesty rules:

* Only a BARE refusal is recovered. A substantive answer that also names one
  missing figure is a finished answer, not a give-up.
* A request that explicitly restricts sources is never recovered around that
  restriction.
* A route the run already tried is never suggested again.
* After the bound is spent, the refusal stands: `UNAVAILABLE` remains a valid
  final answer once the permitted routes are exhausted.
"""

from __future__ import annotations

import re
from typing import Any, Iterable, Optional

#: How many extra model turns one run may spend recovering from a refusal.
MAX_ANSWER_RECOVERIES = 2

#: Replies longer than this are treated as substantive even when they mention a
#: gap: a reader can use a partial answer, and another fetch may not change it.
SUBSTANTIVE_CHARS = 1_200

#: Route-specific give-up language. Deliberately excludes generic policy
#: refusals ("I can't give investment advice"), which are not routing failures.
_REFUSAL_MARKERS = (
    "unavailable",
    "no data",
    "not available",
    "no current price",
    "no source",
    "couldn't find",
    "could not find",
    "couldn't retrieve",
    "could not retrieve",
    "couldn't fetch",
    "could not fetch",
    "unable to retrieve",
    "unable to fetch",
    "unable to access",
    "failed to retrieve",
    "failed to fetch",
    "did not return",
    "didn't return",
    "i don't have access to",
    "i do not have access to",
)

#: A user's explicit source restriction. Recovery must respect it.
_RESTRICTION_PATTERNS = (
    re.compile(r"\bonly (?:use|using|from)\b", re.I),
    re.compile(r"\bdo not (?:use|browse|search)\b", re.I),
    re.compile(r"\bdon't (?:use|browse|search)\b", re.I),
    re.compile(r"\bno (?:web|internet|browsing|external) (?:search|access|sources?)\b", re.I),
    re.compile(r"\bwithout (?:web|internet|browsing|external sources?)\b", re.I),
    re.compile(r"\bfrom (?:the|this) (?:attachment|document|file) only\b", re.I),
)

#: Ordered fallback ladder. Each entry is (tool name, one-line instruction).
#: Only names present in the run's allowlist are ever suggested.
_ROUTE_LADDER: tuple[tuple[str, str], ...] = (
    ("tool_search", "Find another bound tool for the same objective (search by need, not by name)."),
    ("web_search", "Search for a page that carries the fact; a snippet is a pointer, not evidence."),
    ("web_extract", "Fetch the page (or the official filing) and turn it into cited evidence."),
    ("page_extract", "Extract the page's text as provenance-carrying evidence."),
    ("pdf_extract", "Extract a PDF/filing (a scanned PDF needs OCR; say so if OCR is unavailable)."),
    ("structured_extract", "Pull one named field from a page with its source span."),
    ("web_scrape", "Collect repeated records from one page with a selector."),
    ("scraper_run", "Write a bounded scraper for the site that has the data; the operator approves the domain once."),
    ("browser_launch", "Drive a rendered/login-gated page the retrieval providers cannot reach."),
    ("get_research_health", "Diagnose which research route is failing before concluding the data is absent."),
    ("get_source_health", "Read which data routes are recorded as failing or stale."),
    ("financial_providers", "List configured providers and their capabilities/credentials."),
    ("get_capability_matrix", "Check whether a capability is recognised/configured for this market."),
    ("analysis_run", "Compute the answer from data already held (a derivation is a real deliverable)."),
    ("finance_calc", "Compute the requested metric from inputs already held."),
    ("finance_metrics", "Compute a ratio/valuation metric from held inputs."),
    ("finance_series", "Compute a risk/return statistic from a held series."),
    ("delegate", "Split independent sub-questions and work them in parallel."),
    ("capability_request", "Name the missing capability so the operator can add it; a one-off can still be computed."),
)


def sources_restricted(query: str) -> bool:
    """Whether the user explicitly narrowed which sources may be used."""
    text = str(query or "")
    return any(pattern.search(text) for pattern in _RESTRICTION_PATTERNS)


_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+|\n+")


def _has_substantive_sentence(answer: str) -> bool:
    """Whether at least one sentence carries content, not just a gap statement.

    A partial answer ("AAPL traded at 211.20; fundamentals were unavailable") is
    finished work. A bare refusal ("No data was returned.") has no value-bearing
    sentence, so recovery may still help.
    """
    for sentence in _SENTENCE_SPLIT.split(answer):
        text = sentence.strip()
        if not text:
            continue
        lowered = text.lower()
        if any(marker in lowered for marker in _REFUSAL_MARKERS):
            continue
        if re.search(r"\d", text):
            return True
        if any(token in lowered for token in ("http://", "https://", "source:", "as of", "retrieved")):
            return True
    return False


def is_bare_refusal(text: str) -> bool:
    """A short, route-specific give-up — not a substantive partial answer."""
    answer = str(text or "").strip()
    if not answer:
        return False
    lowered = _normalise_for_matching(answer)
    marker = any(marker in lowered for marker in _REFUSAL_MARKERS)
    if not marker:
        return False
    # A refusal that also carries a value is finished work, not a give-up. A
    # figure (even beside "the primary was unavailable; the backup returned
    # 123.45") is the deliverable the user asked for.
    if len(answer) > 80 and re.search(r"\d", answer):
        return False
    # A long answer that opens by declaring the WHOLE result unavailable is
    # still a give-up; one that carries a sourced value is finished work.
    if len(answer) <= SUBSTANTIVE_CHARS and not _has_substantive_sentence(answer):
        return True
    head = lowered[:160]
    if any(head.startswith(prefix) for prefix in ("unavailable", "# unavailable")):
        return True
    return False


# ── Capability refusals: a work request declined with NO tool attempt ────────
#
# The generic ladder above deliberately requires at least one attempted tool,
# because a data refusal with no route behind it is a capability/policy shape.
# But a model that reads an ACTIONABLE request and answers "I can't do that"
# without calling a single tool never tried anything: it read the schemas, made
# a judgement, and dead-ended. That is model-agnostic (a literal reasoner such
# as GPT-5 declines far more readily than a tool-happy one) and it is exactly
# the failure the product must never ship. This separate path handles the
# zero-tool case without weakening the data-recovery rules above.

#: Language that declines the REQUEST itself (not a data route). Deliberately
#: excludes advice/authority refusals, which recovery must never route around.
_CAPABILITY_REFUSAL_MARKERS = (
    "i can't", "i cannot", "i can not", "i'm unable", "i am unable",
    "i won't be able", "i will not be able",
    "i'm not able", "i am not able", "not able to", "unable to",
    "i don't have the ability", "i do not have the ability",
    "i'm not capable", "i am not capable", "not capable of",
    "i don't have the capability", "i do not have the capability",
    "outside my capabilit", "beyond my capabilit", "outside what i can",
    "i don't have a tool", "i do not have a tool", "i have no tool",
    "there is no tool", "there's no tool", "no tool exists",
    "i don't have access to a tool",
    "i don't have access to your", "i do not have access to your",
    "i'm a language model", "i am a language model",
    "as an ai", "as a language model",
    "cannot be done", "can't be done", "not something i can do",
    "isn't possible for me", "is not possible for me",
    "can't help with that", "cannot help with that",
    "can't assist with that", "cannot assist with that",
    "not supported in this", "isn't supported", "is not supported",
    "i don't support", "i do not support",
    "i'm not designed to", "i am not designed to", "not designed to",
    "i'm not equipped", "i am not equipped", "not equipped to",
)

#: A refusal about ADVICE or authority. Recovery must never route around it.
_POLICY_REFUSAL_MARKERS = (
    "investment advice", "financial advice", "personalised advice",
    "personalized advice", "not a guarantee", "can't guarantee",
    "cannot guarantee", "not able to give advice", "not able to provide advice",
)

#: A work request asks the agent to ACT, not to answer a lookup.
_WORK_REQUEST_MARKERS = (
    "can you", "could you", "would you", "will you", "please",
    "help me", "i want you to", "i need you to", "i'd like you to",
    "go ahead and", "make ", "create ", "build ", "write ", "run ",
    "do ", "generate ", "add ", "set up ", "fix ", "implement ",
    "develop ", "produce ", "perform ", "refactor ", "update ",
    "backtest ", "simulate ", "analyze ", "analyse ",
)

#: Routes that can START work the model claimed it could not do. Ordered by the
#: least commitment first. Only names bound to the run are ever suggested.
_CAPABILITY_LADDER: tuple[tuple[str, str], ...] = (
    ("tool_search", "Search the bound tools by need (not by name) for one that can do this."),
    ("load_tool_schema", "Load the exact parameters of a catalogued tool before invoking it."),
    ("analysis_run", "Compute the result in the sandbox when the work is derivable from held data."),
    ("capability_request", "Name the exact missing capability so the operator can add it."),
    ("capability_build", "Build the missing capability from a short program plus its contract test."),
    ("delegate", "Split the work into independent sub-tasks and run them in parallel."),
    ("clarify", "Ask ONE short question with concrete options when a required input is missing."),
)


_APOSTROPHE_NORMALISE = str.maketrans({
    "\u2018": "'", "\u2019": "'", "\u02bc": "'", "\u00b4": "'", "\u00a0": " ",
})


def _normalise_for_matching(text: str) -> str:
    """Fold typographic apostrophes/spaces so 'I can’t' matches "I can't"."""
    return str(text or "").translate(_APOSTROPHE_NORMALISE).strip().lower()


def looks_like_capability_refusal(text: str) -> bool:
    """A decline of the REQUEST itself, not a data route and not advice.

    Longer than `is_bare_refusal` on purpose: a literal model explains *why* it
    cannot, and that explanation is still a dead end the runtime must correct.
    """
    answer = _normalise_for_matching(text)
    if not answer:
        return False
    if any(marker in answer for marker in _POLICY_REFUSAL_MARKERS):
        return False
    return any(marker in answer for marker in _CAPABILITY_REFUSAL_MARKERS)


def is_work_request(query: str) -> bool:
    """Whether the turn asks the agent to ACT rather than to answer a lookup."""
    lowered = f" {_normalise_for_matching(query)}"
    return any(marker in lowered for marker in _WORK_REQUEST_MARKERS)


def _looks_like_short_non_answer(text: str) -> bool:
    """A terse brush-off/promise with no content and no question.

    Language-agnostic safety net: a model that says "Sure." / "I'll do that." /
    a one-line decline in another language still never actually acted. With zero
    tools used on a work request, that is not a result. A genuine clarifying
    question ("?") is left alone.
    """
    answer = str(text or "").strip()
    if not answer or "?" in answer:
        return False
    if len(answer) > 400:
        return False
    if re.search(r"\d", answer):
        return False
    if "http://" in answer or "https://" in answer:
        return False
    lowered = answer.lower()
    if any(marker in lowered for marker in _POLICY_REFUSAL_MARKERS):
        return False
    if any(token in lowered for token in ("source:", "as of", "retrieved")):
        return False
    return True


def _capability_routes(available: Optional[Iterable[str]]) -> list[tuple[str, str]]:
    allowed = None if available is None else set(available)
    return [
        (name, instruction)
        for name, instruction in _CAPABILITY_LADDER
        if allowed is None or name in allowed
    ]


def capability_route_names(available: Optional[Iterable[str]]) -> list[str]:
    """The bound starting routes, for the recovery event's `nextRoutes`."""
    return [name for name, _ in _capability_routes(available)]


def capability_recovery_reason(
    *,
    query: str,
    answer: str,
    tools_used: Iterable[str],
    available: Optional[Iterable[str]],
    recoveries: int,
    step: int,
    max_steps: int,
) -> Optional[str]:
    """Why a zero-tool capability refusal may be recovered, or None.

    Pure and conservative: it fires ONLY when the model declined an actionable
    request without calling a single tool, and a bound route remains. Once a tool
    has run the ordinary route ladder owns the outcome, so this can never
    override a real attempt (or a source restriction).
    """
    if recoveries >= MAX_ANSWER_RECOVERIES:
        return None
    if step >= max_steps:
        return None
    if sources_restricted(query):
        return None
    if list(tools_used):
        return None
    if not is_work_request(query):
        return None
    if not (
        looks_like_capability_refusal(answer)
        or _looks_like_short_non_answer(answer)
    ):
        return None
    if not _capability_routes(available):
        return None
    return "capability_no_tool_call"


def build_capability_instruction(
    *,
    answer: str,
    tools_used: Iterable[str],
    available: Optional[Iterable[str]],
) -> Optional[str]:
    """The deterministic directive for a zero-tool capability refusal."""
    routes = _capability_routes(available)
    if not routes:
        return None
    lines = [
        "## A work request was declined without trying a tool",
        "Your previous reply declined the request before calling a single tool. "
        "That is a routing failure, not a result: the bound schemas — not your "
        "assumption — decide what you can do. Do not repeat the refusal.",
        "Bound routes that can START this work and have NOT been tried:",
    ]
    for index, (name, instruction) in enumerate(routes, start=1):
        lines.append(f"{index}. `{name}` — {instruction}")
    lines.append(
        "Now call one of them. If the work needs an input you do not have, call "
        "`clarify` once with a concrete question — never answer that you cannot "
        "before you have tried at least one bound route. If every bound route "
        "genuinely fails, deliver the closest partial result and name the exact "
        "gap."
    )
    return "\n".join(lines)


def _untried_routes(
    available: Optional[Iterable[str]], tried: Iterable[str],
) -> list[tuple[str, str]]:
    allowed = set(available) if available is not None else None
    used = {str(name) for name in tried}
    routes: list[tuple[str, str]] = []
    for name, instruction in _ROUTE_LADDER:
        if name in used:
            continue
        if allowed is not None and name not in allowed:
            continue
        routes.append((name, instruction))
    return routes


def recovery_reason(
    *,
    query: str,
    answer: str,
    tools_used: Iterable[str],
    available: Optional[Iterable[str]],
    recoveries: int,
    step: int,
    max_steps: int,
) -> Optional[str]:
    """Why recovery is permitted, or None. Pure and conservative."""
    if recoveries >= MAX_ANSWER_RECOVERIES:
        return None
    if step >= max_steps:
        return None
    if sources_restricted(query):
        return None
    # A route refusal OR a capability refusal with no substantive content. The
    # second case is what a literal model produces after one exploratory tool
    # ("I cannot build that"), and it must not end the run while a route remains.
    # It only applies when the DISCOVERY tools are bound, so the ladder can never
    # invent a route a narrow surface does not have.
    available_set = None if available is None else set(available)
    discovery_bound = available_set is None or bool(
        {"tool_search", "capability_request"} & available_set
    )
    refusal = is_bare_refusal(answer) or (
        discovery_bound
        and looks_like_capability_refusal(answer)
        and not _has_substantive_sentence(answer)
    )
    if not refusal:
        return None
    # Recovery is for a BLOCKED ROUTE, not a capability/policy refusal with no
    # attempt behind it (the gap/offer path owns that shape). At least one tool
    # must have run and an untried permitted route must remain.
    used = {str(name) for name in tools_used}
    if not used:
        return None
    if not _untried_routes(available, used):
        return None
    return "blocked_answer"


def build_recovery_instruction(
    *,
    query: str,
    answer: str,
    tools_used: Iterable[str],
    available: Optional[Iterable[str]],
    unavailable_tools: Iterable[str] = (),
    attempt: int = 1,
) -> Optional[str]:
    """The deterministic directive for the next model turn, or None.

    It names only permitted, untried routes. The model still chooses; nothing is
    executed for it, and a refusal after the routes are exhausted is accepted.
    """
    if sources_restricted(query):
        return None
    routes = _untried_routes(available, tools_used)
    if not routes:
        return None
    used = sorted({str(name) for name in tools_used})
    failed = sorted({str(name) for name in unavailable_tools})
    lines = [
        "## Do not end on a blocked route",
        "Your previous reply stopped at a blocker. That is a routing fact, not a "
        "final answer: this run still has steps and the routes below have NOT "
        "been tried.",
    ]
    if used:
        lines.append("Already tried: " + ", ".join(used[:12]) + ".")
    if failed:
        lines.append(
            "Returned UNAVAILABLE or failed: " + ", ".join(failed[:12])
            + " — do not call these again with the same arguments."
        )
    lines.append("Next permitted routes (choose the one that fits):")
    for index, (name, instruction) in enumerate(routes[:6], start=1):
        lines.append(f"{index}. `{name}` — {instruction}")
    lines.append(
        "Now do ONE of: (a) call the next untried route above; (b) deliver the "
        "best partial answer from evidence already held and name the exact gap; "
        "(c) compute the answer from held data. Do not repeat the previous "
        "answer, and do not repeat a failed call. If every permitted route is "
        "genuinely exhausted, say UNAVAILABLE and name the exact missing input."
    )
    if attempt > 1:
        lines.append(
            "This is the final recovery attempt; if no route can produce the "
            "fact, deliver what you have with its provenance and the precise gap."
        )
    return "\n".join(lines)


def render_fallback_block(available: Optional[Iterable[str]], query: str) -> str:
    """A short per-run ladder rendered near the user turn, not in the head.

    The long system prompt already says "find another route"; this block says
    WHICH routes are bound RIGHT NOW, so the model does not have to rediscover
    its surface or invent a tool name. A source restriction is stated explicitly
    so the model does not recover around the user's own rule.
    """
    if sources_restricted(query):
        return (
            "# Source restriction\n"
            "The user restricted which sources may be used. If those sources do "
            "not answer, say precisely what is missing; do NOT route around the "
            "restriction with web, scraper or browser tools."
        )
    routes = _untried_routes(available, [])[:8]
    if not routes:
        return ""
    lines = [
        "# Fallback ladder (this run)",
        "A blocked route is a routing fact, not a verdict. Before saying "
        "UNAVAILABLE, work this ladder in order and stop once the fact is "
        "obtained or the marginal route cannot change the answer:",
    ]
    for index, (name, instruction) in enumerate(routes, start=1):
        lines.append(f"{index}. `{name}` — {instruction}")
    lines.append(
        "Keep what is verified, label page-sourced values WEB/SCRAPER/PARTIAL, "
        "and name the exact gap only after the ladder is exhausted."
    )
    return "\n".join(lines)


def recovery_event(
    *,
    attempt: int,
    answer: str,
    tools_used: Iterable[str],
    available: Optional[Iterable[str]],
) -> dict[str, Any]:
    """A bounded, redacted event payload (no model prose beyond a marker)."""
    routes = _untried_routes(available, tools_used)
    return {
        "attempt": int(attempt),
        "reason": "blocked_answer",
        "answerChars": len(str(answer or "")),
        "nextRoutes": [name for name, _ in routes[:8]],
    }


__all__ = [
    "MAX_ANSWER_RECOVERIES",
    "SUBSTANTIVE_CHARS",
    "build_capability_instruction",
    "build_recovery_instruction",
    "capability_recovery_reason",
    "capability_route_names",
    "is_bare_refusal",
    "is_work_request",
    "looks_like_capability_refusal",
    "recovery_event",
    "recovery_reason",
    "render_fallback_block",
    "sources_restricted",
]
