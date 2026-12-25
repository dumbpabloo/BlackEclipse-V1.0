"""Redacted ShareGPT / JSONL trajectory exporter for evaluation & fine-tuning.

Exports completed Eclipse agent runs from the canonical run store into standard
ShareGPT JSONL format (`{"id", "conversations", "metadata"}`) while routing
EVERY string through `observability.redaction.Redactor` so secrets, tokens, and
credentials can never leak into a training or evaluation dataset.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable, Optional

from ..observability.redaction import Redactor


def _safe_str(value: Any, redactor: Redactor, *, limit: int = 16_000) -> str:
    redacted = redactor.redact(value)
    if isinstance(redacted, str):
        text = redacted
    else:
        text = json.dumps(redacted, ensure_ascii=False, default=str)
    return text[:limit]


def run_to_sharegpt(
    run: dict[str, Any],
    tool_executions: Iterable[dict[str, Any]] = (),
    *,
    redactor: Optional[Redactor] = None,
) -> Optional[dict[str, Any]]:
    """Convert one completed run + its tool executions into a ShareGPT record.

    Returns `None` if the run lacks a prompt or final assistant output.
    """
    red = redactor or Redactor()
    query = str(run.get("query") or run.get("input") or "").strip()
    output = str(run.get("output") or "").strip()
    if not query or not output:
        return None

    conversations: list[dict[str, str]] = [
        {"from": "human", "value": _safe_str(query, red)},
    ]

    for tool in tool_executions:
        tool_name = str(tool.get("toolName") or tool.get("name") or "unknown_tool")
        tool_args = tool.get("input") if "input" in tool else tool.get("args", {})
        call_payload = {"name": tool_name, "arguments": red.redact(tool_args)}
        conversations.append({
            "from": "function_call",
            "value": json.dumps(call_payload, ensure_ascii=False, default=str)[:8_000],
        })
        obs = tool.get("output") if "output" in tool else tool.get("result", "")
        conversations.append({
            "from": "observation",
            "value": _safe_str(obs, red, limit=8_000),
        })

    conversations.append({"from": "gpt", "value": _safe_str(output, red)})

    return {
        "id": str(run.get("id") or ""),
        "conversations": conversations,
        "metadata": {
            "agentId": str(run.get("agentId") or ""),
            "status": str(run.get("status") or ""),
            "model": str(run.get("model") or ""),
            "createdAt": run.get("createdAt"),
            "toolCount": len(list(tool_executions)) if not isinstance(tool_executions, list) else len(tool_executions),
        },
    }


def export_trajectories_jsonl(
    run_store: Any,
    output_path: str | Path,
    *,
    limit: int = 200,
    only_completed: bool = True,
    require_all_tools_ok: bool = False,
    redact_pii: bool = False,
) -> dict[str, Any]:
    """Export redacted ShareGPT trajectories from `run_store` to a JSONL file."""
    redactor = Redactor(redact_pii=redact_pii)
    out_file = Path(output_path)
    out_file.parent.mkdir(parents=True, exist_ok=True)

    runs = run_store.list_runs(limit=limit) if hasattr(run_store, "list_runs") else []
    exported = 0
    skipped = 0

    with out_file.open("w", encoding="utf-8") as handle:
        for run in runs:
            if only_completed and str(run.get("status") or "").lower() != "completed":
                skipped += 1
                continue
            run_id = str(run.get("id") or "")
            tools = (
                run_store.list_tool_executions(run_id)
                if run_id and hasattr(run_store, "list_tool_executions")
                else []
            )
            if require_all_tools_ok and any(not bool(t.get("ok", True)) for t in tools):
                skipped += 1
                continue
            record = run_to_sharegpt(run, tools, redactor=redactor)
            if record is None:
                skipped += 1
                continue
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
            exported += 1

    return {
        "ok": True,
        "path": str(out_file),
        "exported": exported,
        "skipped": skipped,
    }


__all__ = ["export_trajectories_jsonl", "run_to_sharegpt"]
