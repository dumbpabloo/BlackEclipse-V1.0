"""Pure rules for native Research Mode: feature mode, timing, backoff and caps."""

from __future__ import annotations

import datetime as _dt
from typing import Any, Optional

from ..config import flags
from ..recovery.envelope import autonomy_enabled

IDLE_WAIT_S = 120
#: Three quiet wakes with no experiment progress end the session with a visible reason.
EMPTY_WAKES_BEFORE_STOP = 3

_MODES = ("off", "shadow", "on")


def research_mode() -> str:
    """Effective feature mode; global autonomy kill switch vetoes it."""
    raw = flags.get_flag("HARNESS_RESEARCH_LOOP")
    mode = raw if raw in _MODES else "off"
    if not autonomy_enabled():
        return "off"
    return mode


def _parse_iso(value: Any) -> Optional[_dt.datetime]:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = _dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_dt.timezone.utc)
    return parsed


def add_seconds(iso: str, seconds: float) -> str:
    parsed = _parse_iso(iso)
    if parsed is None:
        parsed = _dt.datetime.now(_dt.timezone.utc)
    moment = parsed + _dt.timedelta(seconds=max(0.0, float(seconds)))
    return moment.astimezone(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def seconds_between(earlier: Any, later: Any) -> Optional[float]:
    first, second = _parse_iso(earlier), _parse_iso(later)
    if first is None or second is None:
        return None
    return (second - first).total_seconds()


def quiet_wait_seconds(quiet_wakes: int) -> float:
    """Exponential backoff after quiet wake cycles (2m, 4m, 8m ... capped)."""
    wakes = max(0, int(quiet_wakes or 0))
    if wakes <= 0:
        return 0.0
    return float(IDLE_WAIT_S * (1 << min(wakes - 1, 16)))


def review_wait_seconds(extra_quiet: int = 0) -> float:
    return quiet_wait_seconds(max(1, int(extra_quiet or 0)))


def budget_view(session: dict[str, Any]) -> dict[str, Any]:
    raw = session.get("budget") if isinstance(session.get("budget"), dict) else {}
    usage = session.get("usage") if isinstance(session.get("usage"), dict) else {}
    max_work = int(raw.get("maxWorkTurns") or 12)
    max_reviews = int(raw.get("maxReviews") or 24)
    work = int(session.get("workTurns") or 0)
    reviews = int(session.get("reviewTurns") or 0)
    return {
        "maxWorkTurns": max_work,
        "maxReviews": max_reviews,
        "workTurns": work,
        "reviewTurns": reviews,
        "workRemaining": max(0, max_work - work),
        "reviewRemaining": max(0, max_reviews - reviews),
        "tokens": usage.get("tokens"),
        "maxTokens": raw.get("maxTokens") or 0,
        "costUsd": usage.get("costUsd"),
        "maxCostUsd": raw.get("maxCostUsd") or 0,
        "maxWallMinutes": raw.get("maxWallMinutes") or 120,
        "startedAt": session.get("startedAt"),
        "nextWakeAt": session.get("nextWakeAt"),
        "quietWakes": int(session.get("quietWakes") or 0),
        "maxQuietWakes": int(raw.get("maxQuietWakes") or 3),
    }


def cap_reached(session: dict[str, Any], now: str, *, kind: Optional[str] = None) -> Optional[str]:
    """Return a stop reason when a hard research cap is already exhausted."""
    budget = session.get("budget") if isinstance(session.get("budget"), dict) else {}
    usage = session.get("usage") if isinstance(session.get("usage"), dict) else {}
    if kind in (None, "work") and int(session.get("workTurns") or 0) >= int(budget.get("maxWorkTurns") or 12):
        return "work turn budget exhausted"
    if kind in (None, "review") and int(session.get("reviewTurns") or 0) >= int(budget.get("maxReviews") or 24):
        return "review turn budget exhausted"
    started = session.get("startedAt")
    elapsed = seconds_between(started, now)
    max_minutes = int(budget.get("maxWallMinutes") or 120)
    if elapsed is not None and elapsed >= max_minutes * 60:
        return f"wall-clock limit reached ({max_minutes} min)"
    tokens = usage.get("tokens")
    max_tokens = int(budget.get("maxTokens") or 0)
    if max_tokens > 0 and isinstance(tokens, (int, float)) and tokens >= max_tokens:
        return f"token budget reached ({int(tokens)} / {max_tokens})"
    cost = usage.get("costUsd")
    max_cost = float(budget.get("maxCostUsd") or 0)
    if max_cost > 0 and isinstance(cost, (int, float)) and cost >= max_cost:
        return f"cost budget reached (${float(cost):.2f} / ${max_cost:.2f})"
    if int(session.get("quietWakes") or 0) >= int(budget.get("maxQuietWakes") or 3):
        return "quiet-wake limit reached with no experiment progress"
    return None


__all__ = [
    "EMPTY_WAKES_BEFORE_STOP",
    "IDLE_WAIT_S",
    "add_seconds",
    "budget_view",
    "cap_reached",
    "quiet_wait_seconds",
    "research_mode",
    "review_wait_seconds",
    "seconds_between",
]
