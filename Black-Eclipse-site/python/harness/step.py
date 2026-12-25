"""The ONE model-call path for an agent step (Round 5 / C1).

`graph.agent_node` used to call `model_stream.ainvoke_streaming` directly. That
meant the runtime's retry/backoff/circuit-breaker was bypassed on the only path
that matters, and the per-call timeout was the run timeout.

This module owns the call instead:

  * one `RetryPolicy` (operator-tunable, test-injectable);
  * one hard per-call timeout, clamped by the run deadline;
  * `model.retry` is a durable event, so a retry is visible in the trace;
  * a retry is refused once any text has already streamed (retrying would
    duplicate the user-visible answer).

It deliberately does NOT classify or wrap the final exception: the graph's
existing handling of context overflow / provider failure stays authoritative.
"""

from __future__ import annotations

import asyncio
import os
from typing import Any, Optional

from .model_runtime import ErrorClass, classify_exception
from .model_stream import ainvoke_streaming
from .retry_policy import RetryPolicy, RunDeadline, is_retryable, retry_async

# A single model call may never occupy the whole run budget by default. A
# provider that streams no bytes for this long is treated as dead; the run
# deadline still governs the total. 120 s bounds a stalled call so the
# retry/fallback chain gets a turn inside the QA budget (QA O1).
try:
    MODEL_CALL_TIMEOUT_CEILING_S = max(
        10.0,
        min(300.0, float((os.environ.get("HARNESS_MODEL_CALL_TIMEOUT_S") or "").strip() or 120.0)),
    )
except (TypeError, ValueError):
    MODEL_CALL_TIMEOUT_CEILING_S = 120.0


def _cache_hint_target(model: Any) -> Any:
    """The chat model that actually owns `extra_body`.

    `bind_tools` wraps the model in a `RunnableBinding` (langchain-core 1.x
    names the subclass `_ChatModelBinding`). Attribute READS forward to the
    bound model, but a write on the wrapper is refused by pydantic
    ("object has no field 'extra_body'"). Unwrap the binding chain first.
    """
    seen: set[int] = set()
    target = model
    while id(target) not in seen:
        seen.add(id(target))
        bound = getattr(target, "bound", None)
        if bound is None:
            break
        target = bound
    return target


def _drop_prompt_cache_key(model: Any) -> bool:
    """Remove an OpenAI `prompt_cache_key` hint from a built model, once.

    Returns True only when a hint was actually present, so the caller cannot
    loop: a second call finds nothing to drop.
    """
    target = _cache_hint_target(model)
    extra = getattr(target, "extra_body", None)
    if isinstance(extra, dict) and extra.get("prompt_cache_key"):
        remaining = {key: value for key, value in extra.items() if key != "prompt_cache_key"}
        try:
            target.extra_body = remaining or None
        except Exception:  # noqa: BLE001 - a future wrapper must not mask the provider error
            # The hint could not be removed: report "not dropped" so the caller
            # re-raises the provider's original rejection instead of retrying an
            # unchanged request (or, worse, surfacing a pydantic error).
            return False
        return True
    return False


def _is_request_rejection(exc: BaseException) -> bool:
    """A 400/422 is the shape a gateway uses for an unknown extra field."""
    try:
        return classify_exception(exc).status_code in (400, 422)
    except Exception:  # noqa: BLE001
        return False


class _CountingEmitter:
    """Forwards to the real emitter and counts streamed text deltas."""

    def __init__(self, inner: Any) -> None:
        self._inner = inner
        self.deltas = 0

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)

    async def emit(self, event_type: str, data: Optional[dict[str, Any]] = None) -> Any:
        return await self._inner.emit(event_type, data)

    def emit_sync(self, event_type: str, data: Optional[dict[str, Any]] = None) -> None:
        self._inner.emit_sync(event_type, data)

    def emit_transient(self, event_type: str, data: Optional[dict[str, Any]] = None) -> None:
        if event_type == "model.delta" and isinstance(data, dict):
            if str(data.get("text") or ""):
                self.deltas += 1
        self._inner.emit_transient(event_type, data)


