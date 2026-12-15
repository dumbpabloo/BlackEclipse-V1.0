"""Prepare a chat-created strategy bot for real (demo/shadow) operation.

A `run_strategy` bot created from chat used to be saved as a draft shadow bot
with no trial bound to it. It could not trade even when the operator later
flipped it to demo: a strategy trial is required for the runner, and demo needs
an approved strategy version, an L1 execution tier and a bot-pinned demo
mandate. This module is the ONE helper the `bot_create` handler uses to close
that gap AFTER the operator grants the in-chat permission card:

  * shadow — create the strategy trial and attach it (no broker, no money);
  * demo   — record the operator's strategy approval, raise the bot to L1,
             create the bot-pinned demo trial/mandate and store the standing
             consent, through the SAME `LiveStrategyService.prepare` path the
             Bots UI uses.

It never raises authority on its own: the caller asks for the single-use
`bot_authority` approval first and only calls `prepare_demo` after the operator
approves. Live (L2) is deliberately refused here — a new bot has no scored
record, so live remains the existing `bot_update`/UI promotion flow.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from . import trading_policy as policy

CONSENT_TTL_SECONDS = 30 * 24 * 60 * 60


class TradingSetupError(ValueError):
    """A named refusal with a stable code, never a silent half-prepared bot."""

    def __init__(self, code: str, message: str, *, detail: Optional[dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.detail = detail or {}

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, **self.detail}


def _root(service: Any) -> Any:
    return getattr(service, "_service", service)


def _store(service: Any) -> Any:
    root = _root(service)
    return getattr(root, "quant_store", None) or getattr(service, "quant_store", None)


def _brokers(service: Any) -> Any:
    root = _root(service)
    return getattr(root, "brokers", None) or getattr(service, "brokers", None)


def resolve_connection(service: Any, connection_id: str, mode: str) -> dict[str, Any]:
    """Resolve one broker connection for `mode`, or refuse with a clear code."""
    brokers = _brokers(service)
    if brokers is None:
        raise TradingSetupError(
            "BROKER_UNAVAILABLE",
            "the broker layer is not available in this runtime, so no demo mandate can be created",
        )
    chosen = str(connection_id or "").strip()
    if chosen:
        try:
            connection = brokers.get_connection(chosen)
        except Exception as exc:  # noqa: BLE001 - a missing connection is a domain refusal
            raise TradingSetupError("CONNECTION_NOT_FOUND", str(exc)) from exc
    else:
        try:
            connections = list(brokers.list_connections() or [])
        except Exception as exc:  # noqa: BLE001
            raise TradingSetupError("BROKER_UNAVAILABLE", f"could not read broker connections: {exc}") from exc
        matches = [c for c in connections if str(c.get("mode") or "") == mode]
        if len(matches) != 1:
            ids = ", ".join(str(c.get("id") or "") for c in connections) or "none"
            raise TradingSetupError(
                "CONNECTION_REQUIRED",
                f"choose a connectionId for the {mode} bot (saved connections: {ids})",
            )
        connection = matches[0]
    if str(connection.get("mode") or "") != mode:
        raise TradingSetupError(
            "MODE_MISMATCH",
            f"the selected connection is {connection.get('mode')!s}, not {mode}",
        )
    return connection


def preflight_demo(
    service: Any,
    *,
    strategy_id: str,
    version: str,
    connection_id: str = "",
) -> dict[str, Any]:
    """Check the non-negotiable demo gates BEFORE asking for permission.

    Asking the operator for authority that the runtime would then refuse is a
    dead end. Missing strategy/backtest/connection is reported here, so a
    granted approval can actually prepare the bot.
    """
    store = _store(service)
    if store is None:
        raise TradingSetupError("QUANT_UNAVAILABLE", "the strategy store is not available in this runtime")
    if not strategy_id or not version:
        raise TradingSetupError("STRATEGY_REQUIRED", "a strategy bot needs strategyId and strategyVersion")
    try:
        record = store.get_strategy(strategy_id, version)
    except Exception as exc:  # noqa: BLE001
        raise TradingSetupError("STRATEGY_UNAVAILABLE", str(exc)) from exc
    if record is None:
        raise TradingSetupError(
            "STRATEGY_UNAVAILABLE",
            f"strategy {strategy_id!r} version {version!r} does not exist",
        )
    try:
        experiments = list(store.list_experiments(strategy_id=strategy_id, limit=200) or [])
    except Exception:  # noqa: BLE001 - an unreadable ledger is not evidence
        experiments = []
    has_backtest = any(
        str(row.get("strategyVersion") or row.get("version") or "") == str(version)
        and str(row.get("status") or "").lower() in ("completed", "complete", "ok")
        for row in experiments
    )
    if not has_backtest:
        raise TradingSetupError(
            "BACKTEST_REQUIRED",
            f"no completed backtest is recorded for {strategy_id} v{version}; run the backtest first",
        )
    connection = resolve_connection(service, connection_id, "demo")
    return {
        "connection": connection,
        "connectionId": str(connection.get("id") or ""),
        "connectionLabel": str(connection.get("label") or connection.get("id") or ""),
        "strategyApproved": bool(store.is_approved(strategy_id, version)),
    }


def approve_strategy(service: Any, strategy_id: str, version: str, *, note: str = "") -> Optional[str]:
    """Record the operator's in-chat approval of this strategy version."""
    store = _store(service)
    if store is None:
        raise TradingSetupError("QUANT_UNAVAILABLE", "the strategy store is not available in this runtime")
    if store.is_approved(strategy_id, version):
        return None
    pending = None
    for row in store.list_approvals(strategy_id):
        if str(row.get("version")) == str(version) and str(row.get("status")) == "requested":
            pending = row
            break
    if pending is None:
        pending = store.request_approval(
            strategy_id, version, actor="agent",
            note=note or "requested during chat bot creation",
        )
    decided = store.decide_approval(
        str(pending["id"]), approve=True, actor="operator",
        note=note or "approved in chat for bot creation",
    )
    return str(decided.get("id") or pending.get("id") or "")


