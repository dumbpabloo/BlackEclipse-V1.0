"""Bot execution authority (P5) — the leash, checked before a live order.

A bot's tier lives on its definition (`execution_authority`), versioned with the
objective. This module is the ONE place that answers "may THIS bot place a LIVE
order right now?", so the answer cannot drift between the tool, the authorizer and
the mandate store:

  * `l0` proposes (`order_preview`) and nothing more;
  * `l1` may fill a DEMO account unattended;
  * `l2` may fill a LIVE account, but only with a mandate pinned to this bot AND
    the objective version the operator approved.

Everything here reads; the actual submit still re-checks arm, policy, guardrails,
daily-loss brake and the mandate's own caps in `trade/service.py`.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Optional

#: Default risk appetite bands. A bot may choose INSIDE its band, never outside.
APPETITE_BANDS: dict[str, dict[str, float]] = {
    "conservative": {"riskPerTradePct": 0.25, "maxPositions": 1, "maxOrdersPerDay": 2},
    "normal": {"riskPerTradePct": 0.50, "maxPositions": 2, "maxOrdersPerDay": 4},
    "aggressive": {"riskPerTradePct": 1.00, "maxPositions": 3, "maxOrdersPerDay": 8},
}


def bot_definition(automation_id: str) -> Any:
    """The bot's definition, or None. Lazy import to avoid a module cycle."""
    if not automation_id:
        return None
    try:
        from ..automation.tools import get_automation_service  # noqa: PLC0415

        service = get_automation_service()
        return service.get(automation_id) if service is not None else None
    except Exception:  # noqa: BLE001 - an unreadable definition is a refusal, not a crash
        return None


def bot_version(automation_id: str) -> Optional[int]:
    definition = bot_definition(automation_id)
    try:
        return int(definition.version) if definition is not None else None
    except (TypeError, ValueError):
        return None


def authority_of(automation_id: str) -> Any:
    definition = bot_definition(automation_id)
    return getattr(definition, "execution_authority", None) if definition else None


def _refusal(message: str, **detail: Any) -> tuple[str, dict[str, Any]]:
    return message, {"status": "REFUSED", **detail}


def _age_seconds(raw: Any) -> Optional[float]:
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (datetime.now(timezone.utc) - moment).total_seconds()


def _eclipse_open_positions(service: Any, connection_id: str) -> Optional[int]:
    """How many open positions Eclipse itself owns on this connection.

    Positions carry the connection's `magic`; counting only those keeps the cap
    from being consumed by the operator's manual trades. None when the broker read
    is unavailable.
    """
    try:
        connection = service._connection(connection_id)
        magic = int(service._magic(connection))
        payload = service.positions(connection_id)
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(payload, dict) or not payload.get("available", True):
        return None
    data = payload.get("data")
    if isinstance(data, dict):
        positions = data.get("positions")
    elif isinstance(data, list):
        # `BrokerService.positions` returns the adapter's list under `data`
        # (`{"available": true, "data": [...]}`), not a nested object. An EMPTY
        # list must count as "zero positions", not "unreadable".
        positions = data
    else:
        positions = payload.get("positions")
    if not isinstance(positions, list):
        return None
    if magic <= 0:
        return len(positions)
    return len([p for p in positions if int(p.get("magic") or 0) == magic])


def _daily_order_cap(definition: Any) -> int:
    """The bot's orders/day ceiling from config or its standing consent."""
    config = getattr(getattr(definition, "action", None), "config", None) or {}
    candidates = [config.get("maxOrdersPerDay")]
    consent = config.get("consent")
    if isinstance(consent, dict):
        limits = consent.get("limits")
        if isinstance(limits, dict):
            candidates.append(limits.get("maxOrdersPerDay"))
    for candidate in candidates:
        try:
            value = int(candidate or 0)
        except (TypeError, ValueError):
            continue
        if value > 0:
            return value
    return 0


