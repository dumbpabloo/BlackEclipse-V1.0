"""Deterministic runtime findings attached to every bot run.

A bot's model output is free text; it can under-report why nothing traded.
This module inspects the REAL runtime state (broker connection status, active
mandates, execution authority, action type) and returns explicit blockers that
the dispatcher adds to the prompt AND to the stored run output. It never grants
authority and never invents success: a missing mandate, an L0 tier or a closed
terminal is reported as a blocker in the run itself.
"""

from __future__ import annotations

from typing import Any, Optional


def _is_bot(definition: Any) -> bool:
    tags = list(getattr(definition, "tags", None) or [])
    action = getattr(definition, "action", None)
    config = getattr(action, "config", None)
    if str(getattr(action, "type", "") or "") == "run_strategy":
        return True
    # Non-trading bots (research, schedulers, monitors) must not be told they are
    # a signal-only trading agent: injecting trading blockers into their prompt
    # caused the model to ignore its actual objective and inspect strategies.
    if "trading" in tags or "agent-trading" in tags:
        return True
    action_type = str(getattr(action, "type", "") or "")
    mode = str((config or {}).get("mode") or "").strip().lower() if isinstance(config, dict) else ""
    if action_type == "run_agent" and (
        isinstance(config, dict) and (config.get("trialId") or config.get("consent") or mode in ("shadow", "demo", "live"))
    ):
        return True
    return False


def _finding(code: str, message: str) -> dict[str, Any]:
    return {"code": code, "severity": "blocker", "message": message}


def collect_bot_findings(service: Any, definition: Any) -> list[dict[str, Any]]:
    """Return the explicit blockers for this bot run, from live runtime state."""
    if not _is_bot(definition):
        return []
    brokers = getattr(service, "brokers", None)
    if brokers is None:
        # A runtime with no broker layer cannot tell us about broker blockers;
        # do not invent them for test doubles or offline-only deployments.
        return []

    action = definition.action
    action_type = str(getattr(action, "type", "") or "")
    config = action.config if isinstance(getattr(action, "config", None), dict) else {}
    authority = getattr(definition, "execution_authority", None)
    tier = str(getattr(authority, "tier", "l0") or "l0").lower()
    margin = float(getattr(authority, "max_margin_per_order", 0) or 0)
    auto_mode = bool(getattr(authority, "auto_mode", False))
    findings: list[dict[str, Any]] = []

    if action_type != "run_strategy":
        findings.append(_finding(
            "SIGNAL_ONLY_AGENT",
            f"Action is {action_type or 'unknown'}, not run_strategy: this bot is a "
            "signal/audit agent with no order-submission path and is not expected to "
            "produce fills.",
        ))
    if tier == "l0":
        findings.append(_finding(
            "EXECUTION_TIER_L0",
            f"Execution authority is tier L0 (maxMarginPerOrder={margin:g}, "
            f"autoMode={str(auto_mode).lower()}): this bot can only propose/report and "
            "cannot place an order. An operator must raise the tier and set a positive "
            "maxMarginPerOrder (with autoMode/consent per policy) before it can trade.",
        ))

    try:
        connections = brokers.list_connections()
    except Exception:  # noqa: BLE001 - an unreadable connection list is reported below
        connections = []
    try:
        active_mandates = brokers.list_mandates(active_only=True)
    except Exception:  # noqa: BLE001 - an unreadable mandate list must not hide the blocker
        active_mandates = []

    wanted_connection = str(config.get("connectionId") or "").strip()
    relevant = [
        c for c in connections
        if not wanted_connection or str(c.get("id") or "") == wanted_connection
    ] or connections

    if not connections:
        findings.append(_finding(
            "NO_BROKER_CONNECTION",
            "No broker connection is configured; broker reads and writes cannot run.",
        ))
    for connection in relevant:
        status = str(connection.get("status") or "unknown")
        reason = str(connection.get("statusReason") or "").strip()
        if status != "connected":
            code = "TERMINAL_NOT_RUNNING" if "terminal is not running" in reason.lower() else "BROKER_UNAVAILABLE"
            findings.append(_finding(
                code,
                f"Broker connection {connection.get('label') or connection.get('id')} "
                f"[{connection.get('id')}] is {status}"
                + (f": {reason}" if reason else "")
                + ". Broker reads/writes fail; open exposure is unknown.",
            ))
    if connections and not active_mandates:
        ids = ", ".join(str(c.get("id")) for c in connections)
        findings.append(_finding(
            "NO_ACTIVE_MANDATE",
            f"No active demo mandate exists for connection(s) {ids}: broker_mandates is "
            "empty. order_submit refuses with MANDATE_REQUIRED until an operator creates "
            "one in Settings \u2192 Broker connection.",
        ))
    return findings


def format_findings(findings: list[dict[str, Any]]) -> str:
    if not findings:
        return ""
    lines = [
        "Runtime preflight findings (verified by Eclipse from live runtime state; "
        "not optional for the model):",
    ]
    for item in findings:
        lines.append(
            f"- [{str(item.get('severity') or 'blocker').upper()}] "
            f"{item.get('code')}: {item.get('message')}"
        )
    lines.append(
        "Report these blockers explicitly in your answer. Do not imply an order was placed."
    )
    return "\n".join(lines)


def has_blocker(findings: Optional[list[dict[str, Any]]]) -> bool:
    return any(str(item.get("severity") or "blocker") == "blocker" for item in (findings or []))


__all__ = ["collect_bot_findings", "format_findings", "has_blocker"]