def _consent(definition: Any, *, symbols: list[str], max_orders: int, max_margin: float,
             approval_id: str = "") -> dict[str, Any]:
    authority = getattr(definition, "execution_authority", None)
    now = datetime.now(timezone.utc)
    return {
        "version": 1,
        "kind": "standing",
        "modes": ["demo"],
        "grantedAt": now.isoformat().replace("+00:00", "Z"),
        "grantedBy": "operator",
        "expiresAt": (now + timedelta(seconds=CONSENT_TTL_SECONDS))
        .isoformat()
        .replace("+00:00", "Z"),
        "revokedAt": None,
        "autoRenew": bool(getattr(authority, "auto_renew", True)),
        "limits": {
            "symbols": list(symbols) or ["*"],
            "maxOrdersPerDay": max(1, int(max_orders)),
            "maxMarginPerOrder": float(max_margin),
            "maxOpenPositions": max(
                1, int(getattr(authority, "max_open_positions", 1) or 1)
            ),
        },
        "phrase": f"chat-approval:{approval_id}" if approval_id else "",
    }


def prepare_shadow(
    service: Any,
    definition: Any,
    *,
    strategy_id: str,
    version: str,
    symbols: list[str],
    timeframe: str,
    volume: float,
    stop_loss_points: float,
    take_profit_points: float,
    max_orders: int,
    max_margin: float,
    note: str = "",
) -> Any:
    """Bind a shadow strategy trial so the runner evaluates the last closed bar."""
    store = _store(service)
    if store is None:
        raise TradingSetupError("QUANT_UNAVAILABLE", "the strategy store is not available in this runtime")
    from ..quant.live import LiveStrategyService  # noqa: PLC0415 - avoids a cycle

    live = LiveStrategyService(store, broker=_brokers(service))
    trial = live.prepare(
        strategy_id=strategy_id,
        version=version,
        symbols=symbols,
        mode="shadow",
        timeframe=timeframe,
        volume=volume,
        stop_loss_points=stop_loss_points,
        take_profit_points=take_profit_points,
        max_orders=max(1, int(max_orders or 1)),
        max_margin=max(0.0, float(max_margin or 0)),
        note=note,
        bot_id=str(getattr(definition, "id", "")),
        bot_version=int(getattr(definition, "version", 1) or 1),
        automation_id=str(getattr(definition, "id", "")),
    )
    return service.attach_trading(
        definition.id,
        trial_id=str(trial["id"]),
        consent=None,
        config_patch={
            "mode": "shadow",
            "dryRun": False,
            "connectionId": "",
            "symbols": list(symbols),
            "timeframe": timeframe,
            "volume": float(volume),
            "stopLossPoints": float(stop_loss_points),
            "takeProfitPoints": float(take_profit_points),
            "maxOrdersPerDay": max(1, int(max_orders or 1)),
        },
    )


