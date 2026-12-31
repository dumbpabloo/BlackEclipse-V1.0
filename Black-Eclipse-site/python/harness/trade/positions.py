"""Position lifecycle: close (full or partial) and modify brackets.

These are the risk-reducing verbs. They live in their own module because the
broker service is near its size ceiling and because the rule is simple enough to
state in one place:

  * the connection and the account behind it must agree (demo/demo, live/real),
    or the call is refused — a live position is never closed through a demo path;
  * no mandate, no approval and no arm — an exit must always be possible, even
    after a live arm has expired;
  * the broker's own position is read before and after the send, so the returned
    `verified` flag is evidence, not optimism.

`close_positions` is the "step out" path and reports a per-ticket result instead
of pretending a partial failure succeeded.
"""

from __future__ import annotations

import math
from typing import Any, Optional

from .adapter import AdapterUnavailable
from .authorizer import consume_stop_modify_approval
from .model import TradeRefused, ticket_ref


def _execution_adapter(service: Any, connection_id: str, action: str) -> tuple[Any, Any]:
    """The connection and an OPEN adapter, with matching demo/live modes.

    Closing or moving a bracket reduces exposure, so it deliberately does NOT
    require a live arm: an expired arm must never trap an operator in a live
    position. The mode check is still absolute — a live connection can only act
    on a real account, and a demo connection only on a demo account.
    """
    connection = service._connection(connection_id)
    expected = "real" if connection.mode.value == "live" else "demo"
    adapter = service._trading_adapter(connection)
    try:
        account_mode = str(adapter.account().get("mode") or "unknown")
    except AdapterUnavailable as exc:
        _close(adapter)
        raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
    except Exception as exc:  # noqa: BLE001
        _close(adapter)
        raise TradeRefused(
            "ADAPTER_ERROR", f"the broker could not be read: {exc}", status_code=503
        ) from exc
    if account_mode != expected:
        _close(adapter)
        raise TradeRefused(
            "LIVE_ACCOUNT_REQUIRED" if expected == "real" else "DEMO_ACCOUNT_REQUIRED",
            f"the connected account is {account_mode}; a {connection.mode.value} "
            f"connection can only {action} a {expected} position",
            status_code=403,
        )
    return connection, adapter


def _close(adapter: Any) -> None:
    try:
        adapter.close()
    except Exception:  # noqa: BLE001
        pass


def close_position(
    service: Any, connection_id: str, ticket: Any, *,
    deviation: int = 20, volume: Optional[float] = None,
) -> dict[str, Any]:
    """Close all or part of ONE position. No approval, no mandate."""
    connection, adapter = _execution_adapter(service, connection_id, "closing")
    try:
        try:
            result = adapter.close_position(
                ticket_ref(ticket), deviation=int(deviation or 0), volume=volume,
            )
        except AdapterUnavailable as exc:
            raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
    finally:
        _close(adapter)
    service.connections.record_event(
        connection.id,
        "close",
        "ok" if result.get("ok") else "rejected",
        {"ticket": ticket_ref(ticket), "retcode": result.get("retcode"),
         "deal": result.get("deal"), "partial": result.get("partial"),
         "verified": result.get("verified")},
    )
    return {
        "available": True,
        "closed": bool(result.get("ok")),
        "connectionId": connection.id,
        "result": result,
    }


def close_positions(
    service: Any, connection_id: str, *, tickets: Optional[list[Any]] = None,
    deviation: int = 20,
) -> dict[str, Any]:
    """Close every open position, or only the named tickets."""
    connection, adapter = _execution_adapter(service, connection_id, "closing")
    try:
        try:
            rows = adapter.positions()
        except AdapterUnavailable as exc:
            raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
    finally:
        _close(adapter)
    wanted = {ticket_ref(ticket) for ticket in (tickets or [])}
    if connection.mode.value == "live" and not wanted:
        # A live "close all" means every position ECLIPSE owns, not every manual
        # position on the account. The magic is the ownership boundary the kill
        # switch already uses; without it, refuse rather than guess.
        magic = service._magic(connection)
        if magic <= 0:
            raise TradeRefused(
                "MAGIC_REQUIRED",
                "set a non-zero magic before closing all live positions; it scopes "
                "the action to Eclipse's own orders",
                status_code=400,
            )
        targets = [
            ticket_ref(row.get("ticket") or 0)
            for row in rows
            if int(row.get("magic") or 0) == magic
        ]
    else:
        targets = [
            ticket_ref(row.get("ticket") or 0)
            for row in rows
            if not wanted or ticket_ref(row.get("ticket") or 0) in wanted
        ]
    results: list[dict[str, Any]] = []
    for ticket in targets:
        try:
            outcome = close_position(service, connection_id, ticket, deviation=deviation)
            results.append(outcome.get("result") or {})
        except TradeRefused as exc:
            results.append({
                "ok": False, "ticket": ticket,
                "retcodeName": exc.code, "reasons": [exc.message],
            })
    if wanted:
        found = set(targets)
        for ticket in sorted(wanted - found, key=str):
            results.append({
                "ok": False, "ticket": ticket,
                "retcodeName": "POSITION_NOT_FOUND",
                "reasons": [f"no open position with ticket {ticket}"],
            })
    closed = sum(1 for result in results if result.get("ok"))
    return {
        "available": True,
        "connectionId": connection.id,
        "closed": closed,
        "failed": len(results) - closed,
        "requested": len(wanted) if wanted else len(targets) if connection.mode.value == "live" else len(rows),
        "results": results,
    }


