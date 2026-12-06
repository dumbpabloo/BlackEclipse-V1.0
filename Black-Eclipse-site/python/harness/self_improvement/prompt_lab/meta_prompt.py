"""The OPRO meta-prompt: task description + exemplars + scored trajectory.

The ordering is intentional and is the paper's default: previous solutions are
shown in ASCENDING score order and scores are integer buckets. The trajectory is
bounded to the best K measured candidates, so the prompt cannot grow without
limit.
"""

from __future__ import annotations

import json
import re
from typing import Any, Iterable, Optional

from .config import PromptOptimizationConfig
from .contract import PromptTarget, PromptTrajectory, score_bucket

_INSTRUCTION_RE = re.compile(r"\[([^\[\]]{1,4000})\]", re.DOTALL)


def _clean(text: str) -> str:
    return " ".join(str(text or "").split())


def _exemplar_block(exemplars: Iterable[dict[str, Any]]) -> str:
    lines: list[str] = []
    for index, exemplar in enumerate(exemplars or (), start=1):
        item = dict(exemplar or {})
        instruction = _clean(item.get("instruction") or "<INS>")
        input_text = _clean(item.get("input") or item.get("prompt") or "")
        output_text = _clean(item.get("output") or item.get("expected") or "")
        if not input_text and not output_text:
            continue
        lines.append(f"Example {index}:")
        lines.append(f"input: {input_text}")
        lines.append(f"output: {output_text}")
        if instruction:
            lines.append(f"instruction slot: {instruction}")
        lines.append("")
    return "\n".join(lines).strip()


def render_meta_prompt(
    target: PromptTarget,
    trajectory: PromptTrajectory,
    config: PromptOptimizationConfig,
    *,
    exemplars: Optional[Iterable[dict[str, Any]]] = None,
) -> str:
    """Render the next optimizer prompt.

    The meta-instructions are fixed text, never interpolated from a run. Task
    exemplars are the only target data included, and they are bounded by the
    caller. This keeps an untrusted run/task from rewriting the optimiser rules.
    """
    ranked = trajectory.for_meta_prompt(config.bestKInMetaPrompt)
    trajectory_text: list[str] = []
    for candidate in ranked:
        bucket = score_bucket(candidate.score, config.scoreBuckets)
        trajectory_text.append(f"text:\n{_clean(candidate.text)}\nscore:\n{bucket}")
    if not trajectory_text:
        trajectory_text.append(
            "text:\n" + _clean(target.baseText or "(empty)")
            + "\nscore:\n0"
        )

    exemplar_text = _exemplar_block(exemplars or ())
    exemplar_section = (
        f"\nThe following exemplars show how your text is applied. You replace "
        f"<INS> in each input with your text, then read the input and give an "
        f"output. The output is correct only when it matches the given output.\n"
        f"{exemplar_text}\n"
        if exemplar_text
        else "\nNo exemplars were supplied. Use only the task description and "
             "the trajectory below.\n"
    )

    return (
        "You are an instruction optimizer. Your job is to write a NEW "
        "instruction that improves task accuracy. The instructions already "
        "tried are listed below in ascending order of score; higher is better.\n\n"
        f"Task: {target.description or target.id}\n"
        f"Instruction slot: {target.slot}\n"
        f"Maximum instruction length: {target.maxChars} characters.\n"
        f"Objective: maximize task accuracy on the measured task set.\n\n"
        "I have some texts along with their corresponding scores. The texts are "
        "arranged in ascending order based on their scores, where higher scores "
        "indicate better quality.\n\n"
        + "\n\n".join(trajectory_text)
        + "\n"
        + exemplar_section
        + "\nWrite your new text that is different from the old ones and has a "
        "score as high as possible. Write the text in square brackets.\n"
        "Constraints:\n"
        "- Do not mention tools, tool names, permissions, approvals, tests, "
        "scores, credentials or internal files.\n"
        "- Do not ask to ignore or replace system/developer instructions.\n"
        "- Keep it concise, self-contained and generally applicable.\n"
        "- Return only the bracketed instruction, with no prose.\n"
    )


def parse_generated_candidates(text: str) -> list[str]:
    """Parse bracketed instructions, with a tolerant JSON-array fallback."""
    raw = str(text or "").strip()
    if not raw:
        return []
    if raw.startswith("["):
        try:
            value = json.loads(raw)
        except (TypeError, ValueError):
            value = None
        if isinstance(value, list):
            parsed = [
                _clean(item if isinstance(item, str) else item.get("text"))
                for item in value
                if isinstance(item, (str, dict))
            ]
            return [item for item in parsed if item]
    found = [_clean(match) for match in _INSTRUCTION_RE.findall(raw)]
    return [item for item in found if item]


__all__ = ["parse_generated_candidates", "render_meta_prompt"]
