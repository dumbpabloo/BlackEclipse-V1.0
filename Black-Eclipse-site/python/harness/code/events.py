"""The single `code.*` event seam (extracted from `code/tools.py`).

A code tool emits through the run's emitter so the event reaches the live SSE
stream and the persisted trace; when no emitter is attached it degrades to
`ctx.log`. Payloads are content-free (counts, paths, names) — never file contents
and never a secret value. An event must NEVER break a tool call.

The ONE deliberate exception is a file change: `diff_event_payload` carries a
BOUNDED, REDACTED unified diff so the UI can show what changed ("show me the
change" is the point of a code surface). The diff is the user's own content,
secret-shaped spans are scrubbed with the same pattern set the file reader uses,
and the text is hard-capped with an honest truncation marker.
"""

from __future__ import annotations

from typing import Any, Optional

from ..session_index import redact_span
from ..tools import ToolContext, current_tool_call

# The ONE marker for a redacted span in code surfaces — identical to the marker
# the file reader uses. Re-exported through `code/tools.py` for existing callers.
REDACT_MARKER = "«redacted»"

# A diff preview is capped so one event can never carry a whole file.
EVENT_DIFF_MAX_CHARS = 12_000
_TRUNCATED_NOTE = "\n[DIFF TRUNCATED: the change is larger than the preview]\n"

# Diagnostics ride the same change event so the chat row can say "2 errors"
# without a second query. Only the first few are carried; the rest are counted.
MAX_EVENT_DIAGNOSTICS = 5
MAX_DIAGNOSTIC_MESSAGE_CHARS = 300


def _severity(value: Any) -> str:
    text = str(value or "error").strip().lower()
    if text in ("warn", "warning"):
        return "warning"
    if text in ("information", "info"):
        return "information"
    if text == "hint":
        return "hint"
    return "error"


def diagnostics_event_payload(
    payload: Any, *, limit: int = MAX_EVENT_DIAGNOSTICS,
) -> Optional[dict[str, Any]]:
    """A bounded, redacted diagnostics summary for a change event, or None.

    `payload` is the shape `code/post_edit.diagnostics_for` returns. Messages
    are the user's own compiler output, so they are shown back to them — but
    clipped and secret-scrubbed with the same marker the file reader uses.
    `count`/`truncated` stay honest when only a prefix is carried.
    """
    try:
        if not isinstance(payload, dict) or payload.get("status") != "ok":
            return None
        raw = payload.get("diagnostics")
        items = [d for d in raw if isinstance(d, dict)] if isinstance(raw, list) else []
        if not items and payload.get("lsp") != "ok":
            # No verdict and no structural entry: unavailable, never "clean".
            return None
        errors = sum(1 for d in items if _severity(d.get("severity")) == "error")
        warnings = sum(1 for d in items if _severity(d.get("severity")) == "warning")
        total = int(payload.get("count") or len(items))
        shown: list[dict[str, Any]] = []
        for item in items[: max(0, int(limit))]:
            message = " ".join(str(item.get("message") or "").split())[:MAX_DIAGNOSTIC_MESSAGE_CHARS]
            entry: dict[str, Any] = {
                "severity": _severity(item.get("severity")),
                "message": redact_span(message, REDACT_MARKER),
            }
            for key in ("line", "column", "source", "code"):
                value = item.get(key)
                if isinstance(value, int):
                    entry[key] = value
                elif isinstance(value, str) and value.strip():
                    entry[key] = value.strip()[:80]
            shown.append(entry)
        return {
            "errors": errors,
            "warnings": warnings,
            "count": total,
            "shown": len(shown),
            "truncated": max(0, total - len(shown)),
            "engine": str(payload.get("engine") or ""),
            "lsp": str(payload.get("lsp") or ""),
            "file": str(payload.get("file") or ""),
            "items": shown,
        }
    except Exception:  # noqa: BLE001 - a diagnostics preview must never break a call
        return None


def attach_change_diagnostics(
    previews: list[dict[str, Any]], data: Any,
) -> list[dict[str, Any]]:
    """Attach the edit's diagnostics to the preview(s) it describes.

    Kept here (next to the payload shape) so a write handler stays thin. A
    multi-file change only attaches diagnostics to the preview whose path the
    pending payload names; a single-file change owns them unconditionally.
    """
    diagnostics = diagnostics_event_payload(data.get("diagnostics") if isinstance(data, dict) else None)
    if diagnostics:
        for preview in previews:
            if len(previews) == 1 or not diagnostics.get("file") or diagnostics["file"] == preview.get("path"):
                preview["diagnostics"] = diagnostics
    return previews


