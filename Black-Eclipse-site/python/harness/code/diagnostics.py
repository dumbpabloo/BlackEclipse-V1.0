"""Self-diagnostics ring buffer and read-only `eclipse_diagnostics` tool.

Captures recent Python harness tracebacks, frontend/build errors, and failed
test summaries in a bounded, secret-redacted ring buffer so Creator Mode
(`/create`) and `/eclipsesdk` can inspect Eclipse's own recent errors directly.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
import re
from typing import Any, Literal, Optional

DiagnosticScope = Literal["all", "python", "frontend", "tests"]

_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(sk-[A-Za-z0-9_-]{8,})"),
    re.compile(r"(Bearer\s+[A-Za-z0-9._-]{8,})", re.IGNORECASE),
    re.compile(r"((?:api[_-]?key|token|secret|password)\s*[=:]\s*['\"]?)([^\s'\",;]{6,})", re.IGNORECASE),
)


def redact_text(text: str) -> str:
    """Redact common API keys, bearer tokens, and secret assignments."""
    out = str(text or "")
    out = _SECRET_PATTERNS[0].sub("[REDACTED_KEY]", out)
    out = _SECRET_PATTERNS[1].sub("Bearer [REDACTED_TOKEN]", out)
    out = _SECRET_PATTERNS[2].sub(r"\1[REDACTED]", out)
    return out


@dataclass(frozen=True)
class DiagnosticEntry:
    id: str
    scope: Literal["python", "frontend", "tests"]
    summary: str
    detail: str
    file_path: Optional[str]
    line: Optional[int]
    timestamp: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "scope": self.scope,
            "summary": self.summary,
            "detail": self.detail,
            "filePath": self.file_path,
            "line": self.line,
            "timestamp": self.timestamp,
        }


class DiagnosticsBuffer:
    """Bounded, redacted ring buffer of recent Eclipse runtime/build/test errors."""

    def __init__(self, *, max_entries: int = 100) -> None:
        self._entries: deque[DiagnosticEntry] = deque(maxlen=max(1, int(max_entries)))
        self._seq = 0

    def record(
        self,
        scope: Literal["python", "frontend", "tests"],
        summary: str,
        detail: str = "",
        *,
        file_path: Optional[str] = None,
        line: Optional[int] = None,
    ) -> DiagnosticEntry:
        self._seq += 1
        entry = DiagnosticEntry(
            id=f"diag_{self._seq}",
            scope=scope,
            summary=redact_text(summary)[:500],
            detail=redact_text(detail)[:4000],
            file_path=file_path,
            line=line,
            timestamp=datetime.now(timezone.utc).isoformat(),
        )
        self._entries.append(entry)
        return entry

    def query(
        self,
        *,
        scope: DiagnosticScope = "all",
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        cap = max(1, min(int(limit), 50))
        items = list(self._entries)
        if scope != "all":
            items = [e for e in items if e.scope == scope]
        return [e.to_dict() for e in reversed(items[-cap:])]

    def clear(self) -> None:
        self._entries.clear()


_DEFAULT_BUFFER = DiagnosticsBuffer()


def get_diagnostics_buffer() -> DiagnosticsBuffer:
    return _DEFAULT_BUFFER


def eclipse_diagnostics(
    *,
    scope: DiagnosticScope = "all",
    limit: int = 10,
    buffer: Optional[DiagnosticsBuffer] = None,
) -> dict[str, Any]:
    """Read-only tool returning recent redacted Eclipse diagnostics."""
    buf = buffer or _DEFAULT_BUFFER
    entries = buf.query(scope=scope, limit=limit)
    return {
        "scope": scope,
        "count": len(entries),
        "entries": entries,
    }


__all__ = [
    "DiagnosticEntry",
    "DiagnosticScope",
    "DiagnosticsBuffer",
    "eclipse_diagnostics",
    "get_diagnostics_buffer",
    "redact_text",
]
