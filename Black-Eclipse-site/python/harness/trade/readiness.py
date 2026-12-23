"""Ordered, plain-language readiness checks for the demo trading flow.

This is a READ-ONLY report over the existing broker service: it never opens,
modifies or closes anything and never invents a healthy state. It answers the
four prerequisites in the order an operator encounters them:

  1. terminal_running  - MetaTrader (or the venue's terminal) is running and
                         logged in (from the connection's last status/reason,
                         or a fresh probe when `probe=True`).
  2. connection_reachable - the broker connection answered and returned an
                         account snapshot.
  3. execution_scope   - the chat/agent execution scope allows `order_preview`
                         (an approval card can be raised). A close-only scope
                         is named as a scope gate, not a broker failure.
  4. demo_mandate      - an active demo mandate covers the symbol (needed only
                         for unattended `order_submit`; manual trades use the
                         `order_preview` approval card and need no mandate).

The terminal-not-running state is the state most likely to be stale: the
connection row is only updated on a probe/read. Passing `probe=True` refreshes
it through the existing `BrokerService.test_connection` (the adapter and broker
layer are unchanged), and the UI can poll this report to surface the state
proactively.
"""

from __future__ import annotations

from typing import Any, Optional

from ..persistence import now_iso
from ..trading_intent import (
    SCOPE_CLOSE_ONLY,
    SCOPE_ORDER_CAPABLE,
    trading_execution_scope,
)


def _check(check_id: str, label: str, ok: bool, plain: str, fix: str = "") -> dict[str, Any]:
    return {
        "id": check_id,
        "label": label,
        "ok": bool(ok),
        "status": "ok" if ok else "action_needed",
        "plain": plain,
        "fix": fix,
    }


def _pick_connection(
    connections: list[dict[str, Any]], connection_id: str,
) -> Optional[dict[str, Any]]:
    if connection_id:
        for item in connections:
            if str(item.get("id") or "") == connection_id:
                return item
        return None
    if not connections:
        return None
    # Prefer an MT5 demo connection when no id was supplied, else the first.
    for item in connections:
        if str(item.get("kind") or "") == "mt5" and str(item.get("mode") or "") == "demo":
            return item
    return connections[0]


def _symbol_covered(mandate: dict[str, Any], symbol: str) -> bool:
    wanted = str(symbol or "").strip().upper()
    if not wanted:
        return True
    symbols = {str(item).strip().upper() for item in (mandate.get("symbols") or [])}
    return "*" in symbols or wanted in symbols