def _finite_stop(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def classify_stop_change(
    side: Any,
    current_stop: Any,
    new_stop: Optional[float],
) -> dict[str, Any]:
    """Classify a stop-loss edit as risk-reducing/neutral or risk-increasing.

    Tightening a stop or adding a stop to an unprotected position reduces risk
    and stays approval-free. Widening an existing stop or removing it (<= 0)
    increases risk and requires explicit operator approval.
    """
    if new_stop is None:
        return {
            "classification": "unchanged",
            "riskIncreasing": False,
            "code": "",
            "reason": "",
            "currentStop": _finite_stop(current_stop),
            "requestedStop": None,
        }
    requested = _finite_stop(new_stop)
    if requested is None:
        raise TradeRefused("INVALID_STOPS", "stopLoss must be a finite number", status_code=400)
    raw_current = _finite_stop(current_stop)
    current = raw_current if (raw_current is not None and raw_current > 0) else None
    if current is None:
        kind = "added" if requested > 0 else "unchanged"
        return {
            "classification": kind,
            "riskIncreasing": False,
            "code": "",
            "reason": "",
            "currentStop": None,
            "requestedStop": requested,
        }
    if requested <= 0:
        return {
            "classification": "removed",
            "riskIncreasing": True,
            "code": "STOP_REMOVAL_REQUIRES_APPROVAL",
            "reason": (
                f"removing the existing stop loss ({current:g} -> {requested:g}) "
                "increases risk and requires operator approval"
            ),
            "currentStop": current,
            "requestedStop": requested,
        }
    if math.isclose(requested, current, rel_tol=1e-12, abs_tol=1e-12):
        return {
            "classification": "unchanged",
            "riskIncreasing": False,
            "code": "",
            "reason": "",
            "currentStop": current,
            "requestedStop": requested,
        }
    norm_side = str(side or "").strip().lower()
    if norm_side in ("buy", "long"):
        if requested > current:
            return {
                "classification": "tightened",
                "riskIncreasing": False,
                "code": "",
                "reason": "",
                "currentStop": current,
                "requestedStop": requested,
            }
        return {
            "classification": "widened",
            "riskIncreasing": True,
            "code": "STOP_WIDEN_REQUIRES_APPROVAL",
            "reason": (
                f"widening the LONG stop loss ({current:g} -> {requested:g}) "
                "increases risk and requires operator approval"
            ),
            "currentStop": current,
            "requestedStop": requested,
        }
    if norm_side in ("sell", "short"):
        if requested < current:
            return {
                "classification": "tightened",
                "riskIncreasing": False,
                "code": "",
                "reason": "",
                "currentStop": current,
                "requestedStop": requested,
            }
        return {
            "classification": "widened",
            "riskIncreasing": True,
            "code": "STOP_WIDEN_REQUIRES_APPROVAL",
            "reason": (
                f"widening the SHORT stop loss ({current:g} -> {requested:g}) "
                "increases risk and requires operator approval"
            ),
            "currentStop": current,
            "requestedStop": requested,
        }
    return {
        "classification": "unknown_side",
        "riskIncreasing": True,
        "code": "STOP_GUARD_UNVERIFIED",
        "reason": (
            f"cannot verify stop-loss direction for unknown position side {side!r}; "
            "refusing without operator approval"
        ),
        "currentStop": current,
        "requestedStop": requested,
    }


def _find_ticket_row(rows: Any, ticket: Any) -> Optional[dict[str, Any]]:
    wanted = ticket_ref(ticket)
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        raw_ticket = row.get("ticket")
        if raw_ticket in (None, ""):
            continue
        try:
            if ticket_ref(raw_ticket) == wanted:
                return row
        except TradeRefused:
            continue
    return None


def modify_position(
    service: Any, connection_id: str, ticket: Any, *,
    stop_loss: Optional[float] = None, take_profit: Optional[float] = None,
    allow_risk_increase: bool = False,
    approval_id: Optional[str] = None,
) -> dict[str, Any]:
    """Move a position's stop and/or target.

    Tightening a stop, adding a stop to an unprotected position, or changing
    only take profit is risk-reducing and needs no approval or mandate.
    Widening an existing stop or removing it (<= 0) is refused unless a
    single-use `position_stop_widen` approval is consumed or `allow_risk_increase`
    is explicitly set by an operator-confirmed route.
    """
    if stop_loss is None and take_profit is None:
        raise TradeRefused(
            "INVALID_STOPS", "pass stopLoss and/or takeProfit", status_code=400
        )
    if stop_loss is not None and _finite_stop(stop_loss) is None:
        raise TradeRefused("INVALID_STOPS", "stopLoss must be a finite number", status_code=400)
    ref = ticket_ref(ticket)
    connection, adapter = _execution_adapter(service, connection_id, "modifying")
    try:
        if stop_loss is not None:
            try:
                rows = adapter.positions()
            except AdapterUnavailable as exc:
                raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
            position = _find_ticket_row(rows, ref)
            if position is None:
                if not allow_risk_increase:
                    service.connections.record_event(
                        connection.id, "modify_refused", "rejected",
                        {"ticket": ref, "code": "POSITION_NOT_FOUND", "requestedStopLoss": stop_loss},
                    )
                    raise TradeRefused(
                        "POSITION_NOT_FOUND",
                        f"no open position with ticket {ref}; cannot verify stop-loss direction",
                        status_code=404,
                        detail={"ticket": ref, "requestedStopLoss": stop_loss},
                    )
            else:
                check = classify_stop_change(
                    position.get("side"), position.get("stopLoss"), stop_loss,
                )
                if check["riskIncreasing"]:
                    if approval_id:
                        consume_stop_modify_approval(
                            getattr(service, "approvals", None),
                            approval_id,
                            connection.id,
                            ref,
                            current_stop_loss=check["currentStop"],
                            stop_loss=stop_loss,
                            take_profit=take_profit,
                        )
                    elif not allow_risk_increase:
                        detail = {
                            "ticket": ref,
                            "connectionId": connection.id,
                            "symbol": str(position.get("symbol") or ""),
                            "side": str(position.get("side") or ""),
                            "classification": check["classification"],
                            "currentStopLoss": check["currentStop"],
                            "requestedStopLoss": stop_loss,
                            "takeProfit": take_profit,
                        }
                        service.connections.record_event(
                            connection.id, "modify_refused", "rejected",
                            {"code": check["code"], **detail},
                        )
                        raise TradeRefused(
                            check["code"], check["reason"],
                            status_code=403, detail=detail,
                        )
        try:
            result = adapter.modify_position(
                ref, stop_loss=stop_loss, take_profit=take_profit,
            )
        except AdapterUnavailable as exc:
            raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
    finally:
        _close(adapter)
    service.connections.record_event(
        connection.id,
        "modify",
        "ok" if result.get("ok") else "rejected",
        {"ticket": ref, "retcode": result.get("retcode"),
         "stopLoss": result.get("stopLoss"),
         "takeProfit": result.get("takeProfit"),
         "verified": result.get("verified")},
    )
    return {
        "available": True,
        "modified": bool(result.get("ok")),
        "connectionId": connection.id,
        "result": result,
    }


def modify_order(
    service: Any, connection_id: str, ticket: Any, *,
    price: Optional[float] = None,
    stop_loss: Optional[float] = None,
    take_profit: Optional[float] = None,
    allow_risk_increase: bool = False,
) -> dict[str, Any]:
    """Change a WORKING order's price/bracket. Tighten-only stop guard applies.

    Re-pricing or tightening a pending order's stop needs no mandate, approval
    or live arm — an expired arm must never leave a stale order unpriced.
    Widening or removing an existing stop on a working order is refused unless
    `allow_risk_increase` is explicitly set.
    """
    if price is None and stop_loss is None and take_profit is None:
        raise TradeRefused(
            "INVALID_REQUEST", "pass price, stopLoss and/or takeProfit", status_code=400
        )
    ref = ticket_ref(ticket)
    connection, adapter = _execution_adapter(service, connection_id, "modifying")
    try:
        if stop_loss is not None and not allow_risk_increase:
            try:
                orders = adapter.orders()
            except AdapterUnavailable as exc:
                raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
            order = _find_ticket_row(orders, ref)
            if order is not None:
                check = classify_stop_change(
                    order.get("side"), order.get("stopLoss"), stop_loss,
                )
                if check["riskIncreasing"]:
                    detail = {
                        "ticket": ref,
                        "connectionId": connection.id,
                        "symbol": str(order.get("symbol") or ""),
                        "side": str(order.get("side") or ""),
                        "classification": check["classification"],
                        "currentStopLoss": check["currentStop"],
                        "requestedStopLoss": stop_loss,
                    }
                    service.connections.record_event(
                        connection.id, "modify_order_refused", "rejected",
                        {"code": check["code"], **detail},
                    )
                    raise TradeRefused(
                        check["code"], check["reason"],
                        status_code=403, detail=detail,
                    )
        try:
            result = adapter.modify_order(
                ref, price=price,
                stop_loss=stop_loss, take_profit=take_profit,
            )
        except AdapterUnavailable as exc:
            raise TradeRefused(exc.code, exc.reason, status_code=503) from exc
    finally:
        _close(adapter)
    service.connections.record_event(
        connection.id,
        "modify-order",
        "ok" if result.get("ok") else "rejected",
        {"ticket": ref, "retcode": result.get("retcode"),
         "price": result.get("price"), "verified": result.get("verified")},
    )
    return {
        "available": True,
        "modified": bool(result.get("ok")),
        "connectionId": connection.id,
        "result": result,
    }


__all__ = [
    "classify_stop_change",
    "close_position",
    "close_positions",
    "modify_position",
    "modify_order",
]