def check_bot_order(
    service: Any,
    *,
    automation_id: str,
    connection_id: str,
    mode: str,
    intent: dict[str, Any],
) -> Optional[tuple[str, dict[str, Any]]]:
    """The shared bot leash for both DEMO and LIVE agent/strategy orders.

    L0 proposes only, L1 fills demo, L2 fills live. Applies the stop,
    account-wide position cap, cooldown and orders/day cap for the bot. The
    broker layer still enforces the mandate, arm, preview and guardrails.
    """
    if mode not in ("demo", "live"):
        return _refusal(
            "This connection has no execution mode; set it to demo or live.",
            reason="EXECUTION_DISABLED",
        )
    if not automation_id:
        if mode == "live":
            return _refusal(
                "Live orders are not available from this conversation. Use "
                "`order_preview` and approve the card — that is the one manual live "
                "path.",
                reason="LIVE_REQUIRES_BOT",
            )
        return None
    definition = bot_definition(automation_id)
    if definition is None:
        return _refusal(
            "This bot's definition could not be read, so its authority cannot be "
            "verified. No order was sent.",
            reason="BOT_UNAVAILABLE", botId=automation_id,
        )
    action = getattr(definition, "action", None)
    config = getattr(action, "config", None) if action is not None else None
    if isinstance(config, dict) and str(getattr(action, "type", "") or "") in (
        "run_agent", "run_strategy",
    ):
        session = config.get("session")
        if isinstance(session, dict) and session:
            from ..automation import trading_policy as policy  # noqa: PLC0415

            state = policy.session_state(datetime.now(timezone.utc), session)
            if not state.get("open"):
                return _refusal(
                    "Outside this bot's configured trading session. "
                    + str(state.get("reason") or "session closed")
                    + ". No order was sent.",
                    reason="SESSION_CLOSED",
                )
        consent = config.get("consent")
        prepared = (
            bool(config.get("trialId"))
            or str(config.get("mode") or "").strip().lower() in ("demo", "live")
            or consent is not None
        )
        if prepared:
            from ..automation import trading_policy as policy  # noqa: PLC0415

            status = policy.consent_status(consent)
            if status != "active":
                code = {
                    "revoked": "CONSENT_REVOKED",
                    "expired": "CONSENT_EXPIRED",
                    "missing": "CONSENT_REQUIRED",
                }.get(status, "CONSENT_REQUIRED")
                return _refusal(
                    f"this bot's standing trading consent is {status}; no order "
                    "was sent. Re-prepare or grant consent again.",
                    reason=code,
                )
            modes = [
                str(item).lower()
                for item in (consent.get("modes") or [])
                if str(item).strip()
            ]
            if mode not in modes:
                return _refusal(
                    f"the standing consent does not cover {mode} execution. No "
                    "order was sent.",
                    reason="CONSENT_REQUIRED",
                )
    authority = getattr(definition, "execution_authority", None)
    tier = str(getattr(authority, "tier", "l0") or "l0").lower()
    order = {"l0": 0, "l1": 1, "l2": 2}
    required = "l2" if mode == "live" else "l1"
    if order.get(tier, 0) < order[required]:
        return _refusal(
            f"This bot is at tier {tier.upper()} and is not authorized to place "
            f"{mode} orders. It can propose them (order_preview) for your approval. "
            f"{required.upper()} is required for {mode} fills.",
            reason="BOT_TIER_INSUFFICIENT", tier=tier,
        )

    sizing_mode = str(getattr(authority, "sizing_mode", "risk_based") or "risk_based").lower()
    require_stop = bool(getattr(authority, "require_stop", True)) or sizing_mode == "risk_based"
    if require_stop and intent.get("stopLoss") in (None, "", 0):
        return _refusal(
            "This bot's authority requires a stop loss on every order, and this "
            "intent has none. No order was sent.",
            reason="STOP_REQUIRED",
        )

    appetite = str(getattr(authority, "appetite", "normal") or "normal").lower()
    band = APPETITE_BANDS.get(appetite, APPETITE_BANDS["normal"])
    max_positions = min(int(getattr(authority, "max_open_positions", 2) or 2),
                        int(band["maxPositions"]))
    open_positions = _eclipse_open_positions(service, connection_id)
    if open_positions is None:
        return _refusal(
            "Eclipse could not read open positions, so the position cap cannot be "
            "checked. No order was sent.",
            reason="POSITIONS_UNAVAILABLE",
        )
    if open_positions >= max_positions:
        return _refusal(
            f"This bot is at its position cap ({open_positions}/{max_positions} "
            "open Eclipse positions). No order was sent.",
            reason="POSITION_CAP_REACHED",
            openPositions=open_positions, maxPositions=max_positions,
        )

    ledger_fn = getattr(service, "ledger_orders", None)
    recent = []
    if callable(ledger_fn):
        try:
            recent = list(ledger_fn(None, limit=200, automation_id=automation_id) or [])
        except Exception as exc:  # noqa: BLE001 - fail closed: cannot verify the leash
            return _refusal(
                f"Eclipse could not read this bot's order ledger ({exc}). No order "
                "was sent.",
                reason="ORDER_LEDGER_UNAVAILABLE",
            )
    cooldown = int(getattr(authority, "cooldown_s", 0) or 0)
    if cooldown > 0 and recent:
        age = _age_seconds(recent[0].get("createdAt"))
        if age is not None and age < cooldown:
            return _refusal(
                f"This bot is in its cooldown window ({int(age)}s of "
                f"{cooldown}s since its last order). No order was sent.",
                reason="COOLDOWN_ACTIVE", remainingSeconds=int(cooldown - age),
            )
    daily_cap = _daily_order_cap(definition)
    if daily_cap > 0:
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        used = sum(
            1 for row in recent
            if str(row.get("createdAt") or "").startswith(today)
        )
        if used >= daily_cap:
            return _refusal(
                f"This bot reached its daily order limit ({used}/{daily_cap}) for "
                "today. No order was sent.",
                reason="BOT_DAILY_ORDER_LIMIT", used=used, limit=daily_cap,
            )
    return None


