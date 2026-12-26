"""Final-answer settlement: bounded recovery, C4 settlement and the final state.

Extracted from `graph.py` so the ONE agent loop stays under its size ratchet
without weakening the contract. The graph still owns the loop and the edges;
this module owns the branch that runs when the model returns no tool calls.

Nothing here widens authority: `allowed` is the run's advertised surface, and a
recovery directive names only tools already on it. A refusal after the ladder is
exhausted is accepted.
"""

from __future__ import annotations

from typing import Any, Callable, Optional

from langchain_core.messages import HumanMessage

from .answer_guard import (
    MAX_ANSWER_RECOVERIES,
    build_capability_instruction,
    build_deliverable_instruction,
    build_recovery_instruction,
    capability_recovery_reason,
    capability_route_names,
    deliverable_recovery_reason,
    is_bare_refusal,
    recovery_event,
    recovery_reason,
    render_fallback_block,
)
from .answer_shape import (
    build_shape_instruction,
    shape_event,
    should_fix,
)


async def maybe_recover(
    *,
    request: Any,
    emitter: Any,
    state: dict[str, Any],
    final_text: str,
    allowed: Optional[set[str]],
    step: int,
    max_steps: int,
) -> Optional[tuple[str, int]]:
    """The deterministic directive + next attempt count, or None.

    Emits `answer.recovery_started` when a directive is issued and
    `answer.recovery_exhausted` when the bound has been spent on a refusal.
    """
    recoveries = int(state.get("answer_recoveries", 0) or 0)
    tools_used = list(state.get("tools_used") or [])
    unavailable_tools = list(state.get("unavailable_tools") or [])

    # A strategy/discovery turn that never called the native engine is the same
    # class of failure: the model tried a code-write kit, got PROFILE_DENIED, and
    # refused while `create_strategy`/`run_backtest` were bound. Ask once, naming
    # only the bound tools. This precedes the generic refusal recovery because
    # the wrong route (scaffold_kit) already ran, so the generic path would call
    # the answer "finished work".
    if recoveries < MAX_ANSWER_RECOVERIES and step < max_steps:
        from .quant_intent import strategy_recovery_instruction  # noqa: PLC0415

        has_attachments = bool(getattr(request.input, "documents", None))
        if not has_attachments:
            try:
                from .attached_files import list_context_files  # noqa: PLC0415

                has_attachments = bool(
                    list_context_files(getattr(request, "sessionId", None))
                )
            except Exception:  # noqa: BLE001 - best effort
                has_attachments = False
        strategy_instruction = strategy_recovery_instruction(
            request.input.query, allowed, tools_used, attempt=recoveries + 1,
            has_attachments=has_attachments,
        )
        if strategy_instruction:
            await emitter.emit(
                "answer.recovery_started",
                {
                    "attempt": recoveries + 1,
                    "reason": "strategy_no_engine_call",
                    "answerChars": len(str(final_text or "")),
                },
            )
            return strategy_instruction, recoveries + 1

    # A trade/close/modify turn that answered WITHOUT calling a tool is not a
    # result: the model either answered from memory or repeated an obsolete
    # surface claim. Ask for the execution path once (or twice at the bound),
    # naming only tools already on this run's surface. Never fires after a tool
    # has run — then the generic recovery/gap paths own the outcome.
    if recoveries < MAX_ANSWER_RECOVERIES and step < max_steps:
        from .trading_intent import trade_recovery_instruction  # noqa: PLC0415

        trade_instruction = trade_recovery_instruction(
            request.input.query, allowed, tools_used, attempt=recoveries + 1,
        )
        if trade_instruction:
            await emitter.emit(
                "answer.recovery_started",
                {
                    "attempt": recoveries + 1,
                    "reason": "trade_no_tool_call",
                    "answerChars": len(str(final_text or "")),
                },
            )
            return trade_instruction, recoveries + 1

    # A work request declined with NO tool call is never a result: the model
    # judged the request instead of trying the bound surface. This is
    # model-agnostic — a literal reasoner refuses far more readily — so the
    # runtime asks once for a real attempt before accepting anything. It precedes
    # the generic route ladder, which requires an attempted tool by design.
    capability_reason = capability_recovery_reason(
        query=request.input.query,
        answer=final_text,
        tools_used=tools_used,
        available=allowed,
        recoveries=recoveries,
        step=step,
        max_steps=max_steps,
    )
    if capability_reason:
        instruction = build_capability_instruction(
            answer=final_text, tools_used=tools_used, available=allowed,
        )
        if instruction:
            await emitter.emit(
                "answer.recovery_started",
                {
                    "attempt": recoveries + 1,
                    "reason": capability_reason,
                    "answerChars": len(str(final_text or "")),
                    "nextRoutes": capability_route_names(allowed)[:8],
                },
            )
            return instruction, recoveries + 1

    deliv_reason = deliverable_recovery_reason(
        query=request.input.query,
        answer=final_text,
        tools_used=tools_used,
        available=allowed,
        recoveries=recoveries,
        step=step,
        max_steps=max_steps,
    )
    if deliv_reason:
        deliv_instruction = build_deliverable_instruction(
            query=request.input.query,
            tools_used=tools_used,
            available=allowed,
            attempt=recoveries + 1,
        )
        if deliv_instruction:
            await emitter.emit(
                "answer.recovery_started",
                {
                    "attempt": recoveries + 1,
                    "reason": deliv_reason,
                    "answerChars": len(str(final_text or "")),
                },
            )
            return deliv_instruction, recoveries + 1

    reason = recovery_reason(
        query=request.input.query,
        answer=final_text,
        tools_used=tools_used,
        available=allowed,
        recoveries=recoveries,
        step=step,
        max_steps=max_steps,
    )
    if reason:
        instruction = build_recovery_instruction(
            query=request.input.query,
            answer=final_text,
            tools_used=tools_used,
            available=allowed,
            unavailable_tools=unavailable_tools,
            attempt=recoveries + 1,
        )
        if instruction:
            await emitter.emit(
                "answer.recovery_started",
                recovery_event(
                    attempt=recoveries + 1, answer=final_text,
                    tools_used=tools_used, available=allowed,
                ),
            )
            return instruction, recoveries + 1
    if recoveries >= MAX_ANSWER_RECOVERIES and is_bare_refusal(final_text):
        await emitter.emit(
            "answer.recovery_exhausted",
            {"attempts": recoveries, "reason": "blocked_answer"},
        )
    return None