def _authority_payload(definition: Any, *, max_margin: float) -> dict[str, Any]:
    authority = getattr(definition, "execution_authority", None)
    if hasattr(authority, "model_dump"):
        payload = authority.model_dump(by_alias=False)
    else:
        payload = {
            key: getattr(authority, key)
            for key in (
                "tier", "appetite", "sizing_mode", "require_stop",
                "max_open_positions", "max_margin_per_order", "cooldown_s",
                "max_daily_loss_pct", "auto_mode", "auto_renew",
                "learning_enabled", "improve_after_failures",
            )
            if hasattr(authority, key)
        }
    payload["tier"] = "l1"
    if max_margin > 0 and float(payload.get("max_margin_per_order") or 0) <= 0:
        payload["max_margin_per_order"] = float(max_margin)
    return payload


def prepare_demo(
    service: Any,
    definition: Any,
    *,
    strategy_id: str,
    version: str,
    connection_id: str,
    symbols: list[str],
    timeframe: str,
    volume: float,
    stop_loss_points: float,
    take_profit_points: float,
    max_orders: int,
    max_margin: float,
    ttl_seconds: int = 86_400,
    note: str = "",
    approval_id: str = "",
    session: Optional[dict[str, Any]] = None,
) -> Any:
    """Prepare a demo strategy bot through the existing governed trial path."""
    store = _store(service)
    brokers = _brokers(service)
    if store is None:
        raise TradingSetupError("QUANT_UNAVAILABLE", "the strategy store is not available in this runtime")
    if not store.is_approved(strategy_id, version):
        raise TradingSetupError(
            "APPROVAL_REQUIRED",
            "the strategy version has no approved review; approve it before preparing demo trading",
        )
    connection = resolve_connection(service, connection_id, "demo")
    connection_id = str(connection.get("id") or connection_id)
    max_margin = float(max_margin or 0)
    if max_margin <= 0:
        raise TradingSetupError("MAX_MARGIN_REQUIRED", "a demo mandate needs a positive maxMarginPerOrder")
    max_orders = max(1, int(max_orders or 1))

    authority = getattr(definition, "execution_authority", None)
    if str(getattr(authority, "tier", "l0") or "l0").lower() != "l1":
        definition = service.update(
            definition.id,
            {"execution_authority": _authority_payload(definition, max_margin=max_margin)},
            updated_by="agent",
        )

    from ..quant.live import LiveStrategyService  # noqa: PLC0415 - avoids a cycle

    live = LiveStrategyService(store, broker=brokers)
    try:
        live.stop_by_bot(str(definition.id))
    except Exception:  # noqa: BLE001 - best effort; a new trial still cannot overlap safely
        pass
    trial = live.prepare(
        strategy_id=strategy_id,
        version=version,
        connection_id=connection_id,
        symbols=symbols,
        mode="demo",
        timeframe=timeframe,
        volume=float(volume),
        stop_loss_points=float(stop_loss_points),
        take_profit_points=float(take_profit_points),
        max_orders=max_orders,
        max_margin=max_margin,
        ttl_seconds=int(ttl_seconds or 86_400),
        confirmation="",
        note=note or "chat-created strategy trading bot",
        bot_id=str(definition.id),
        bot_version=int(getattr(definition, "version", 1) or 1),
        automation_id=str(definition.id),
        standing_consent=True,
    )
    consent = _consent(
        definition, symbols=symbols, max_orders=max_orders,
        max_margin=max_margin, approval_id=approval_id,
    )
    patch: dict[str, Any] = {
        "mode": "demo",
        "dryRun": False,
        "connectionId": connection_id,
        "symbols": _symbols(symbols),
        "timeframe": timeframe,
        "volume": float(volume),
        "stopLossPoints": float(stop_loss_points),
        "takeProfitPoints": float(take_profit_points),
        "maxOrdersPerDay": max_orders,
    }
    if isinstance(session, dict) and session:
        patch["session"] = session
    return service.attach_trading(
        definition.id,
        trial_id=str(trial["id"]),
        consent=consent,
        config_patch=patch,
    )