def check_live_order(
    service: Any,
    *,
    automation_id: str,
    connection_id: str,
    mode: str,
    intent: dict[str, Any],
) -> Optional[tuple[str, dict[str, Any]]]:
    """None when a LIVE order may proceed; otherwise the refusal to return.

    Demo connections are not this function's business — they return None and the
    mandate path handles them as before (`check_bot_order` is the demo-aware
    leash used by the agent order tool).
    """
    if mode == "demo":
        return None
    return check_bot_order(
        service, automation_id=automation_id, connection_id=connection_id,
        mode=mode, intent=intent,
    )


def check_mandate_creation(
    service: Any,
    *,
    bot_id: str,
    bot_version: Optional[int],
    max_margin: float,
    mode: str = "live",
    max_orders: int = 0,
) -> None:
    """Validate a mandate pinned to a bot, at the moment it is created.

    The mandate is the standing grant, so this is where the bot's tier and its
    margin ceiling must hold. A LIVE grant needs L2; a DEMO grant needs L1 (the
    ladder in `docs/trading.md`: L1 fills a demo account unattended).
    """
    from .model import TradeRefused  # noqa: PLC0415

    definition = bot_definition(bot_id)
    if definition is None:
        raise TradeRefused(
            "BOT_UNAVAILABLE",
            "that bot does not exist, so it cannot be granted trading authority",
            status_code=404,
        )
    authority = getattr(definition, "execution_authority", None)
    tier = str(getattr(authority, "tier", "l0") or "l0").lower()
    order = {"l0": 0, "l1": 1, "l2": 2}
    required = "l2" if str(mode) == "live" else "l1"
    if order.get(tier, 0) < order[required]:
        raise TradeRefused(
            "BOT_TIER_INSUFFICIENT",
            f"that bot is at tier {tier.upper()}; a {mode} mandate needs "
            f"{required.upper()}",
            status_code=409,
        )
    if bot_version is None or int(bot_version) != int(definition.version):
        raise TradeRefused(
            "BOT_VERSION_STALE",
            "the mandate must pin the bot's CURRENT objective version",
            status_code=409,
        )
    cap = float(getattr(authority, "max_margin_per_order", 0) or 0)
    if cap > 0 and float(max_margin or 0) > cap:
        raise TradeRefused(
            "MANDATE_ABOVE_BOT_CAP",
            f"the mandate margin cap {float(max_margin):g} is above this bot's "
            f"ceiling {cap:g}",
            status_code=400,
        )
    if str(mode) == "live":
        # The tier is the PERMISSION; this is the EVIDENCE. A live grant needs
        # out-of-sample results AND real demo fills, both after costs. Absent
        # evidence is a refusal, never a benefit of the doubt.
        from . import proof as proof_mod  # noqa: PLC0415 - avoids a cycle

        gap = proof_mod.live_proof_gap(service, definition)
        if gap is not None:
            raise TradeRefused(
                str(gap["reason"]),
                str(gap["message"]),
                status_code=409,
                detail={"proof": gap.get("proof")},
            )
        # Proof earns live access; the ramp decides how MUCH. The requested caps
        # must fit the stage the bot's REAL live results have earned.
        from . import ramp as ramp_mod  # noqa: PLC0415 - avoids a cycle

        ramp_refusal = ramp_mod.ramp_gap(
            service, definition,
            requested_margin=float(max_margin or 0),
            requested_orders=int(max_orders or 0),
        )
        if ramp_refusal is not None:
            raise TradeRefused(
                str(ramp_refusal["reason"]),
                str(ramp_refusal["message"]),
                status_code=409,
                detail={"ramp": ramp_refusal.get("ramp")},
            )


def risk_amount(equity: float, appetite: str) -> float:
    """The money at risk for one trade, from the band. Never negative/NaN."""
    band = APPETITE_BANDS.get(str(appetite or "normal").lower(), APPETITE_BANDS["normal"])
    try:
        value = float(equity) * float(band["riskPerTradePct"]) / 100.0
    except (TypeError, ValueError):
        return 0.0
    return value if math.isfinite(value) and value > 0 else 0.0


__all__ = [
    "APPETITE_BANDS",
    "authority_of",
    "bot_definition",
    "bot_version",
    "check_bot_order",
    "check_live_order",
    "check_mandate_creation",
    "risk_amount",
]
