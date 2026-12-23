"""Per-run directives that keep a trade request from becoming a research project.

Two turns look alike to a language model and must not: "analyze X and place a
trade" (an execution request with a brief justification) and "analyze X" (a
research request). Without a deterministic nudge the first one browses news and
scrapers until its step budget runs out, and no order is ever placed.

The block is added to the per-run `runtime_context`, never to the byte-stable
system head, so it cannot invalidate the prompt cache. It grants nothing: the
tools, the mandate caps and the demo-only rule are enforced by the service. A
miss only means the model keeps the generic prompt guidance.

Detection is lexical and deterministic. A refusal ("do not place a trade") and a
question ("should I buy...") always win, so advice is never turned into an order.
"""

from __future__ import annotations

import re
from typing import Any, Optional

#: An execution verb. Word-bounded so "seller" or "opening" never match.
_TRADE_VERB_RE = re.compile(r"\b(place|buy|sell|submit|execute|open)\b")
_TRADE_NOUNS = ("order", "trade", "position", "lot", "mandate")
#: A research/backtest marker means the "entry"/"exit"/"all" words describe a
#: rule, not an execution request. Checked before the close/trade heuristics.
_ANALYSIS_MARKERS = (
    "backtest", "back-test", "back test", "simulate", "simulation",
    "in-sample", "out-of-sample", "walk-forward", "walk forward",
    "historical bars", "historical price", "historical daily",
)
_TRADE_REFUSALS = (
    "do not place", "don't place", "dont place", "do not buy", "don't buy",
    "dont buy", "do not sell", "don't sell", "dont sell", "do not trade",
    "don't trade", "dont trade", "no trade", "no order", "without placing",
    "without trading", "do not close", "don't close", "dont close", "no close",
    "analysis only", "just analyze", "only analyze",
    "explain only", "paper only",
)
_TRADE_QUESTION_PREFIXES = ("should i", "should we", "is it a good", "would you", "what if i")

_TRADE_CLOSE_RE = re.compile(
    r"\b(close|exit|flatten|liquidate|square off|cash out|get out)\b"
)
_TRADE_CLOSE_NOUNS = ("position", "trade", "order", "exposure", "all", "everything")

_TRADE_MODIFY_RE = re.compile(
    r"\b(move|trail|tighten|loosen|adjust|breakeven|break even)\b"
)
_TRADE_MODIFY_NOUNS = ("stop", "take profit", "target", "bracket", "sl", "tp")

# An actual order-execution request (verb + order noun, or an explicit lot/units
# buy/sell). Generic words inside strategy rules ("I place the SL at C2's low",
# "C3 closes above C2") must NOT match this; only a real order command does.
_ORDER_EXEC_RE = re.compile(
    r"\b(?:place|submit|execute|send|open)\b(?:\s+[^\s]+){0,4}\s+"
    r"(?:order|trade|position|lots?|mandate)\b"
    r"|\b(?:place|submit|execute|send|open)\s+(?:a\s+|an\s+|the\s+)?(?:buy|sell)\b"
    r"|\b(?:buy|sell)\s+(?:\d+(?:\.\d+)?\s*)?(?:lots?|shares?|units?|contracts?)\b",
    re.IGNORECASE,
)


def _has_word(text: str, words: tuple[str, ...]) -> bool:
    """Word-bounded noun match (never a raw substring like "all" in "allow")."""
    return any(
        re.search(rf"\b{re.escape(word)}(?:s|es)?\b", text) for word in words
    )