def _symbols(items: Any) -> list[str]:
    return policy.normalize_symbols(items or [], limit=policy.MAX_SYMBOLS_HARD)


# ── Chat-creation orchestration (kept here so automation/tools.py stays thin) ──

def strategy_version(raw: Any) -> Any:
    if raw is None or raw == "":
        return 1
    try:
        return int(raw)
    except (TypeError, ValueError):
        return str(raw)


def trading_summary(
    *, name: str, strategy_id: str, version: str, symbols: list[str],
    connection_label: str, max_margin: float, max_orders: int,
) -> str:
    return (
        f"Create and prepare a DEMO trading bot '{name}': strategy {strategy_id} "
        f"v{version} on {', '.join(symbols)} via {connection_label}. Approving records "
        "the operator's approval of this strategy version, grants execution tier L1 "
        "(demo only — no live money), and creates a bot-pinned demo mandate and standing "
        f"consent (maxMarginPerOrder={max_margin:g}, maxOrdersPerDay={max_orders})."
    )


async def approve_trading_setup(ctx: Any, summary: str) -> tuple[Optional[str], bool]:
    """Ask for the operator's trading permission IN the creation turn.

    Reuses the existing single-use `bot_authority` approval kind (digest-bound,
    consumed exactly once). Without an approvals store (tests/zero-config local
    runs) a demo trading bot is refused, never silently prepared.
    """
    approvals = getattr(ctx, "approvals", None)
    if approvals is None:
        return None, False
    import hashlib  # noqa: PLC0415

    digest = hashlib.sha256(summary.encode("utf-8")).hexdigest()
    key = f"{getattr(ctx, 'run_id', '') or 'bot'}:create"
    kind = "bot_authority"
    try:
        claimed = approvals.consume_kind(kind=kind, request_key=key, digest=digest)
        if claimed is not None:
            return str(claimed.get("id") or "") or None, True
        pending = approvals.request_kind(
            kind=kind, request_key=key, digest=digest,
            effect="external_action", run_id=key,
            action_summary=summary, risk="high",
        )
    except Exception:  # noqa: BLE001 - a store error is a refusal, never a bypass
        return None, False
    try:
        from ..code.events import emit_code_event  # noqa: PLC0415

        await emit_code_event(ctx, "approval.requested", {
            "approvalId": (pending or {}).get("id"),
            "kind": kind,
            "title": "Allow a demo trading bot",
            "summary": summary,
            "effect": "external_action",
            "risk": "high",
        })
    except Exception:  # noqa: BLE001
        pass
    if pending is not None:
        try:
            from ..mcp.approvals import pause_for_decision  # noqa: PLC0415

            if await pause_for_decision(
                approvals, ctx, pending.get("id"),
                lambda: approvals.consume_kind(kind=kind, request_key=key, digest=digest),
                emitter=getattr(ctx, "emitter", None), digest=digest,
                event_type="bot.authority.approved",
                approved_payload={"kind": kind, "summary": summary},
            ):
                return str(pending.get("id") or "") or None, True
        except Exception:  # noqa: BLE001
            pass
    return None, False


