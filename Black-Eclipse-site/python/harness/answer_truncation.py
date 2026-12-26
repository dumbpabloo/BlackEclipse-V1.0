"""Detect a final answer that was cut off before it finished (2026-12-12).

A run that reports `completed` must not ship a message that stops mid-sentence.
The model runtime already knows when a provider stopped because of the output
limit (`finish_reason` / `stop_reason` on the response metadata), but the graph
used to discard that fact and accept the partial text as the answer. This module
is PURE: it classifies a response/text pair, writes the deterministic
continuation directive, and merges a continuation with the prefix it continues.

Nothing here calls a model or a tool, and nothing widens the run's surface. The
graph owns the bounded loop; `final_answer.finish_turn` fails the run with
`TRUNCATED` when the bound is spent.
"""

from __future__ import annotations

import re
from typing import Any, Optional

#: How many extra model turns one run may spend finishing a cut-off answer.
MAX_TRUNCATION_CONTINUATIONS = 2

#: Finish reasons that explicitly mean "the provider hit its output ceiling".
_TRUNCATED_FINISH_REASONS = frozenset({
    "length",
    "max_tokens",
    "max_output_tokens",
    "max_completion_tokens",
    "token_limit",
    "tokens_exceeded",
    "max_tokens_exceeded",
})

#: A last word that cannot end a completed prose answer. This is the cheap
#: heuristic that catches "...45 candidate strategies tested, on" even when a
#: provider omits its finish reason.
_DANGLING_WORDS = frozenset({
    "a", "an", "and", "as", "at", "be", "because", "but", "by", "can", "could",
    "for", "from", "had", "has", "have", "in", "into", "is", "it", "may",
    "might", "must", "of", "on", "or", "over", "should", "so", "than", "that",
    "the", "then", "to", "under", "using", "via", "was", "were", "which",
    "while", "will", "with", "would",
})

#: Finish reasons that explicitly mean the provider stopped normally.
_COMPLETE_FINISH_REASONS = frozenset({
    "stop",
    "end_turn",
    "completed",
    "stop_sequence",
})

#: Characters that may legitimately close a finished answer (after whitespace).
_TERMINAL_CHARS = frozenset({".", "!", "?", "…", "。", "！", "？", "`", ")", "]", "}",
                             "\"", "'", "”", "’", "|", "*", "_", "%"})

_WORD_RE = re.compile(r"([A-Za-z][A-Za-z'-]*)\s*$")
_ARTIFACTS_LINE_RE = re.compile(r"^\s*\*{0,2}artifacts\s*:\s*.+$", re.IGNORECASE)
_LIST_LINE_RE = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+.+$")
_HR_LINE_RE = re.compile(r"^\s*(?:[-*_]\s*){3,}$")


def _metadata(response: Any) -> dict[str, Any]:
    meta = getattr(response, "response_metadata", None)
    return meta if isinstance(meta, dict) else {}


def _first_str(data: dict[str, Any], keys: tuple[str, ...]) -> str:
    for key in keys:
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def finish_reason(response: Any) -> Optional[str]:
    """The provider's finish/stop reason, normalized to lower case, or None."""
    meta = _metadata(response)
    value = _first_str(meta, ("finish_reason", "stop_reason", "stopReason", "finishReason", "done_reason"))
    if not value:
        details = meta.get("incomplete_details")
        if isinstance(details, dict):
            value = _first_str(details, ("reason", "code"))
    if not value:
        message_meta = getattr(response, "usage_metadata", None)
        if isinstance(message_meta, dict):
            value = _first_str(message_meta, ("finish_reason", "stop_reason"))
    return value.lower().replace("-", "_").replace(" ", "_") or None


def truncated_by_finish_reason(response: Any) -> bool:
    """Whether the provider explicitly stopped at its output ceiling."""
    reason = finish_reason(response)
    return bool(reason and reason in _TRUNCATED_FINISH_REASONS)