def trading_intent_block(query: str) -> str:
    """The per-run directive for a trade or close turn ("" when not one)."""
    text = (query or "").strip().lower()
    if not text or any(marker in text for marker in _TRADE_REFUSALS):
        return ""
    if text.startswith(_TRADE_QUESTION_PREFIXES):
        return ""
    # A BACKTEST / simulation is research, not execution. Its rule text legitimately
    # says "entry" and "exit", and its acceptance text says "all" — which the close
    # heuristic used to read as "close all positions", narrowing the run to the
    # 18-tool trade surface and hiding get_historical_prices/analysis_run.
    # Strategy rule text says "close" (a candle body) and "trade" on a bar
    # series; only an explicit order command overrides an analysis marker.
    if any(marker in text for marker in _ANALYSIS_MARKERS) and not _ORDER_EXEC_RE.search(text):
        return ""
    close_match = _TRADE_CLOSE_RE.search(text)
    entry_match = _TRADE_VERB_RE.search(text)
    # "Place a trade on XAUUSD, then close it" is an ENTRY request followed by an
    # exit, not a close-only turn. The old order (close checked first) saw the
    # word "trade" + "close" and emitted "# Close request / never call
    # order_preview", which made a manual order card impossible to raise. Decide
    # by the earliest execution verb: close first = close request; enter first =
    # trading request (the close is a follow-up risk-reducing action).
    close_first = bool(close_match) and _has_word(text, _TRADE_CLOSE_NOUNS) and not (
        entry_match and entry_match.start() < close_match.start()
        and _has_word(text, _TRADE_NOUNS)
    )
    if close_first:
        return (
            "# Close request\n"
            "This turn asks to close exposure, so treat it as an execution task. Do "
            "not research, do not open a new order, and never call `order_preview`.\n"
            "Call `position_close` with `all: true` when the user wants to step out "
            "of everything, with the `ticket` they named, or with `symbol` to close "
            "one instrument. Pass `volume` for a partial close. Closing only reduces "
            "exposure, so it needs no mandate, no approval and no live arm; the only "
            "connection is resolved for you, so do not ask for an id. It works on a "
            "demo or a live connection.\n"
            "Report each ticket, its close price and any broker refusal."
        )
    if _TRADE_MODIFY_RE.search(text) and _has_word(text, _TRADE_MODIFY_NOUNS):
        return (
            "# Modify request\n"
            "This turn asks to change a position's stop/target, so treat it as an "
            "execution task. Do not close and reopen the position, do not research, "
            "and never call `order_preview`.\n"
            "Call `position_modify` with the `ticket` and the new `stopLoss` and/or "
            "`takeProfit` (0 removes a level). It needs no mandate or approval; the "
            "only connection is resolved for you.\n"
            "If the change widens risk (a stop farther away, or removed), say so "
            "plainly before reporting the broker's stored bracket."
        )
    if not _TRADE_VERB_RE.search(text):
        return ""
    if not _has_word(text, _TRADE_NOUNS):
        return ""
    return (
        "# Trading request\n"
        "This turn asks for a trade, so treat it as an execution task with a brief "
        "justification, not a research project. Do not browse the web, search news, "
        "scrape pages or run datasets; a trade does not need a news sweep.\n"
        "1. `broker_quote` for the live price, then `broker_bars` on the broker "
        "symbol (H1 or D1, ~120 bars). It returns the broker's own series and a "
        "deterministic ATR(14); never substitute a proxy ETF for the instrument "
        "being traded. Two reads are enough to place a stop and a target.\n"
        "2. Do not ask the user for a connection id or a mandate id. Use "
        "`broker_connections` only when more than one connection exists; otherwise "
        "`order_preview` resolves the only one.\n"
        "3. Call `order_preview` ONCE with `intent` {symbol, side, type: \"market\", "
        "volume, stopLoss, takeProfit}; size it small (0.01 lots) when the user says "
        "\"small\". It validates the order and creates the single-use approval. It "
        "sends nothing and needs no mandate. Do not call `order_submit` first: "
        "without an operator-created demo mandate it refuses, which is not a "
        "failure of this path.\n"
        "4. Report the preview (symbol, side, volume, stop/target, margin) and tell "
        "the operator the approval card is waiting above the composer. Clicking it "
        "**submits this exact order** through the normal submit route - that card is "
        "the execution path for a manual trade on demo and live, and the operator's "
        "confirmation is the authorization. If the user later says it was approved "
        "or asks why it failed, call `order_ledger` and `broker_positions` and "
        "report the real status/ticket; never repeat a blocker that the ledger "
        "contradicts.\n"
        "If the preview is refused, report the exact reason and stop; never "
        "substitute another account, broker or symbol."
        + (
            "\n5. This turn also mentions closing afterwards. Preview and let the "
            "operator approve the entry FIRST; only after the position exists should "
            "`position_close` be used. Do not treat this as a close-only turn."
            if close_match
            else ""
        )
    )