def build_strategy_creation(
    service: Any, *, args: dict[str, Any], name: str, authority: Any,
) -> dict[str, Any]:
    """Validate + build the run_strategy creation plan (preflight before asking)."""
    mode = str(args.get("mode") or "shadow").strip().lower()
    if mode not in ("shadow", "demo", "live"):
        raise TradingSetupError(
            "INVALID_TRADING_MODE", f"Unknown trading mode {mode!r}. Use shadow, demo or live.",
        )
    strategy_id = str(args.get("strategyId") or "").strip()
    if not strategy_id:
        raise TradingSetupError("STRATEGY_ID_REQUIRED", "A strategy trading bot needs a strategyId.")
    version = strategy_version(args.get("strategyVersion"))
    raw_symbols = args.get("symbols") or []
    symbols = [str(s).strip() for s in raw_symbols if str(s).strip()] if isinstance(raw_symbols, list) else []
    if not symbols:
        raise TradingSetupError(
            "SYMBOLS_REQUIRED",
            "A strategy trading bot needs at least one symbol (e.g. ['EURUSD']).",
        )
    if mode == "live":
        raise TradingSetupError(
            "live_requires_existing_bot",
            "A NEW bot cannot start at L2/live: live needs a scored record and an "
            "operator-approved tier grant. Create it in demo/shadow first, then promote it.",
        )
    timeframe = str(args.get("timeframe") or "H1")
    if not policy.timeframe_seconds(timeframe):
        raise TradingSetupError(
            "INVALID_TIMEFRAME",
            f"unknown timeframe {timeframe!r}; choose M1, M5, M15, M30, H1, H4, D1 or W1",
        )
    try:
        volume_value = float(args.get("volume") or 0.01)
    except (TypeError, ValueError):
        volume_value = 0.0
    if volume_value <= 0:
        raise TradingSetupError("VOLUME_REQUIRED", "order volume must be greater than zero")
    sizing_mode = str((authority or {}).get("sizingMode") or "risk_based").lower()
    require_stop = bool((authority or {}).get("requireStop", True)) or sizing_mode == "risk_based"
    try:
        stop_value = float(args.get("stopLossPoints") or 0)
    except (TypeError, ValueError):
        stop_value = 0.0
    if require_stop and stop_value <= 0:
        raise TradingSetupError(
            "STOP_REQUIRED",
            "this strategy bot needs a positive stopLossPoints (risk-based sizing requires a stop)",
        )
    max_orders = max(1, int(args.get("maxOrdersPerDay") or 2))
    max_margin_raw = args.get("maxMarginPerOrder")
    if max_margin_raw is None and isinstance(authority, dict):
        max_margin_raw = authority.get("maxMarginPerOrder", authority.get("max_margin_per_order"))
    try:
        max_margin = float(max_margin_raw or 0)
    except (TypeError, ValueError):
        max_margin = 0.0
    authority_payload: dict[str, Any] = {}
    if isinstance(authority, dict):
        authority_payload = dict(authority)
        authority_payload["tier"] = "l0"
        authority_payload.pop("max_margin_per_order", None)
        authority_payload.setdefault("maxMarginPerOrder", max_margin)
        if (
            str(authority_payload.get("appetite") or "").lower() == "conservative"
            and "maxOpenPositions" not in authority_payload
            and "max_open_positions" not in authority_payload
        ):
            authority_payload["maxOpenPositions"] = 1
    elif mode == "demo":
        authority_payload = {"tier": "l0", "maxMarginPerOrder": max_margin}
    common = {
        "mode": mode,
        "strategy_id": strategy_id,
        "version": str(version),
        "symbols": symbols,
        "timeframe": timeframe,
        "volume": volume_value,
        "stop_loss_points": stop_value,
        "take_profit_points": float(args.get("takeProfitPoints") or 0.0),
        "max_orders": max_orders,
        "max_margin": max_margin,
        "connection_id": "",
        "approval_id": "",
    }
    summary = ""
    if mode == "demo":
        pre = preflight_demo(
            service, strategy_id=strategy_id, version=str(version),
            connection_id=str(args.get("connectionId") or ""),
        )
        if max_margin <= 0:
            raise TradingSetupError(
                "MAX_MARGIN_REQUIRED",
                "A demo trading bot needs a positive maxMarginPerOrder (the mandate's money cap). "
                "Ask the operator for the cap or pass maxMarginPerOrder.",
            )
        appetite = str((authority or {}).get("appetite") or "normal").lower()
        band = {"conservative": (1, 2), "normal": (2, 4), "aggressive": (3, 8)}.get(
            appetite, (2, 4),
        )
        common["max_orders"] = max(1, min(max_orders, band[1]))
        common["connection_id"] = str(pre["connectionId"])
        summary = trading_summary(
            name=name, strategy_id=strategy_id, version=str(version),
            symbols=symbols, connection_label=str(pre["connectionLabel"]),
            max_margin=max_margin, max_orders=common["max_orders"],
        )
    action_config = {
        "strategyId": strategy_id,
        "strategyVersion": version,
        "symbols": symbols,
        "timeframe": common["timeframe"],
        "mode": "demo" if mode == "demo" else "shadow",
        "dryRun": True,
        "volume": common["volume"],
        "stopLossPoints": common["stop_loss_points"],
        "takeProfitPoints": common["take_profit_points"],
        "dynamicSymbols": bool(args.get("dynamicSymbols") or False),
    }
    action_config["maxOrdersPerDay"] = common["max_orders"]
    if mode == "demo":
        action_config["connectionId"] = common["connection_id"]
    return {
        **common,
        "summary": summary,
        "authority_payload": authority_payload,
        "action_config": action_config,
    }


