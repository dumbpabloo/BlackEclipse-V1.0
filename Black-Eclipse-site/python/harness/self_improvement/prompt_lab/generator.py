"""Candidate generation for the Prompt Lab.

The optimizer model is called N times per step (not once for N candidates), so
each sample is independent and can use the configured temperature. The model
never decides acceptance: its text goes through validation and the real
evaluator.
"""

from __future__ import annotations

import inspect
from typing import Any, Callable

from ...model_runtime import get_runtime
from ...schemas import ModelSettings
from .meta_prompt import parse_generated_candidates

InvokeFn = Callable[[str], Any]


def _content_text(result: Any) -> str:
    text = getattr(result, "content", None)
    if text is None:
        text = result
    if isinstance(text, list):
        return " ".join(str(part) for part in text)
    return str(text or "")


def build_model_invoke(settings: ModelSettings) -> InvokeFn:
    """One model invocation, using the existing runtime and factory.

    A provider failure is raised, never replaced with a fabricated candidate.
    """
    from ...models import build_chat_model  # noqa: PLC0415 - keep imports light

    runtime = get_runtime()
    resolution = runtime.resolve_for_run(settings, task="prompt_lab_optimizer")
    model = runtime.build(
        resolution.settings, builder=build_chat_model, adapter=resolution.adapter,
    )

    async def invoke(prompt: str) -> str:
        call = getattr(model, "ainvoke", None)
        if callable(call):
            result = await call(prompt)
        else:
            result = model.invoke(prompt)
            if inspect.isawaitable(result):
                result = await result
        return _content_text(result)

    return invoke


async def _call(invoke: InvokeFn, prompt: str) -> str:
    result = invoke(prompt)
    if inspect.isawaitable(result):
        result = await result
    return _content_text(result)


async def generate_candidates(
    meta_prompt: str,
    *,
    n: int,
    invoke: InvokeFn,
) -> list[str]:
    """Generate up to ``n`` independent candidates, preserving sample order.

    Duplicate outputs are kept here; the validator/loop deduplicates against the
    existing trajectory so the reason is recorded in one place. If one sample
    fails, the other samples still count; a total failure raises because an
    empty step would make the trajectory look healthier than it is. Temperature
    belongs to the resolved model settings, not to this function, so the exact
    provider payload is owned by the runtime.
    """
    count = max(1, int(n))
    texts: list[str] = []
    errors: list[str] = []
    # Sequential on purpose: a provider rate limit should not be multiplied by
    # N simultaneous calls, and order makes the step reproducible.
    for _ in range(count):
        try:
            text = await _call(invoke, meta_prompt)
        except Exception as exc:  # noqa: BLE001 - record the failure, keep samples
            errors.append(f"{type(exc).__name__}: {exc}"[:300])
            continue
        texts.extend(parse_generated_candidates(text))
    if not texts and errors:
        raise RuntimeError(
            "the optimizer produced no usable candidate: " + "; ".join(errors[:3])
        )
    return texts


__all__ = ["InvokeFn", "build_model_invoke", "generate_candidates"]
