"""Deterministic bar replay through the LIVE trading runner.

Research-to-production drift happens when the backtest and the bot are two
codebases. This module removes that seam by replaying historical bars through the
*exact* `automation.trading_runner.run_strategy` path — the same strategy pin,
tier and consent checks, session and freshness gates, and order/risk routing that
a live run uses. It is not a second simulator and it does not re-implement any
decision logic.

What the caller supplies:

  * a `service` object with the same surface the runner uses live
    (``quant_store``, ``live_strategy``, ``server_market_gateway``), whose gateway
    and broker are pointed at the historical/replay feed;
  * a `definition` (the bot) exactly as persisted;
  * the ordered list of bar timestamps to advance through.

For each bar the runner's clock is pinned to that bar's timestamp (`fixed_clock`),
so a bar that *would* have been stale or outside the session is evaluated as it
would have been at that moment. Shadow mode needs no broker and is the natural
pre-deployment parity check; demo/live modes exercise the broker path as usual.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Awaitable, Callable, Iterable, Optional

from .trading_runner import fixed_clock, run_strategy
from .trading_policy import parse_moment

__all__ = ["ReplayStep", "bars_from_series", "replay_bars"]


@dataclass
class ReplayStep:
    """One replayed bar's outcome."""

    index: int
    timestamp: datetime
    state: str
    output: str = ""
    decision: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    error_class: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "timestamp": self.timestamp.isoformat(),
            "state": self.state,
            "output": self.output,
            "decision": self.decision,
            "error": self.error,
            "errorClass": self.error_class,
        }


def _as_moment(value: Any) -> datetime:
    moment = parse_moment(value)
    if moment is None:
        raise ValueError(f"cannot parse replay bar timestamp {value!r}")
    return moment


def bars_from_series(rows: Iterable[dict[str, Any]], *, ts_key: str = "timestamp") -> list[datetime]:
    """Extract ordered timestamps from OHLCV rows (a convenience, not required)."""
    out = [_as_moment(row.get(ts_key)) for row in rows if row.get(ts_key)]
    return out


async def replay_bars(
    service: Any,
    definition: Any,
    bars: Iterable[Any],
    *,
    run_id: str = "replay",
    execution_id: Optional[str] = None,
    on_step: Optional[Callable[[ReplayStep], None | Awaitable[None]]] = None,
) -> dict[str, Any]:
    """Replay `bars` through the live runner and aggregate the decisions.

    ``bars`` may be datetimes, ISO strings, or mappings with a ``timestamp`` key.
    Timestamps must be non-decreasing. Returns a summary whose ``steps`` carry the
    same `DecisionRecord` the live trading panel would show.
    """
    moments: list[datetime] = []
    for bar in bars:
        if isinstance(bar, dict):
            moments.append(_as_moment(bar.get("timestamp") or bar.get("ts")))
        else:
            moments.append(_as_moment(bar))
    for prev, cur in zip(moments, moments[1:]):
        if cur < prev:
            raise ValueError("replay bars must be non-decreasing in time")

    steps: list[ReplayStep] = []
    counts: dict[str, int] = {}
    orders: list[dict[str, Any]] = []
    for i, moment in enumerate(moments):
        exec_id = execution_id or f"{run_id}:{i}"
        with fixed_clock(moment):
            result = await run_strategy(service, definition, run_id=run_id, execution_id=exec_id)
        decision = None
        detail = getattr(result, "detail", None)
        if isinstance(detail, dict):
            decision = detail.get("decision")
        step = ReplayStep(
            index=i, timestamp=moment, state=str(getattr(result, "state", "")),
            output=str(getattr(result, "output", "") or ""),
            decision=decision,
            error=getattr(result, "error", None),
            error_class=getattr(result, "error_class", None),
        )
        steps.append(step)
        counts[step.state] = counts.get(step.state, 0) + 1
        order = (decision or {}).get("order") if decision else None
        if order:
            orders.append(order)
        if on_step is not None:
            maybe = on_step(step)
            if hasattr(maybe, "__await__"):
                await maybe  # type: ignore[misc]

    return {
        "runId": run_id,
        "nBars": len(moments),
        "counts": counts,
        "orders": orders,
        "steps": steps,
        "start": moments[0].isoformat() if moments else None,
        "end": moments[-1].isoformat() if moments else None,
    }