def looks_truncated_text(text: str, *, provider_stopped: bool = False) -> bool:
    """A conservative last-resort check for prose that stops mid-sentence.

    Structured endings (a closed code fence, a table row, a list item, a bold
    span, a horizontal rule, or the required `Artifacts:` line) are left alone.
    When the provider explicitly reported a normal stop (`provider_stopped=True`),
    only a genuine dangling word triggers truncation recovery.
    """
    answer = str(text or "").strip()
    if not answer:
        return False
    # A closed code fence is a complete structured ending, even without '.'.
    if answer.endswith("```"):
        return False
    if answer[-1] in _TERMINAL_CHARS:
        return False
    last_line = answer.splitlines()[-1].strip()
    if not last_line:
        return False
    # A Markdown table row, horizontal rule, or heading/list label is structured.
    if last_line.startswith("|") and last_line.endswith("|"):
        return False
    if _HR_LINE_RE.match(last_line):
        return False
    if last_line.startswith(("#", ">")) and last_line.endswith((":", "|")):
        return False
    # Eclipse's own quant contract ends with `Artifacts: <ids>` (no trailing '.').
    if _ARTIFACTS_LINE_RE.match(last_line):
        return False
    match = _WORD_RE.search(answer)
    if len(answer) >= 20 and match and match.group(1).lower() in _DANGLING_WORDS:
        return True
    # A short bullet/list line without a dangling word is a complete item.
    if _LIST_LINE_RE.match(last_line):
        return False
    if provider_stopped:
        return False
    if len(answer) < 40:
        return False
    # A long prose answer with no terminal punctuation was almost certainly cut.
    return len(answer) >= 200


def assess_truncation(response: Any, text: str) -> tuple[bool, str]:
    """`(truncated, reason)` for a final model response."""
    if truncated_by_finish_reason(response):
        return True, f"finish_reason:{finish_reason(response)}"
    reason = finish_reason(response)
    provider_stopped = bool(reason and reason in _COMPLETE_FINISH_REASONS)
    body = str(text or "").strip()
    if looks_truncated_text(body, provider_stopped=provider_stopped):
        return True, "unterminated_answer"
    return False, ""


def merge_continuation(prefix: str, continuation: str) -> str:
    """Join a cut-off prefix with the model's continuation.

    A model that re-answered the whole thing wins: its text already contains the
    prefix, so the combined answer is just the new text. Otherwise the two are
    joined at the cut point, inserting a single space only when the cut was
    between words.
    """
    before = str(prefix or "")
    after = str(continuation or "")
    if not before:
        return after
    if not after:
        return before
    if after.strip().startswith(before.strip()):
        return after
    if before.strip() in after:
        return after
    left = before.rstrip()
    right = after.lstrip()
    if not left:
        return right
    if not right:
        return left
    if left[-1].isalnum() and right[0].isalnum():
        return f"{left} {right}"
    return f"{left}{right}"


def build_continuation_instruction(text: str, reason: str = "") -> str:
    """The deterministic directive for the next model turn.

    It asks for a real continuation, not a fresh essay: the runtime already has
    the prefix and will merge it. The final call to action makes a long goal
    durable even if the chat message is cut again.
    """
    tail = str(text or "").strip()[-240:]
    lines = [
        "## Your previous answer was cut off",
        "The previous reply ended before it was finished"
        + (f" ({reason})" if reason else "")
        + ". Do not repeat the whole answer. Continue from exactly where it "
        "stopped, finish the reasoning, and end with the verdict/conclusion the "
        "user asked for.",
    ]
    if tail:
        lines.append("The last text the reader already has:")
        lines.append(f"```\n{tail}\n```")
    lines.append(
        "Keep the completion compact. If the deliverable is long, write the full "
        "report to a file/artifact now and return its path in the closing lines."
    )
    return "\n".join(lines)


__all__ = [
    "MAX_TRUNCATION_CONTINUATIONS",
    "assess_truncation",
    "build_continuation_instruction",
    "finish_reason",
    "looks_truncated_text",
    "merge_continuation",
    "truncated_by_finish_reason",
]
