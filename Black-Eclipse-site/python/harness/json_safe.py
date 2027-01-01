"""Standard-JSON sanitizer for event and SSE payloads.

Python's ``json.dumps`` emits bare ``NaN``/``Infinity`` tokens by default, which
JavaScript's ``JSON.parse`` rejects — one such value silently dropped a whole
``analysis.completed`` frame (and its interactive Plotly figures). Replace
non-finite floats with ``null`` recursively before anything crosses the wire.
"""

from __future__ import annotations

import math
from typing import Any


def _sanitize(value: Any, active: set[int]) -> Any:
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        marker = id(value)
        if marker in active:
            return "[Circular]"
        active.add(marker)
        try:
            return {str(k): _sanitize(v, active) for k, v in value.items()}
        finally:
            active.remove(marker)
    if isinstance(value, (list, tuple)):
        marker = id(value)
        if marker in active:
            return "[Circular]"
        active.add(marker)
        try:
            return [_sanitize(v, active) for v in value]
        finally:
            active.remove(marker)
    return value


def json_safe(value: Any) -> Any:
    """Return a copy with non-finite floats replaced by ``None``.

    Self-referential containers become ``"[Circular]"`` so sanitizing an output
    can never raise ``RecursionError`` before the size-bounded serializer's own
    ``ValueError`` fallback runs.
    """
    return _sanitize(value, set())


__all__ = ["json_safe"]