def demo_trade_readiness(
    service: Any,
    *,
    connection_id: str = "",
    symbol: str = "",
    allowed: Optional[Any] = None,
    probe: bool = False,
) -> dict[str, Any]:
    """Return the ordered demo-trading prerequisite checks plus a verdict."""
    checks: list[dict[str, Any]] = []
    connection: Optional[dict[str, Any]] = None
    probe_payload: Optional[dict[str, Any]] = None
    try:
        connections = list(service.list_connections() or [])
    except Exception as exc:  # noqa: BLE001 - an unreadable list is a failed check
        connections = []
        list_error = str(exc)
    else:
        list_error = ""
    connection = _pick_connection(connections, connection_id)

    if probe and connection is not None:
        try:
            probe_payload = service.test_connection(str(connection.get("id") or ""))
            refreshed = service.get_connection(str(connection.get("id") or ""))
            if isinstance(refreshed, dict):
                connection = refreshed
        except Exception:  # noqa: BLE001 - probe failure is reported by the checks
            probe_payload = None

    conn_id = str(connection.get("id") or "") if connection else ""
    kind = str(connection.get("kind") or "") if connection else ""
    status = str(connection.get("status") or "") if connection else ""
    reason = str(connection.get("statusReason") or "").strip() if connection else ""
    account = connection.get("account") if connection else None
    lowered = reason.lower()

    # (a) Terminal running and logged in
    if connection is None:
        checks.append(_check(
            "terminal_running", "Terminal running and logged in", False,
            "No broker connection is saved yet, so there is no terminal to check.",
            "Open Settings → Broker connection and add a demo connection (pick MT5 for MetaTrader 5).",
        ))
    elif kind == "mt5":
        terminal_down = "terminal is not running" in lowered or "terminal" in lowered and "running" in lowered
        login_missing = any(word in lowered for word in ("not logged in", "login", "log in"))
        if terminal_down:
            checks.append(_check(
                "terminal_running", "Terminal running and logged in", False,
                "MetaTrader 5 is not running (terminal64.exe is closed). Broker reads cannot answer while it is closed.",
                "Open MetaTrader 5, log into the demo account, keep terminal64.exe running, then test the connection.",
            ))
        elif login_missing:
            checks.append(_check(
                "terminal_running", "Terminal running and logged in", False,
                f"MetaTrader 5 reports it is not logged in ({reason or 'login required'}).",
                "Log into the demo account inside MetaTrader 5 (or save the login/server in the connection form), then test again.",
            ))
        elif status in ("connected", "unavailable") and (account or status == "connected"):
            checks.append(_check(
                "terminal_running", "Terminal running and logged in", True,
                "MetaTrader 5 has answered with an account snapshot; the terminal is running and logged in.",
            ))
        else:
            checks.append(_check(
                "terminal_running", "Terminal running and logged in", False,
                f"MetaTrader 5 has not been verified yet (connection status: {status or 'unknown'}"
                + (f" — {reason}" if reason else "") + ").",
                "Open MetaTrader 5, log into the demo account, then click Test in Settings → Broker connection.",
            ))
    else:
        checks.append(_check(
            "terminal_running", "Terminal running and logged in", status == "connected",
            f"{kind or 'This broker'} connects over its API; a local terminal is not required."
            if status == "connected" else
            f"{kind or 'This broker'} has not answered yet (status: {status or 'unknown'}).",
            "" if status == "connected" else "Use Test in Settings → Broker connection to probe it.",
        ))

    # (b) Connection reachable / account readable
    if connection is None:
        checks.append(_check(
            "connection_reachable", "Connection reachable", False,
            list_error or "No saved broker connection exists.",
            "Add and test a demo broker connection in Settings → Broker connection.",
        ))
    elif status == "connected" and isinstance(account, dict) and account:
        checks.append(_check(
            "connection_reachable", "Connection reachable", True,
            f"Connected to {account.get('company') or kind} account "
            f"{account.get('login') or '?'} ({str(account.get('mode') or connection.get('mode') or 'demo').upper()}).",
        ))
    elif status == "connected":
        checks.append(_check(
            "connection_reachable", "Connection reachable", False,
            "The broker answered the probe but no account snapshot was read.",
            "Click Test in Settings → Broker connection to read the account.",
        ))
    else:
        checks.append(_check(
            "connection_reachable", "Connection reachable", False,
            f"Broker connection {connection.get('label') or conn_id} is {status or 'not connected'}"
            + (f": {reason}" if reason else "") + ".",
            "Fix the terminal/login above, then Test the connection in Settings → Broker connection.",
        ))

    # (c) Execution scope allows order preview
    scope = trading_execution_scope(allowed)
    if scope == SCOPE_ORDER_CAPABLE:
        checks.append(_check(
            "execution_scope", "Execution scope allows order preview", True,
            "This run's execution scope is order-capable: `order_preview` can raise the operator approval card.",
        ))
    elif scope == SCOPE_CLOSE_ONLY:
        checks.append(_check(
            "execution_scope", "Execution scope allows order preview", False,
            "This run is scoped close-only: it can close/modify positions but `order_preview` is not bound (the scope gate, not the broker or mandate).",
            "Add `order_preview` to the agent preset tools in Settings → Agents (or the run's allowedTools), or start a chat with the default Eclipse Agent, then retry.",
        ))
    else:
        checks.append(_check(
            "execution_scope", "Execution scope allows order preview", False,
            f"This run's execution scope is {scope}: order-opening tools are not bound.",
            "Add `order_preview` to the agent preset tools in Settings → Agents (or the run's allowedTools), then retry.",
        ))

    # (d) Active demo mandate covers the symbol
    mandates: list[dict[str, Any]] = []
    mandate_error = ""
    if connection is not None:
        try:
            mandates = [
                item for item in (service.list_mandates(conn_id, active_only=True) or [])
                if str(item.get("mode") or "demo").lower() == "demo"
            ]
        except Exception as exc:  # noqa: BLE001 - unreadable mandates are a failed check
            mandate_error = str(exc)
    wanted = str(symbol or "").strip().upper()
    covering = [item for item in mandates if _symbol_covered(item, wanted)]
    if connection is None:
        checks.append(_check(
            "demo_mandate", "Demo mandate covers the symbol", False,
            "A mandate belongs to a saved connection; there is no connection yet.",
            "Finish steps 1–2, then create a demo mandate in Settings → Broker connection → Autopilot mandates.",
        ))
    elif mandate_error:
        checks.append(_check(
            "demo_mandate", "Demo mandate covers the symbol", False,
            f"Could not read demo mandates: {mandate_error}",
            "Retry after the runtime is healthy; an unreadable mandate store never counts as coverage.",
        ))
    elif not mandates:
        checks.append(_check(
            "demo_mandate", "Demo mandate covers the symbol", False,
            "No active demo mandate exists. Manual trades use the `order_preview` approval card and need no mandate; unattended `order_submit` needs one.",
            "Create a demo mandate in Settings → Broker connection → Autopilot mandates (cover the symbol, e.g. XAUUSD).",
        ))
    elif not covering:
        covered = ", ".join(sorted({
            sym for item in mandates for sym in (item.get("symbols") or []) if str(sym).strip()
        })) or "none"
        checks.append(_check(
            "demo_mandate", "Demo mandate covers the symbol", False,
            f"Active demo mandate(s) exist but none covers {wanted or 'the symbol'} (covered: {covered}).",
            f"Create or replace a demo mandate whose symbols include {wanted or 'the symbol'} in Settings → Broker connection → Autopilot mandates.",
        ))
    else:
        first = covering[0]
        checks.append(_check(
            "demo_mandate", "Demo mandate covers the symbol", True,
            f"Active demo mandate {first.get('id')} covers {wanted or 'the account'} "
            f"({first.get('remainingOrders')}/{first.get('maxOrders')} orders left).",
        ))

    ready = all(item["ok"] for item in checks)
    return {
        "available": True,
        "ready": ready,
        "connectionId": conn_id or None,
        "symbol": wanted or None,
        "scope": scope,
        "checkedAt": now_iso(),
        "probed": bool(probe_payload is not None),
        "checks": checks,
        "summary": (
            "Demo trading is ready." if ready else
            "Demo trading is not ready yet: "
            + "; ".join(item["label"] for item in checks if not item["ok"]) + "."
        ),
    }


async def broker_readiness(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    """Ordered, plain-language demo-trading prerequisites (read-only)."""
    service = getattr(ctx, "brokers", None)
    if service is None:
        from .bootstrap import get_service  # noqa: PLC0415

        service = get_service()
    if service is None:
        raise RuntimeError("broker connectivity is not available in this run")
    report = demo_trade_readiness(
        service,
        connection_id=str(args.get("connectionId") or "").strip(),
        symbol=str(args.get("symbol") or "").strip(),
        allowed=getattr(ctx, "allowed", None),
        probe=bool(args.get("probe")),
    )
    lines = [
        "Demo trading readiness: " + ("READY" if report["ready"] else "NOT READY"),
        f"Execution scope: {report['scope']}",
    ]
    for index, item in enumerate(report["checks"], start=1):
        mark = "OK" if item["ok"] else "ACTION NEEDED"
        lines.append(f"{index}. [{mark}] {item['label']}: {item['plain']}")
        if item.get("fix"):
            lines.append(f"   Fix: {item['fix']}")
    return "\n".join(lines), report


__all__ = ["broker_readiness", "demo_trade_readiness"]
