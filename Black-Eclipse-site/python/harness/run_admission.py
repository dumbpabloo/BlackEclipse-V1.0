"""Run admission helpers: background work never crowds out interactive chat.

`autorun_*` (automation bots) and `taskrun_*` (task scheduler / goal runs) are
background work. A bounded background semaphore keeps a cloud of interval bots
from saturating the runtime, the machine and the model provider while a person
is chatting. Foreground runs keep the existing `HARNESS_MAX_CONCURRENT_RUNS`
contract (default 0 = unbounded).
"""

from __future__ import annotations

import asyncio
import os
from typing import Any, Optional

BACKGROUND_PREFIXES = ("autorun_", "taskrun_")
DEFAULT_MAX_BACKGROUND_RUNS = 3


def _limit(name: str, default: int, environ: Optional[dict[str, str]] = None) -> int:
    value = (environ if environ is not None else os.environ).get(name) or str(default)
    try:
        return max(0, int(str(value).strip()))
    except (TypeError, ValueError):
        return max(0, int(default))


def is_background_run(request: Any) -> bool:
    run_id = str(getattr(request, "runId", "") or "")
    return run_id.startswith(BACKGROUND_PREFIXES)


def build_run_slots(
    environ: Optional[dict[str, str]] = None,
) -> tuple[Optional[asyncio.Semaphore], Optional[asyncio.Semaphore]]:
    """Return (foreground_slots, background_slots); None means unbounded."""
    foreground = _limit("HARNESS_MAX_CONCURRENT_RUNS", 0, environ)
    background = _limit(
        "HARNESS_MAX_BACKGROUND_RUNS", DEFAULT_MAX_BACKGROUND_RUNS, environ
    )
    return (
        asyncio.Semaphore(foreground) if foreground > 0 else None,
        asyncio.Semaphore(background) if background > 0 else None,
    )


def run_slots_for(service: Any, request: Any) -> Optional[asyncio.Semaphore]:
    if is_background_run(request):
        return getattr(service, "_background_slots", None)
    return getattr(service, "_run_slots", None)


__all__ = [
    "BACKGROUND_PREFIXES",
    "DEFAULT_MAX_BACKGROUND_RUNS",
    "build_run_slots",
    "is_background_run",
    "run_slots_for",
]