async def note_final_answer(
    emitter: Any, recoveries: int, final_text: str,
) -> None:
    """Record that a recovered run actually produced an accepted answer."""
    if not recoveries:
        return
    await emitter.emit(
        "answer.recovered",
        {"attempts": recoveries, "answerChars": len(final_text)},
    )


def with_fallback_context(
    runtime_context: str, allowed: Optional[set[str]], query: str,
) -> str:
    """Append the per-run fallback ladder (or the source restriction)."""
    block = render_fallback_block(allowed, query)
    if not block:
        return runtime_context
    return f"{runtime_context}\n\n{block}"


async def finish_turn(
    *,
    request: Any,
    emitter: Any,
    state: dict[str, Any],
    response: Any,
    step: int,
    final_text: str,
    usage_state: dict[str, int],
    plan: Any,
    checks: Any,
    max_steps: int,
    max_tool_calls: Optional[int],
    token_budget: Optional[int],
    budget_spent: bool,
    token_budget_spent: bool,
    finalizing: bool,
    allowed: Optional[set[str]],
    plan_step_id: Optional[str],
    emit_step_completed: Callable[..., Any],
    write_checkpoint: Callable[..., Any],
) -> dict[str, Any]:
    """Settle a no-tool-call turn and return the next graph state.

    Covers the empty-final budget failure, bounded answer recovery, the C4
    evidence settlement and the accepted final state — exactly the behavior the
    graph had inline, now in one testable function.
    """
    # A cut-off answer is not a finished answer. A provider finish reason wins;
    # otherwise prose that stops mid-sentence is caught by a conservative
    # heuristic. Prepend any prefix already streamed before this turn so a
    # continuation is delivered as ONE complete answer.
    from .answer_truncation import (  # noqa: PLC0415
        MAX_TRUNCATION_CONTINUATIONS,
        assess_truncation,
        build_continuation_instruction,
        merge_continuation,
    )

    if state.get("answer_prefix_pending") and state.get("answer_prefix"):
        final_text = merge_continuation(str(state.get("answer_prefix") or ""), final_text)
    truncated, truncation_reason = assess_truncation(response, final_text)
    if truncated:
        continuations = int(state.get("answer_truncation_continuations", 0) or 0)
        await emitter.emit(
            "answer.truncated",
            {
                "reason": truncation_reason,
                "answerChars": len(final_text),
                "attempt": continuations + 1,
            },
        )
        # A FORCED final turn cannot call a tool, so there is no recovery for a
        # guardrail/budget stop. But when the final turn is forced only because
        # the STEP budget is spent (step >= max_steps) and the provider simply cut
        # off a long answer, up to MAX_TRUNCATION_CONTINUATIONS text-only
        # continuation turns are allowed (no tools) — otherwise a long answer
        # that lands on the last step fails as TRUNCATED (QA C1/C4).
        can_continue = (
            (not finalizing and step < max_steps)
            or (finalizing and step >= max_steps)
        ) and continuations < MAX_TRUNCATION_CONTINUATIONS
        if can_continue:
            instruction = build_continuation_instruction(final_text, truncation_reason)
            continued: dict[str, Any] = {
                **state,
                **usage_state,
                "step": step,
                "messages": [
                    *state["messages"], response,
                    HumanMessage(content=instruction),
                ],
                "answer_prefix": final_text,
                "answer_prefix_pending": True,
                "answer_truncation_continuations": continuations + 1,
                "recovery_pending": True,
                "final": None,
            }
            await emit_step_completed(
                step, status="ok",
                tool_calls=int(state.get("tool_calls", 0) or 0),
                tool_errors=int(state.get("tool_errors", 0) or 0),
            )
            return continued
        if truncation_reason == "unterminated_answer" and len(final_text.strip()) >= 200:
            # Heuristic-only (provider did not report length/max_tokens) and the
            # answer is substantial: deliver the usable answer instead of
            # hard-failing the whole run.
            pass
        else:
            message = (
                f"The final answer was cut off after {len(final_text)} characters "
                f"({truncation_reason or 'unknown reason'}) and could not be completed "
                "within the continuation budget."
            )
            error = {"code": "TRUNCATED", "message": message}
            await emitter.emit("run.failed", {"error": error})
            await emit_step_completed(step, status="failed", error=error)
            return {**state, **usage_state, "step": step, "error": error}

    # A forced final turn that produced no text is not an answer. Report the
    # honest failure rather than a blank "completed".
    if finalizing and not final_text.strip():
        if budget_spent:
            message = f"Reached the {max_tool_calls}-tool-call limit without a final answer."
            code = "TOOL_BUDGET_EXCEEDED"
        elif token_budget_spent:
            message = f"Reached the {token_budget}-token budget without a final answer."
            code = "TOKEN_BUDGET_EXCEEDED"
        else:
            message = f"Reached the maximum of {max_steps} steps without a final answer."
            code = "MAX_STEPS_EXCEEDED"
        try:
            from .event_sequence import append_durable  # noqa: PLC0415

            append_durable(request.runId, "skill.tool_budget_exceeded", {
                "maxToolCalls": max_tool_calls,
                "toolCalls": state.get("tool_calls", 0),
            })
        except Exception:  # noqa: BLE001 - audit must not break the run
            pass
        await emitter.emit("run.failed", {"error": {"code": code, "message": message}})
        await emit_step_completed(
            step, status="failed", error={"code": code, "message": message},
        )
        return {
            **state, **usage_state, "step": step,
            "error": {"code": code, "message": message},
        }

    # Bounded answer recovery: a bare refusal is a routing fact, not a verdict.
    # A FORCED final turn (steps/tool/token budget spent) cannot call a tool, so
    # recovery would only spend another turn saying the same thing.
    recovery = None if finalizing else await maybe_recover(
        request=request, emitter=emitter, state=state, final_text=final_text,
        allowed=allowed, step=step, max_steps=max_steps,
    )
    if recovery is not None:
        instruction, recoveries = recovery
        recovered_state: dict[str, Any] = {
            **state,
            **usage_state,
            "step": step,
            "messages": [
                *state["messages"], response,
                HumanMessage(content=instruction),
            ],
            "answer_recoveries": recoveries,
            "recovery_pending": True,
            "final": None,
        }
        await emit_step_completed(
            step, status="ok",
            tool_calls=int(state.get("tool_calls", 0) or 0),
            tool_errors=int(state.get("tool_errors", 0) or 0),
        )
        return recovered_state

    # A trade turn that still made no tool call after its recovery turns is an
    # execution failure, not a finished answer. Never silently accept prose that
    # says "not done" for an explicit execution request.
    if not finalizing:
        from .trading_intent import trade_not_attempted_message  # noqa: PLC0415

        failure = trade_not_attempted_message(
            request.input.query,
            allowed,
            list(state.get("tools_used") or []),
            recoveries=int(state.get("answer_recoveries", 0) or 0),
            max_recoveries=MAX_ANSWER_RECOVERIES,
        )
        if failure:
            error = {"code": "TRADE_NOT_ATTEMPTED", "message": failure}
            await emitter.emit("run.failed", {"error": error})
            await emit_step_completed(step, status="failed", error=error)
            return {**state, **usage_state, "step": step, "error": error}

    # Answer-shape recovery: a generic preamble ("great question", "there are
    # several factors") is not an answer. Narrow, bounded, and skipped when a
    # forced final turn can no longer call a tool.
    fixes = int(state.get("answer_shape_fixes", 0) or 0)
    if should_fix(
        text=final_text, fixes=fixes, finalizing=finalizing,
        step=step, max_steps=max_steps,
    ):
        await emitter.emit("answer.shape_fix_started", shape_event(final_text))
        shaped: dict[str, Any] = {
            **state,
            **usage_state,
            "step": step,
            "messages": [
                *state["messages"], response,
                HumanMessage(content=build_shape_instruction()),
            ],
            "answer_shape_fixes": fixes + 1,
            "answer_prefix": None,
            "answer_prefix_pending": False,
            "recovery_pending": True,
            "final": None,
        }
        await emit_step_completed(
            step, status="ok",
            tool_calls=int(state.get("tool_calls", 0) or 0),
            tool_errors=int(state.get("tool_errors", 0) or 0),
        )
        return shaped

    # C4: record the answer's checkable claims, verify them against this step's
    # evidence, and divert through one bounded replan when a verifier rejects a
    # claim. No plan => exact old behavior.
    replan_needed: Optional[dict[str, Any]] = None
    if plan is not None:
        try:
            replan_needed = plan.finish_answer(
                request.runId, final_text, checks=checks,
            )
        except Exception:  # noqa: BLE001 - plan settlement must not break a run
            pass
    completed: dict[str, Any] = {
        **state,
        **usage_state,
        "step": step,
        "messages": [*state["messages"], response],
        "final": final_text,
        "replan_needed": replan_needed,
        "plan_step_id": plan_step_id,
        "answer_prefix": None,
        "answer_prefix_pending": False,
    }
    await note_final_answer(
        emitter, int(state.get("answer_recoveries", 0) or 0), final_text,
    )
    await write_checkpoint("agent_final", completed)
    await emit_step_completed(
        step, status="ok",
        tool_calls=int(state.get("tool_calls", 0) or 0),
        tool_errors=int(state.get("tool_errors", 0) or 0),
    )
    return completed


__all__ = [
    "finish_turn",
    "maybe_recover",
    "note_final_answer",
    "with_fallback_context",
]
