"""Broker-trade → outcome attribution.

The broker ledger stores individual deals (`BrokerFill`): entries and exits for
one position. This module folds those deals into a closed `TradeOutcome` so the
health engine can judge broker-executed bots, not just the Journal.

It is deliberately honest about missing data: an entry with no recorded stop has
no R-multiple (the engine then refuses to judge rather than guessing), and a
position is only closed when an exit deal exists.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Iterable, Mapping, Optional

from .health import TradeOutcome, _num, _text

_IN = frozenset({"in", "inout"})
_OUT = frozenset({"out", "inout", "out_by"})


def _iso(epoch_ms: Any) -> str:
    try:
        value = int(epoch_ms or 0)
    except (TypeError, ValueError):
        return ""
    if value <= 0:
        return ""
    return datetime.fromtimestamp(value / 1000.0, tz=timezone.utc).isoformat()


def _vwap(rows: Iterable[Mapping[str, Any]]) -> Optional[float]:
    volume = 0.0
    notional = 0.0
    for row in rows:
        amount = _num(row.get("volume"), 0.0) or 0.0
        if amount <= 0:
            continue
        volume += amount
        notional += (_num(row.get("price"), 0.0) or 0.0) * amount
    return (notional / volume) if volume > 0 else None


def _stop_of(order: Optional[Mapping[str, Any]]) -> Optional[float]:
    if not order:
        return None
    intent = order.get("intent")
    if not isinstance(intent, Mapping):
        return None
    for key in ("stopLoss", "stop_loss", "stop", "sl"):
        value = _num(intent.get(key))
        if value is not None:
            return value
    return None


def outcomes_from_broker_fills(
    fills: Iterable[Mapping[str, Any]],
    orders: Iterable[Mapping[str, Any]] = (),
    *,
    automation_id: str = "",
    strategy_id: str = "",
    strategy_version: str = "",
    mode: str = "demo",
) -> list[TradeOutcome]:
    """Fold entry/exit deals into closed outcomes, newest data included.

    When `automation_id` is set, a position is only attributed when its entry
    order carries that id (the one order path already stamps it). A position
    without a matching order is skipped, never attributed by guesswork.
    """
    orders_by_ticket: dict[str, Mapping[str, Any]] = {}
    for order in orders:
        ticket = _text(order.get("ticket"))
        if ticket:
            orders_by_ticket[ticket] = order

    groups: dict[str, list[Mapping[str, Any]]] = {}
    for fill in fills:
        key = _text(
            fill.get("positionTicket")
            or fill.get("orderTicket")
            or fill.get("dealTicket")
        )
        if key:
            groups.setdefault(key, []).append(fill)

    outcomes: list[TradeOutcome] = []
    for position, rows in groups.items():
        entries = [row for row in rows if _text(row.get("entry")).lower() in _IN]
        exits = [row for row in rows if _text(row.get("entry")).lower() in _OUT]
        if not entries or not exits:
            continue
        order = orders_by_ticket.get(position)
        if automation_id and (
            order is None or _text(order.get("automationId")) != automation_id
        ):
            continue

        entry_price = _vwap(entries)
        exit_price = _vwap(exits)
        if entry_price is None or exit_price is None:
            continue

        side = _text(entries[0].get("side")).upper()
        symbol = _text(entries[0].get("symbol"))
        entry_at = min(int(row.get("dealtAt") or 0) for row in entries)
        exit_at = max(int(row.get("dealtAt") or 0) for row in exits)

        realized = 0.0
        fees = 0.0
        for row in rows:
            realized += (
                (_num(row.get("profit"), 0.0) or 0.0)
                + (_num(row.get("swap"), 0.0) or 0.0)
                - (_num(row.get("commission"), 0.0) or 0.0)
            )
            fees += _num(row.get("commission"), 0.0) or 0.0

        stop = _stop_of(order)
        r_multiple: Optional[float] = None
        if stop is not None and stop > 0:
            if side in ("LONG", "BUY"):
                risk = entry_price - stop
                if risk > 0:
                    r_multiple = (exit_price - entry_price) / risk
            elif side in ("SHORT", "SELL"):
                risk = stop - entry_price
                if risk > 0:
                    r_multiple = (entry_price - exit_price) / risk

        outcomes.append(TradeOutcome(
            trade_id=f"brk:{position}",
            bot_id=automation_id,
            strategy_id=strategy_id,
            strategy_version=strategy_version,
            symbol=symbol,
            side=side,
            entry_ts=_iso(entry_at),
            exit_ts=_iso(exit_at),
            realized_pnl=realized,
            r_multiple=r_multiple,
            fees=fees,
            slippage=None,
            regime=None,
            mode=mode,
            decision_id=_text(order.get("id")) if order else None,
        ))
    return outcomes


def broker_outcomes(
    brokers: Any,
    connection_id: str,
    *,
    automation_id: str = "",
    strategy_id: str = "",
    strategy_version: str = "",
    mode: str = "demo",
    fill_limit: int = 5000,
    order_limit: int = 200,
) -> list[TradeOutcome]:
    """Read the broker ledger and return attributed closed trades."""
    fills = brokers.list_fills(connection_id, limit=fill_limit)
    orders = brokers.ledger_orders(
        connection_id, limit=order_limit, automation_id=automation_id or None,
    )
    return outcomes_from_broker_fills(
        fills, orders,
        automation_id=automation_id,
        strategy_id=strategy_id,
        strategy_version=strategy_version,
        mode=mode,
    )


__all__ = ["broker_outcomes", "outcomes_from_broker_fills"]