#: The tools a trade/close/modify turn actually needs. A trade turn binds only
#: these (plus presentation), instead of the agent's ~700-tool surface. The set
#: is deliberately a strict subset of the declared tools; it can never add one.
TRADE_SURFACE_TOOLS = frozenset({
    "broker_connections",
    "broker_readiness",
    "broker_account",
    "broker_positions",
    "broker_orders",
    "broker_quote",
    "broker_bars",
    "broker_mandates",
    "broker_fills",
    "broker_reconciliation",
    "order_ledger",
    "order_preview",
    "order_submit",
    "position_close",
    "position_modify",
    "response_block_schema",
    "response_style_guide",
    "response_validate",
    "clarify",
})

_EFFECT_TOOLS = frozenset({"order_submit", "position_close", "position_modify"})


def _trade_execution_target(
    query: str, available: Any,
) -> tuple[list[str], list[str]] | None:
    """The bound tools and ordered steps for this execution turn, or None.

    One detector for both the recovery directive and the final failure, so a
    refusal can never be recovered (or failed) with a tool the run does not
    actually bind.
    """
    block = trading_intent_block(query)
    if not block:
        return None
    allowed = {str(name) for name in (available or ())}
    if block.startswith("# Trading request") and is_close_only_scope(allowed):
        # A close-only run cannot raise the manual order card; do not force a
        # recovery/failure around a tool the scope deliberately excluded.
        return None
    if block.startswith("# Close request"):
        needed = ["position_close"]
        steps = ["Close the named ticket (or all exposure) with `position_close`."]
    elif block.startswith("# Modify request"):
        needed = ["position_modify"]
        steps = ["Move the stop/target with `position_modify` using the real ticket."]
    else:
        needed = ["broker_quote", "broker_bars", "order_preview"]
        steps = []
        if "broker_quote" in allowed:
            steps.append("`broker_quote` for the live price (report as-of and session state).")
        if "broker_bars" in allowed:
            steps.append("`broker_bars` (H1 or D1, ~120 bars) for the broker's own ATR(14).")
        if "order_preview" in allowed:
            steps.append("`order_preview` once with the exact intent.")
    bound = [name for name in needed if name in allowed]
    if not bound:
        return None
    return bound, steps


def trade_recovery_instruction(
    query: str, available: Any, tools_used: Any, *, attempt: int = 1,
) -> str | None:
    """A one-shot directive when a trade turn answered without calling a tool.

    The model may answer a trade request from memory and describe a surface it
    did not inspect (or repeat an earlier turn's obsolete refusal). That is not
    a trade and not an answer. This names ONLY tools already on the run's
    allowlist and asks for the execution path the directive already specifies.
    It grants nothing and is skipped once any tool has run.
    """
    if list(tools_used or ()):
        return None
    target = _trade_execution_target(query, available)
    if target is None:
        return None
    bound, steps = target
    listed = ", ".join(f"`{name}`" for name in bound)
    action = (
        steps[0] if len(steps) == 1
        else "\n".join(f"{index}. {step}" for index, step in enumerate(steps, start=1))
    )
    lines = [
        "## Act now: the bound trade tools are available",
        "You have not called a tool this turn. A previous reply that named a "
        "different surface is not evidence: the schemas bound right now are "
        f"authoritative, and this run binds {listed}.",
        action,
        "Call at least one bound tool before answering. Report its actual result; "
        "if the broker refuses, report that exact refusal. Do not end on a "
        "surface claim you did not verify.",
    ]
    if attempt > 1:
        lines.append(
            "This is the final recovery attempt: a trade turn that still makes "
            "no tool call will be reported as an execution failure, not a result."
        )
    return "\n".join(lines)