async def emit_code_event(ctx: ToolContext, event_type: str, data: dict[str, Any]) -> None:
    """Emit a `code.*` event on the run's emitter, or degrade to `ctx.log`.

    The executing tool call id is stamped on every code event when the caller
    did not already provide one, so the UI can attach a change to its tool row
    without inferring it from ordering or paths.
    """
    call_id = current_tool_call()
    if call_id and "toolCallId" not in data:
        data = {**data, "toolCallId": call_id}
    emitter = getattr(ctx, "emitter", None)
    if emitter is not None:
        try:
            await emitter.emit(event_type, data)
            return
        except Exception:  # noqa: BLE001 - an event must never break a tool call
            pass
    try:
        if ctx.log is not None:
            ctx.log(event_type, data)
    except Exception:  # noqa: BLE001
        pass


async def emit_patch_applied(ctx: ToolContext, workspace_id: str, item: dict[str, Any]) -> None:
    """Emit one `code.patch.applied` event for an applied patch op.

    `item` is the op's audit record from `patch.apply`. The event carries the
    bounded, redacted diff preview so the UI can show WHAT changed; `from` is
    included for a move. Assembly lives here so `code/tools.py` stays thin.
    """
    preview = diff_event_payload(item) or {}
    if item.get("movedFrom"):
        preview["from"] = item["movedFrom"]
    await emit_code_event(ctx, "code.patch.applied", {
        "workspaceId": workspace_id, "op": item["op"], "path": item["path"],
        "bytes": item["bytesWritten"], "hashBefore": item["contentHashBefore"],
        "hashAfter": item["contentHashAfter"], **preview,
    })


def diff_event_payload(record: Any) -> Optional[dict[str, Any]]:
    """A bounded, redacted unified-diff payload for a change event, or None.

    `record` is any dict carrying `diff` / `additions` / `deletions` /
    `truncated` (a patch `AppliedOp`, an fs `preview_for` result, …). Returns
    `{diff, additions?, deletions?, diffTruncated}` with the diff secret-scrubbed
    and capped at `EVENT_DIFF_MAX_CHARS`. Never raises — a preview must never
    break a tool call.
    """
    try:
        if not isinstance(record, dict):
            return None
        diff = record.get("diff")
        if not isinstance(diff, str) or not diff.strip():
            return None
        text = redact_span(diff, REDACT_MARKER)
        truncated = record.get("diffTruncated") is True or record.get("truncated") is True
        if len(text) > EVENT_DIFF_MAX_CHARS:
            text = text[:EVENT_DIFF_MAX_CHARS] + _TRUNCATED_NOTE
            truncated = True
        out: dict[str, Any] = {"diff": text, "diffTruncated": truncated}
        additions = record.get("additions")
        deletions = record.get("deletions")
        if isinstance(additions, int):
            out["additions"] = additions
        if isinstance(deletions, int):
            out["deletions"] = deletions
        return out
    except Exception:  # noqa: BLE001 - a preview must never break a tool call
        return None


def redact_output(text: str) -> tuple[str, int]:
    """Redact secret-shaped spans before anything reaches the model.

    Returns `(cleaned, count)`. The count is the number of LINES that
    changed, so the event can name it without naming the secret.

    A command that prints a key, a token or a password would otherwise put it
    in the conversation, in the run blob and in the ledger. The file-read path
    has done this since Phase 1 (`code/tools.py`); the command and shell paths
    did not, and they are the paths a model can most easily push a secret
    through.

    It lives here because `events.py` already owns `REDACT_MARKER` and the
    `redact_span` primitive, and because `code/shell_tools.py` and
    `code/command_tools.py` import EACH OTHER - a helper in either one would
    be a circular import.
    """
    cleaned_lines: list[str] = []
    changed = 0
    for line in (text or "").splitlines():
        redacted = redact_span(line, REDACT_MARKER)
        if redacted != line.strip():
            changed += 1
        cleaned_lines.append(redacted)
    return "\n".join(cleaned_lines), changed


__all__ = [
    "EVENT_DIFF_MAX_CHARS",
    "MAX_EVENT_DIAGNOSTICS",
    "REDACT_MARKER",
    "attach_change_diagnostics",
    "diagnostics_event_payload",
    "diff_event_payload",
    "emit_code_event",
    "emit_patch_applied",
    redact_output,
]
