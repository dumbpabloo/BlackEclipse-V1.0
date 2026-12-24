"""Pure helpers for the governed live-strategy trial service (`live.py`)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Optional

from .data import INTERVAL_SECONDS
from .errors import QuantError

#: Same clock-skew allowance the bot runner uses: MT5 server stamps may be
#: ahead of the process clock (UTC+2), but no genuine feed is hours ahead.
_LIVE_MAX_CLOCK_SKEW_S = 3 * 60 * 60


def _series_is_fresh_for_live(series: Any, interval: str,
                              now: Optional[datetime] = None) -> bool:
    """Whether the newest bar is fresh enough for a live signal on this timeframe.

    Mirrors `automation.trading_policy.is_fresh`: within 2.5 primary bars of now
    and no more than the skew allowance ahead. A clean but stale cache series
    fails this check so the live path falls through to the broker's own bars.
    """
    if series is None or not getattr(series, "length", 0):
        return False
    seconds = float(INTERVAL_SECONDS.get(interval) or 0)
    if seconds <= 0:
        return False
    timestamps = getattr(series, "timestamps", None) or []
    if not timestamps:
        return False
    try:
        moment = datetime.fromisoformat(str(timestamps[-1]).replace("Z", "+00:00"))
    except ValueError:
        return False
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    reference = now or datetime.now(timezone.utc)
    if reference.tzinfo is None:
        reference = reference.replace(tzinfo=timezone.utc)
    age = (reference - moment).total_seconds()
    return -_LIVE_MAX_CLOCK_SKEW_S <= age <= seconds * 2.5


class LiveGateError(QuantError):
    """A named gate refusal; the code is stable for the UI and the tests."""

    def __init__(self, code: str, message: str,
                 detail: dict[str, Any] | None = None) -> None:
        super().__init__(message, detail=detail)
        self.code = code


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _json(value: Any) -> str:
    return json.dumps(value or {}, sort_keys=True, ensure_ascii=False, default=str)


def _loads(value: Any, default: Any) -> Any:
    if value in (None, ""):
        return default
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def _future(value: Any) -> bool:
    text = str(value or "").strip()
    if not text:
        return False
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        return when > datetime.now(timezone.utc)
    except ValueError:
        return False
