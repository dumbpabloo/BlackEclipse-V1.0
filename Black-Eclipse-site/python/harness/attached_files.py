"""Read-only access to the files attached to a conversation.

The Rust front door stores uploaded/attached files under
``<session root>/<chatId>/context``. The Python runtime may expose those files
to the analysis sandbox (as read-only paths) and to document tools without ever
copying multi-GB datasets into the prompt or into every sandbox stage.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any


def session_root() -> Path:
    override = os.environ.get("BLACK_ECLIPSE_SESSION_ROOT")
    if override and override.strip():
        return Path(override).expanduser().resolve()
    # harness/attached_files.py -> python -> app/site root
    site_root = Path(__file__).resolve().parents[2]
    return site_root / ".black-eclipse" / "sessions"


def _safe_segment(value: str) -> bool:
    text = str(value or "").strip()
    return bool(text) and text not in (".", "..") and all(
        ch.isalnum() or ch in ("_", "-") for ch in text
    )


def list_context_files(session_id: str | None) -> list[dict[str, Any]]:
    """Every file in the conversation's context folder (name, path, bytes)."""
    chat = str(session_id or "").strip()
    if not _safe_segment(chat):
        return []
    root = session_root()
    folder = root / chat / "context"
    if not folder.is_dir():
        return []
    out: list[dict[str, Any]] = []
    try:
        for entry in sorted(folder.iterdir(), key=lambda p: p.name.casefold()):
            try:
                if not entry.is_file():
                    continue
                name = entry.name
                if not name or name.startswith(".") or "/" in name or "\\" in name:
                    continue
                resolved = entry.resolve()
                folder_resolved = folder.resolve()
                if not str(resolved).startswith(str(folder_resolved) + os.sep):
                    continue
                out.append({
                    "name": name,
                    "path": str(resolved),
                    "bytes": resolved.stat().st_size,
                })
            except OSError:
                continue
    except OSError:
        return []
    return out


__all__ = ["list_context_files", "session_root"]