async def invoke_model_step(
    model: Any,
    messages: list[Any],
    *,
    timeout_s: float,
    emitter: Any,
    finalizing: bool,
    deadline: Optional[RunDeadline] = None,
    policy: Optional[RetryPolicy] = None,
    step: int = 0,
    provider_id: Optional[str] = None,
    model_id: Optional[str] = None,
    resolution: Any = None,
    fallback_build: Any = None,
    run_id: str = "",
    first_token_timeout_s: Optional[float] = None,
    max_run_tokens: Optional[int] = None,
    credential_pool: Any = None,
    usage_anchor_store: Any = None,
    anchor_id: str = "",
    history_chars: int = 0,
    gateway: Any = None,
) -> Any:
    """Invoke the model for one agent step.

    W1: when a `resolution` is supplied the call goes through the one
    `ModelGateway`/`ModelRuntime` path. The legacy retry path remains for tests
    and direct callers that have no resolution.

    W2.6: the provider cache marker is applied here, immediately before the
    request, so the state/message log keeps plain text and every attempt gets
    the same marker.
    """
    from .prompt_segments import apply_cache_markers  # noqa: PLC0415

    _provider = str(
        provider_id
        or getattr(getattr(resolution, "settings", None), "provider", "")
        or ""
    )
    messages = apply_cache_markers(list(messages or []), provider=_provider)
    if resolution is not None:
        from .config import flags as _flags  # noqa: PLC0415
        from .model_runtime.gateway import GatewayRequest, ModelGateway  # noqa: PLC0415

        request = GatewayRequest(
            model=model,
            messages=messages,
            timeout_s=timeout_s,
            finalizing=finalizing,
            emitter=emitter,
            resolution=resolution,
            run_id=run_id,
            step=step,
            task="agent",
            first_token_timeout_s=first_token_timeout_s,
            fallback_build=fallback_build,
            max_attempts=(policy or RetryPolicy.from_env()).attempts,
            max_run_tokens=max_run_tokens,
            credential_pool=credential_pool,
            usage_anchor_store=usage_anchor_store,
            anchor_id=anchor_id,
            history_chars=history_chars,
            deadline=deadline,
        )
        mode = _flags.get_flag("HARNESS_MODEL_GATEWAY")
        if mode == "off":
            pass  # fall through to the legacy path below
        else:
            active = gateway or ModelGateway()
            if mode == "shadow":
                # W1.1: record the plan only. The legacy call remains authoritative.
                await active.plan(request)
            else:
                try:
                    result = await active.stream(request)
                except Exception as exc:  # noqa: BLE001
                    if _is_request_rejection(exc) and _drop_prompt_cache_key(model):
                        await emitter.emit("prompt.cache.degraded", {
                            "provider": _provider or provider_id,
                            "reason": "prompt_cache_key rejected; retried without it",
                        })
                        result = await active.stream(request)
                    else:
                        raise
                return result.response

    retry_policy = policy or RetryPolicy.from_env()
    counted = _CountingEmitter(emitter)

    async def _attempt() -> Any:
        call_timeout = float(timeout_s)
        if deadline is not None:
            remaining = deadline.remaining()
            if remaining <= 0.0:
                raise asyncio.TimeoutError()
            call_timeout = min(call_timeout, remaining)
        try:
            return await ainvoke_streaming(
                model, messages, call_timeout, counted, finalizing,
            )
        except Exception as exc:  # noqa: BLE001
            # W25: a rejected cache hint must degrade, not kill the run. Only
            # before any text streamed (a retry would duplicate the answer).
            if (
                counted.deltas == 0
                and _is_request_rejection(exc)
                and _drop_prompt_cache_key(model)
            ):
                await emitter.emit("prompt.cache.degraded", {
                    "provider": provider_id,
                    "reason": "prompt_cache_key rejected; retried without it",
                })
                return await ainvoke_streaming(
                    model, messages, call_timeout, counted, finalizing,
                )
            raise

    async def _on_retry(attempt: int, delay: float, exc: BaseException) -> None:
        error = classify_exception(
            exc, provider_id=provider_id, model_id=model_id,
        )
        await emitter.emit("model.retry", {
            "step": step,
            "attempt": attempt + 1,
            "maxAttempts": retry_policy.attempts,
            "delayMs": int(round(delay * 1000.0)),
            "errorClass": error.error_class.value,
            "statusCode": error.status_code,
        })

    def _retryable(exc: BaseException) -> bool:
        # Once any text has been shown to the user, a retry would duplicate it.
        if counted.deltas > 0:
            return False
        return is_retryable(exc)

    return await retry_async(
        _attempt,
        retry_policy,
        on_retry=_on_retry,
        deadline=deadline,
        retryable=_retryable,
    )


def effective_call_timeout(run_timeout_s: float) -> float:
    """The per-call ceiling: never the whole run, never zero."""
    return max(1.0, min(float(run_timeout_s), MODEL_CALL_TIMEOUT_CEILING_S))


__all__ = [
    "MODEL_CALL_TIMEOUT_CEILING_S",
    "effective_call_timeout",
    "invoke_model_step",
]