def trade_not_attempted_message(
    query: str, available: Any, tools_used: Any, *,
    recoveries: int, max_recoveries: int,
) -> str | None:
    """The named failure once a toolless trade turn has spent its recovery turns.

    Accepting the model's prose here would report "not done" as the finished
    answer for an execution request. A trade request that never called a tool
    is an execution failure, and the run says so with the tools it never used.
    """
    if recoveries < max_recoveries:
        return None
    if list(tools_used or ()):
        return None
    target = _trade_execution_target(query, available)
    if target is None:
        return None
    bound, _ = target
    listed = ", ".join(f"`{name}`" for name in bound)
    return (
        "TRADE_NOT_ATTEMPTED: the trade request made no tool call after "
        f"{recoveries} forced attempts, so no order was previewed or sent. "
        f"Bound tools that were never called: {listed}."
    )


def is_trade_turn(query: str) -> bool:
    """Whether the per-run trading directive applies to this turn."""
    return bool(trading_intent_block(query))


def narrow_trade_surface(allowed: set[str]) -> set[str]:
    """The trade-turn subset of `allowed`, or `allowed` when it cannot apply.

    A run that cannot submit, close or modify has no business being narrowed
    (the user may be asking a pure analysis question), and a surface with no
    broker tool at all is left untouched, so this can only ever remove.
    """
    if not (_EFFECT_TOOLS & set(allowed)):
        return set(allowed)
    narrowed = {name for name in allowed if name in TRADE_SURFACE_TOOLS}
    return narrowed or set(allowed)


def apply_trade_surface(query: Any, allowed: set[str], resolution: Any):
    """Narrow `allowed` (and the reported resolution) for a trade turn."""
    if not allowed or not is_trade_turn(query):
        return allowed, resolution
    narrowed = narrow_trade_surface(allowed)
    if narrowed == allowed:
        return allowed, resolution
    from dataclasses import replace  # noqa: PLC0415

    return narrowed, replace(
        resolution, allowed=frozenset(narrowed), boundTools=len(narrowed)
    )


#: Tools that can OPEN exposure (request or submit a new order). A manual trade
#: starts at `order_preview` (the operator approval card) and an unattended demo
#: mandate uses `order_submit`.
OPENING_ORDER_TOOLS = frozenset({"order_preview", "order_submit"})
#: Tools that only reduce or re-scope existing exposure (always allowed).
RISK_REDUCING_TOOLS = frozenset({"position_close", "position_modify"})
#: Broker reads; useful for naming a read-only trading surface.
BROKER_READ_TOOLS = frozenset({
    "broker_connections", "broker_readiness", "broker_account", "broker_positions",
    "broker_orders", "broker_quote", "broker_bars", "broker_symbol_info",
    "broker_mandates", "broker_reconciliation", "broker_fills", "order_ledger",
    "trade_plan", "risk_supervisor",
})
SCOPE_ORDER_CAPABLE = "order_capable"
SCOPE_CLOSE_ONLY = "close_only"
SCOPE_READ_ONLY = "read_only"
SCOPE_NONE = "none"
TRADING_SCOPE_CLOSE_ONLY_CODE = "TRADING_SCOPE_CLOSE_ONLY"


def trading_execution_scope(allowed: Any) -> str:
    """The run's trading execution scope, derived from its resolved surface.

    The scope is NOT a separate hidden switch: it is the run's resolved tool
    allowlist (`surface.py` -> agent preset tools / `RunRequest.allowedTools` /
    policy overlay). The default Eclipse Agent includes `order_preview` and
    `order_submit`, so its scope is `order_capable`. A run whose allowlist keeps
    the risk-reducing exits (`position_close` / `position_modify`) but omits the
    order-opening tools is `close_only`; a run with reads only is `read_only`.
    Anything else (including `None`, the unrestricted surface) is order-capable.
    """
    if allowed is None:
        return SCOPE_ORDER_CAPABLE
    names = {str(name) for name in allowed}
    if names & OPENING_ORDER_TOOLS:
        return SCOPE_ORDER_CAPABLE
    if names & RISK_REDUCING_TOOLS:
        return SCOPE_CLOSE_ONLY
    if names & BROKER_READ_TOOLS:
        return SCOPE_READ_ONLY
    return SCOPE_NONE


def is_close_only_scope(allowed: Any) -> bool:
    return trading_execution_scope(allowed) == SCOPE_CLOSE_ONLY


