"""Transient provider cooldowns: a goal WAITS through them, never blocks on one.

The model gateway parks a credential after a 401/402/429 and knows exactly when
it frees. That is a short, self-healing pause — not the permanent failure class
(missing key, exhausted quota, broken entitlement) that ends a goal at once. The
goal runtime matches a run failure here to choose `wait` + a wake time instead
of `blocked`, so the goal resumes without operator action.
"""

from __future__ import annotations

import re

from ..config import flags

#: Stable substrings of a "the pool has nothing usable right now" run error.
TRANSIENT_WAIT_MARKERS: tuple[str, ...] = (
    "all credentials for this provider are cooling",
    "credential_cooldown",
)

#: The gateway appends the pool's exact remaining cooldown, e.g.
#: "... (next key available in 240s)".
_COOLDOWN_SECONDS_RE = re.compile(r"available in (\d+)s")

#: Default ceiling when the message carries no exact time (older rows).
_DEFAULT_CEILING_S = 300.0


def is_transient_cooldown(message: str) -> bool:
    text = (message or "").lower()
    return any(marker in text for marker in TRANSIENT_WAIT_MARKERS)


def cooldown_wait_seconds(message: str) -> float:
    """How long to park the goal before retrying a cooling credential pool.

    The gateway knows the pool's exact recovery time; trust it (up to one hour)
    so the goal wakes once, when the key is actually back, instead of waking
    early and spending turns on a provider that is still cooling. The configured
    ceiling is only the fallback when an older row carries no exact time.
    """
    match = _COOLDOWN_SECONDS_RE.search(message or "")
    if match:
        try:
            return min(3600.0, max(5.0, float(match.group(1)) + 5.0))
        except (TypeError, ValueError):
            pass
    cap = float(flags.get_int("HARNESS_GOAL_COOLDOWN_WAIT_S") or _DEFAULT_CEILING_S)
    return min(3600.0, max(30.0, cap))


__all__ = ["TRANSIENT_WAIT_MARKERS", "cooldown_wait_seconds", "is_transient_cooldown"]