def apply_created_bot(
    service: Any, definition: Any, setup: dict[str, Any], *, desired_state: str = "",
) -> Any:
    """Prepare an already-created strategy bot and activate it when requested.

    Demo failures delete the draft (nothing half-prepared is left behind); the
    caller decides how to report a shadow-prepare failure.
    """
    try:
        if setup["mode"] == "demo":
            approve_strategy(
                service, setup["strategy_id"], setup["version"],
                note="approved in chat with the bot's creation permission",
            )
            definition = prepare_demo(
                service, definition,
                strategy_id=setup["strategy_id"],
                version=setup["version"],
                connection_id=setup["connection_id"],
                symbols=setup["symbols"],
                timeframe=setup["timeframe"],
                volume=setup["volume"],
                stop_loss_points=setup["stop_loss_points"],
                take_profit_points=setup["take_profit_points"],
                max_orders=setup["max_orders"],
                max_margin=setup["max_margin"],
                approval_id=setup.get("approval_id") or "",
            )
        else:
            definition = prepare_shadow(
                service, definition,
                strategy_id=setup["strategy_id"],
                version=setup["version"],
                symbols=setup["symbols"],
                timeframe=setup["timeframe"],
                volume=setup["volume"],
                stop_loss_points=setup["stop_loss_points"],
                take_profit_points=setup["take_profit_points"],
                max_orders=setup["max_orders"],
                max_margin=setup["max_margin"],
            )
        if desired_state in ("", "active"):
            if hasattr(service, "enable"):
                definition = service.enable(definition.id, actor="agent")
            elif hasattr(service, "set_state"):
                definition = service.set_state(definition.id, "active", actor="agent")
        return definition
    except Exception:
        if setup["mode"] == "demo":
            try:
                service.delete(definition.id)
            except Exception:  # noqa: BLE001 - a rollback failure must not hide the error
                pass
        raise


__all__ = [
    "CONSENT_TTL_SECONDS",
    "TradingSetupError",
    "apply_created_bot",
    "approve_strategy",
    "approve_trading_setup",
    "build_strategy_creation",
    "preflight_demo",
    "prepare_demo",
    "prepare_shadow",
    "resolve_connection",
    "strategy_version",
    "trading_summary",
]