def context_scope_refusal(tool_name: str, ctx: Any) -> Optional[tuple[str, dict[str, Any]]]:
    """Handler-side scope refusal using `ctx.allowed` (message, data) or None."""
    allowed = getattr(ctx, "allowed", None)
    if allowed is None:
        return None
    refusal = trading_scope_refusal(tool_name, allowed)
    if refusal is None:
        return None
    _code, message, data = refusal
    return message, data


def trading_scope_refusal(tool_name: str, allowed: Any) -> Optional[tuple[str, str, dict[str, Any]]]:
    """A named refusal when a close-only scope blocks an order-opening tool.

    Returns `(code, message, data)` or None. The message names the gate, the
    setting/policy that controls it, and the operator's remediation, so a
    refusal is never indistinguishable from a broker or mandate failure.
    """
    if tool_name not in OPENING_ORDER_TOOLS:
        return None
    if trading_execution_scope(allowed) != SCOPE_CLOSE_ONLY:
        return None
    wanted = (
        "`order_preview`"
        if tool_name == "order_preview"
        else "`order_preview` (and `order_submit` only if unattended demo orders are intended)"
    )
    message = (
        f"REFUSED ({TRADING_SCOPE_CLOSE_ONLY_CODE}): `{tool_name}` is blocked by this "
        "run's execution scope, which is close-only (risk-reducing exits only). "
        "The gate is the run's resolved tool allowlist - controlled by the agent "
        "preset's tools (Settings → Agents), the run's allowedTools list, or an "
        "operator policy overlay - not by the broker, the MT5 terminal or a mandate. "
        f"To allow manual orders, add {wanted} to that agent preset / run scope "
        "(or start the chat with the default Eclipse Agent), then retry. Adding "
        "`order_preview` does not bypass the approval card: the operator still "
        "confirms that card and every policy, guardrail and mandate check remains."
    )
    return (
        TRADING_SCOPE_CLOSE_ONLY_CODE,
        message,
        {
            "status": "REFUSED",
            "code": TRADING_SCOPE_CLOSE_ONLY_CODE,
            "gate": "execution_scope",
            "scope": SCOPE_CLOSE_ONLY,
            "tool": tool_name,
            "setting": "agent preset tools / RunRequest.allowedTools / policy overlay",
            "remediation": f"add {wanted} to the agent preset or run allowedTools",
        },
    )


def execution_scope_context(allowed: Any) -> str:
    """A per-run notice when the surface is explicitly close-only.

    The operator and model are told at the start that only exits are bound, which
    setting produced it, and how to enable order preview. Empty for every other
    scope, so the default order-capable run is unchanged.
    """
    if not is_close_only_scope(allowed):
        return ""
    return (
        "# Execution scope: close-only\n"
        "This run's resolved tool allowlist contains the risk-reducing exits "
        "(`position_close`, `position_modify`) but NOT `order_preview` or "
        "`order_submit`. Its execution scope is therefore close-only: you can "
        "close or modify positions, but you cannot raise a manual order approval "
        "card or submit an order. This is an execution-scope setting (the agent "
        "preset's tools in Settings → Agents, the run's allowedTools, or a policy "
        "overlay) - not a broker or mandate failure. If the user asks to open a "
        "trade, say the run is scoped close-only and the operator must add "
        "`order_preview` to the agent preset / run scope (or start a chat with "
        "the default Eclipse Agent) before retrying."
    )


__all__ = [
    "BROKER_READ_TOOLS",
    "OPENING_ORDER_TOOLS",
    "RISK_REDUCING_TOOLS",
    "SCOPE_CLOSE_ONLY",
    "SCOPE_NONE",
    "SCOPE_ORDER_CAPABLE",
    "SCOPE_READ_ONLY",
    "TRADING_SCOPE_CLOSE_ONLY_CODE",
    "TRADE_SURFACE_TOOLS",
    "apply_trade_surface",
    "context_scope_refusal",
    "execution_scope_context",
    "is_close_only_scope",
    "is_trade_turn",
    "narrow_trade_surface",
    "trade_not_attempted_message",
    "trade_recovery_instruction",
    "trading_execution_scope",
    "trading_intent_block",
    "trading_scope_refusal",
]