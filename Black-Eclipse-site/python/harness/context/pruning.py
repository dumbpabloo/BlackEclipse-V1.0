"""Prune old tool output before summarising (W2 + research-backed token optimization).

Tool output is the fastest-growing part of a long run. The first ladder stage
replaces old tool text with a small handle-shaped placeholder. The full text is
already in `ToolOutputStore` when it was truncated; this stage never prunes the
last few results or loses evidence/provenance.

Research-backed methods implemented here:

  1. **Zero-loss duplicate observation deduplication** (ACON, ICML 2026):
     when a run calls the same tool and receives an identical payload later in
     the trajectory, the earlier copy is replaced by a tiny pointer to the
     newer call — even for protected finance/research tools, with zero data loss.
  2. **Action- and evidence-preserving observation masking** (*The Complexity
     Trap*, Lindenbauer et al., NeurIPS 2026, arXiv:2508.21433; *CoACT*, Zhu
     et al., 2026): non-protected old outputs keep compact action cues
     (durable `tout_...` handles, exit codes, error lines) so the agent does
     not re-run tools; very large protected finance/research outputs (>2.4k
     chars) outside the recent window are structurally compressed (head +
     provenance/citation lines + tail) instead of sitting raw in context forever.
  3. **KV-cache-aware strided batching** (*Beyond Token Savings*, Satish et al.,
     Sep 2026, arXiv:2609.32961): `maybe_prune_for_run` defers small 1-message
     prunes until a batch stride or character-savings threshold is reached,
     keeping the prompt prefix byte-for-byte stable between strides to preserve
     provider KV prompt-cache hits.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

from langchain_core.messages import ToolMessage

# Names whose results carry evidence/provenance and must not be blanked.
_PROTECTED_PREFIXES = (
    "research_", "market_", "finance_", "retrieval_", "quant_", "portfolio_",
    "ledger_", "trade_", "source", "citation", "artifact", "document_",
)

# Discovery/tooling results must survive the prune stage completely untouched:
# losing the discovered schema forces the model to search again on the next
# step (the search -> prune -> search loop). Full-result handles are the same.
_PROTECTED_NAMES = frozenset({
    "tool_search",
    "load_tool_schema",
    "read_tool_output",
    "response_style_guide",
    "response_block_schema",
})

# Metric/experiment payloads are evidence: blanking them left the operator unable
# to re-read the rows a final answer cited. They are compressed (head + provenance
# + tail) instead of replaced by a placeholder — but they are NOT discovery
# results, so they still participate in the prune stage.
_PROTECTED_EVIDENCE_NAMES = frozenset({
    "calculate_metrics",
    "calculate_performance_metrics",
    "run_backtest",
    "run_parameter_sweep",
    "compare_experiments",
    "inspect_trades",
    "get_experiment_status",
    "model_catalog",
    "analysis_run",
    # Bridge tools carry computed values and bridged tool evidence (e.g. a
    # GX-1 `tool_code` EMA/RSI/ATR calculation or a `tool_invoke(broker_bars)`).
    # Masking them to a placeholder left the model unable to state its own
    # computed result without re-running the work.
    "tool_code",
    "tool_invoke",
})
_EVIDENCE_HINTS = re.compile(
    r'"(handles|sourceUrl|citation|artifact|computation|recordId|evidence)"',
    re.IGNORECASE,
)
_HANDLE_RE = re.compile(r"\btout_[a-f0-9]{8,32}\b")
_CUE_LINE_RE = re.compile(
    r"(exit\s*code|returncode|status\s*[:=]|error\s*[:=]|exception\s*[:=]|traceback|unavailable\s*:)",
    re.IGNORECASE,
)
_PLACEHOLDER_PREFIXES = (
    "[pruned tool result:",
    "[pruned duplicate tool result:",
    "[compressed tool result:",
)

_MIN_CHARS = 200
#: Protected finance/research outputs larger than this (outside `protect_last`)
#: are structurally compressed while preserving head, tail, and provenance.
PROTECTED_COMPRESS_MIN_CHARS = 2_400
_PROTECTED_HEAD_CHARS = 400
_PROTECTED_TAIL_CHARS = 240
_PROTECTED_EVIDENCE_BUDGET = 600

#: KV-cache-aware batching defaults for `maybe_prune_for_run`: defer mutating
#: the prefix until at least this many old messages OR this many saved chars
#: are ready, avoiding per-step KV-cache invalidation.
DEFAULT_PRUNE_STRIDE = 4
DEFAULT_MIN_SAVINGS_CHARS = 6_000


def _is_placeholder(content: str) -> bool:
    return content.startswith(_PLACEHOLDER_PREFIXES)


def _is_discovery_tool(message: Any) -> bool:
    return str(getattr(message, "name", "") or "") in _PROTECTED_NAMES


def _is_protected(message: Any) -> bool:
    name = str(getattr(message, "name", "") or "")
    if name in _PROTECTED_NAMES or name in _PROTECTED_EVIDENCE_NAMES:
        return True
    if name.startswith(_PROTECTED_PREFIXES):
        return True
    content = str(getattr(message, "content", "") or "")
    return bool(_EVIDENCE_HINTS.search(content[:2_000]))


def _extract_action_cues(content: str) -> str:
    """CoACT-style compact cues: durable handle IDs + first status/error line.

    The offload handle is appended AFTER the bounded text, so scanning only the
    first 4k lost it and the pruned row could never be paged back. Scan the
    whole content for the engine-generated `tout_...` id; status/error cues stay
    bounded to the head.
    """
    cues: list[str] = []
    handles = _HANDLE_RE.findall(content)
    if handles:
        unique_handles = list(dict.fromkeys(handles))[:2]
        cues.append("handles=" + ",".join(unique_handles))
    for line in content[:4_000].splitlines():
        stripped = line.strip()
        if stripped and _CUE_LINE_RE.search(stripped):
            cues.append("cue=" + stripped[:120])
            break
    return (" | " + " | ".join(cues)) if cues else ""


def _compress_protected_content(name: str, content: str) -> str:
    """Evidence-preserving structural compression for large protected outputs.

    Preserves the head, any lines carrying provenance/evidence keys or durable
    handles, and the tail, while collapsing the bulky middle payload.
    """
    total = len(content)
    head = content[:_PROTECTED_HEAD_CHARS]
    tail = content[total - _PROTECTED_TAIL_CHARS:]
    middle = content[_PROTECTED_HEAD_CHARS: total - _PROTECTED_TAIL_CHARS]

    evidence_lines: list[str] = []
    used = 0
    for line in middle.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if _EVIDENCE_HINTS.search(stripped) or _HANDLE_RE.search(stripped):
            snippet = stripped[:200]
            if used + len(snippet) > _PROTECTED_EVIDENCE_BUDGET:
                break
            evidence_lines.append(snippet)
            used += len(snippet) + 1

    preserved_body = "\n".join(evidence_lines)
    omitted = max(0, total - len(head) - len(tail) - len(preserved_body))
    marker = f"[compressed tool result: {name}, omitted={omitted} of {total} chars]"
    if preserved_body:
        return f"{marker}\n{head}\n...\n{preserved_body}\n...\n{tail}"
    return f"{marker}\n{head}\n...\n{tail}"


def _stable_id(message: Any, call_id: str, index: int) -> str:
    # Preserve the message ID: `GraphState.messages` uses LangGraph's
    # `add_messages`, which merges by id. A replacement without the original
    # id is APPENDED, so every prune pass would grow the conversation with a
    # duplicate tool result per step. Fall back to a stable id derived from
    # the call id when the runtime message had none.
    return getattr(message, "id", None) or f"tool-{call_id or index}"


def prune_tool_messages(
    messages: list[Any],
    *,
    protect_last: int = 4,
    min_chars: int = _MIN_CHARS,
    dedupe: bool = True,
    compress_protected_min_chars: int = PROTECTED_COMPRESS_MIN_CHARS,
) -> tuple[list[Any], int]:
    """Return `(messages, pruned_count)`; never raises.

    A pruned message keeps its role, tool_call_id and name. The placeholder
    keeps the original character count (and compact action cues) so the model
    knows what was removed without needing to re-run the tool.
    """
    out = list(messages or [])
    indexes = [i for i, m in enumerate(out) if isinstance(m, ToolMessage)]
    keep = set(indexes[-max(0, int(protect_last)):]) if protect_last > 0 else set()
    min_len = max(1, int(min_chars))
    pruned = 0

    # Stage 1 (ACON): zero-loss deduplication of identical earlier observations.
    # If an exact (name, content) copy appears later in the trajectory, the
    # earlier copy can be safely replaced even for protected tools.
    if dedupe and len(indexes) > 1:
        latest_by_sig: dict[tuple[str, str], tuple[int, str]] = {}
        for index in indexes:
            message = out[index]
            if _is_discovery_tool(message):
                continue
            content = str(getattr(message, "content", "") or "")
            if len(content) < min_len or _is_placeholder(content):
                continue
            name = str(getattr(message, "name", "") or "tool")
            digest = hashlib.sha256(content.encode("utf-8", errors="replace")).hexdigest()
            latest_by_sig[(name, digest)] = (index, str(getattr(message, "tool_call_id", "") or ""))

        for index in indexes:
            message = out[index]
            if _is_discovery_tool(message):
                continue
            content = str(getattr(message, "content", "") or "")
            if len(content) < min_len or _is_placeholder(content):
                continue
            name = str(getattr(message, "name", "") or "tool")
            digest = hashlib.sha256(content.encode("utf-8", errors="replace")).hexdigest()
            latest_idx, latest_call_id = latest_by_sig.get((name, digest), (-1, ""))
            if latest_idx > index:
                call_id = getattr(message, "tool_call_id", "")
                out[index] = ToolMessage(
                    content=(
                        f"[pruned duplicate tool result: {name}, "
                        f"same_as={latest_call_id or latest_idx}, original_chars={len(content)}]"
                    ),
                    tool_call_id=call_id,
                    name=name,
                    id=_stable_id(message, call_id, index),
                )
                pruned += 1

    # Stage 2 (The Complexity Trap + CoACT): mask older non-protected outputs
    # with action cues, and structurally compress very large protected outputs.
    for index in indexes:
        if index in keep:
            continue
        message = out[index]
        if _is_discovery_tool(message):
            continue
        content = str(getattr(message, "content", "") or "")
        if len(content) < min_len or _is_placeholder(content):
            continue
        name = str(getattr(message, "name", "") or "tool")
        call_id = getattr(message, "tool_call_id", "")

        if _is_protected(message):
            if compress_protected_min_chars > 0 and len(content) >= compress_protected_min_chars:
                compressed = _compress_protected_content(name, content)
                if len(compressed) < len(content):
                    out[index] = ToolMessage(
                        content=compressed,
                        tool_call_id=call_id,
                        name=name,
                        id=_stable_id(message, call_id, index),
                    )
                    pruned += 1
            continue

        cues = _extract_action_cues(content)
        out[index] = ToolMessage(
            content=f"[pruned tool result: {name}, original_chars={len(content)}{cues}]",
            tool_call_id=call_id,
            name=name,
            id=_stable_id(message, call_id, index),
        )
        pruned += 1
    return out, pruned


def _total_tool_chars(messages: list[Any]) -> int:
    return sum(
        len(str(getattr(m, "content", "") or ""))
        for m in (messages or [])
        if isinstance(m, ToolMessage)
    )


async def maybe_prune_for_run(
    messages: list[Any],
    emitter: Any,
    step: int,
    *,
    stride: int = DEFAULT_PRUNE_STRIDE,
    min_savings_chars: int = DEFAULT_MIN_SAVINGS_CHARS,
) -> tuple[list[Any], int]:
    """Run the W2 prune stage in on/shadow mode, emitting a bounded event.

    Uses KV-cache-aware strided batching (*Beyond Token Savings*, 2026): when
    `stride > 1`, small 1-message prunes are deferred until at least `stride`
    messages or `min_savings_chars` are ready to be reclaimed, keeping the
    prompt prefix stable between strides so provider KV caches stay warm.
    """
    from ..config import flags  # noqa: PLC0415

    mode = flags.get_flag("HARNESS_COMPRESSION_LADDER")
    if mode not in ("on", "shadow"):
        return list(messages or []), 0
    original = list(messages or [])
    before_chars = _total_tool_chars(original)
    pruned, count = prune_tool_messages(original)
    after_chars = _total_tool_chars(pruned)
    saved_chars = max(0, before_chars - after_chars)

    should_commit = count > 0 and (
        stride <= 1 or count >= stride or saved_chars >= min_savings_chars
    )
    deferred = bool(count > 0 and not should_commit)
    result = pruned if (mode == "on" and should_commit) else original
    try:
        await emitter.emit("context.pruned", {
            "step": int(step or 0),
            "prunedToolResults": count if should_commit else 0,
            "pendingPruneCount": count if deferred else 0,
            "savedChars": saved_chars if should_commit else 0,
            "deferred": deferred,
            "mode": mode,
        })
    except Exception:  # noqa: BLE001
        pass
    return result, (count if should_commit else 0)


__all__ = [
    "DEFAULT_MIN_SAVINGS_CHARS",
    "DEFAULT_PRUNE_STRIDE",
    "PROTECTED_COMPRESS_MIN_CHARS",
    "maybe_prune_for_run",
    "prune_tool_messages",
]
