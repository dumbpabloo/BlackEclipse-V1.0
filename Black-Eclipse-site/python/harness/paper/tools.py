"""Agent-facing forward paper-trading tools (simulation only).

Every tool is local: no broker adapter is imported and no live order can be
placed. Missing prices are returned as explicit refusals, never zero values.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from .store import PaperError, get_default_ledger

READ = "read"
WRITE = "write"
EFFECT = "paper.write"

_ADDRESS_SCHEMA = {"type": "object", "properties": {
    "account_id": {"type": "string"},
}, "required": ["account_id"]}


def _fail(exc: Exception) -> tuple[str, Any]:
    if isinstance(exc, PaperError):
        return f"Paper error ({exc.code}): {exc.message}", {
            "ok": False, "error": exc.to_dict()}
    return f"Paper error: {exc}", {"ok": False, "error": {
        "code": "PAPER_ERROR", "message": str(exc)}}


def _account_id(args: dict[str, Any]) -> str:
    value = str(args.get("account_id") or args.get("accountId") or "").strip()
    if not value:
        raise PaperError("INVALID_ACCOUNT", "account_id is required")
    return value


async def paper_account(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    ledger = get_default_ledger()
    action = str(args.get("action") or "list").strip().lower()
    try:
        if action == "list":
            accounts = ledger.list_accounts()
            if not accounts:
                return "No paper accounts yet. Create one with action=create.", {
                    "accounts": [], "mode": "paper"}
            return f"{len(accounts)} paper account(s) (simulation only).", {
                "accounts": accounts, "mode": "paper"}
        if action == "create":
            payload = ledger.create_account(
                name=str(args.get("name") or ""),
                initial_cash=args.get("initial_cash", args.get("initialCash", 100_000)),
                base_currency=str(args.get("base_currency") or args.get("baseCurrency") or "USD"),
            )
            return (f"Created paper account {payload['accountId']} ({payload['baseCurrency']} "
                    f"{payload['initialCash']:,.2f}, simulation only)."), payload
        if action == "get":
            payload = ledger.get_account(_account_id(args))
            return (f"Paper account {payload['accountId']} ({payload['baseCurrency']}): "
                    f"cash {payload['cash']:,.2f}, {len(payload['positions'])} position(s)."), payload
        if action == "bind":
            payload = ledger.bind_strategy(
                _account_id(args),
                strategy_id=str(args.get("strategy_id") or args.get("strategyId") or ""),
                strategy_hash=str(args.get("strategy_hash") or args.get("strategyHash") or ""),
                strategy_version=str(args.get("strategy_version") or args.get("strategyVersion") or ""),
                experiment_id=str(args.get("experiment_id") or args.get("experimentId") or ""),
                dataset_hashes=args.get("dataset_hashes") or args.get("datasetHashes"),
                universe=args.get("universe"), config=args.get("config"),
            )
            return f"Bound paper account to strategy {payload['strategyId']}.", payload
        raise PaperError("INVALID_ACTION", f"unknown paper_account action {action!r}")
    except PaperError as exc:
        return _fail(exc)


async def paper_order(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    ledger = get_default_ledger()
    action = str(args.get("action") or "submit").strip().lower()
    try:
        account_id = _account_id(args)
        if action == "list":
            orders = ledger.list_orders(account_id)
            return f"{len(orders)} paper order(s).", {"orders": orders, "mode": "paper"}
        if action == "cancel":
            order = ledger.cancel_order(account_id, str(args.get("order_id") or args.get("orderId") or ""))
            return f"Cancelled paper order {order['orderId']} (simulation only).", order
        if action != "submit":
            raise PaperError("INVALID_ACTION", f"unknown paper_order action {action!r}")
        order = ledger.submit_order(
            account_id,
            symbol=str(args.get("symbol") or ""),
            side=str(args.get("side") or ""),
            quantity=args.get("quantity"),
            order_type=str(args.get("order_type") or args.get("orderType") or "market"),
            limit_price=args.get("limit_price", args.get("limitPrice")),
            stop_price=args.get("stop_price", args.get("stopPrice")),
            price=args.get("price"),
            commission=args.get("commission", 0.0),
            idempotency_key=args.get("idempotency_key", args.get("idempotencyKey")),
            time_in_force=str(args.get("time_in_force") or args.get("timeInForce") or "gtc"),
            market=str(args.get("market") or "equity"),
            token_id=str(args.get("token_id") or args.get("tokenId") or ""),
            outcome=str(args.get("outcome") or ""),
        )
        status = order["status"]
        if status == "filled":
            text = (f"Paper {order['side']} {order['filledQuantity']} {order['symbol']} filled at "
                    f"{order['filledPrice']} (simulation only).")
        else:
            text = (f"Paper order {order['orderId']} is {status}"
                    + (f": {order['reason']}" if order.get("reason") else "") + ".")
        return text, order
    except PaperError as exc:
        return _fail(exc)


async def paper_settle(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    ledger = get_default_ledger()
    action = str(args.get("action") or "mark").strip().lower()
    try:
        account_id = _account_id(args)
        if action == "mark":
            payload = ledger.mark(account_id, args.get("prices") or {})
            return (f"Marked paper account {account_id}: NAV {payload['nav']:,.2f}, "
                    f"drawdown {payload['drawdown']:.2%}."), payload
        if action == "reconcile":
            payload = ledger.reconcile(account_id)
            text = ("Paper account reconciles exactly from its fills."
                    if payload["ok"] else
                    f"Reconciliation found {len(payload['differences'])} difference(s).")
            return text, payload
        if action == "settle_polymarket":
            from .polymarket_settlement import settle_resolved_polymarket_positions

            payload = await settle_resolved_polymarket_positions(ledger, account_id=account_id)
            return (
                f"Checked {payload['checked']} Polymarket position(s): "
                f"settled {payload['settledCount']}, unresolved {payload['unresolved']}.",
                payload,
            )
        if action == "settlements":
            rows = ledger.list_settlements(account_id)
            return f"{len(rows)} settlement record(s).", {"settlements": rows, "mode": "paper"}
        raise PaperError("INVALID_ACTION", f"unknown paper_settle action {action!r}")
    except PaperError as exc:
        return _fail(exc)


async def paper_compare(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    ledger = get_default_ledger()
    ids = args.get("account_ids") or args.get("accountIds") or []
    if not isinstance(ids, list) or not ids:
        return _fail(PaperError("INVALID_REQUEST", "account_ids must be a non-empty list"))
    rows: list[dict[str, Any]] = []
    try:
        for account_id in ids:
            account = ledger.get_account(str(account_id))
            marks = ledger.list_marks(str(account_id))
            latest_nav = marks[-1]["nav"] if marks else account["cash"] + sum(
                p["quantity"] * p["avgCost"] for p in account["positions"])
            initial = account["initialCash"]
            rows.append({
                "accountId": account["accountId"], "name": account["name"],
                "baseCurrency": account["baseCurrency"],
                "initialCash": initial, "latestNav": latest_nav,
                "returnPct": (latest_nav - initial) / initial if initial else None,
                "maxDrawdown": max((m["drawdown"] for m in marks), default=0.0),
                "realizedPnl": account["realizedPnl"],
                "marksCount": len(marks),
                "hasMarks": bool(marks),
            })
    except PaperError as exc:
        return _fail(exc)
    return f"Compared {len(rows)} paper account(s).", {
        "accounts": rows, "mode": "paper", "simulation": True}


async def paper_export(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    ledger = get_default_ledger()
    fmt = str(args.get("format") or "json").strip().lower()
    try:
        account_id = _account_id(args)
        account = ledger.get_account(account_id)
        orders = ledger.list_orders(account_id)
        fills = ledger.list_fills(account_id)
        marks = ledger.list_marks(account_id)
        reconciliations = ledger.list_reconciliations(account_id)
        payload = {
            "account": account, "orders": orders, "fills": fills, "marks": marks,
            "reconciliations": reconciliations, "mode": "paper", "simulation": True,
        }
        if fmt == "json":
            return json.dumps(payload, indent=2), payload
        if fmt == "csv":
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["fillId", "orderId", "symbol", "side", "quantity",
                             "price", "commission", "notional", "realizedPnl", "createdAt"])
            for f in fills:
                writer.writerow([f["fillId"], f["orderId"], f["symbol"], f["side"],
                                 f["quantity"], f["price"], f["commission"],
                                 f["notional"], f["realizedPnl"], f["createdAt"]])
            text = buf.getvalue()
            return text, {"format": "csv", "csv": text, "mode": "paper",
                          "simulation": True}
        raise PaperError("INVALID_FORMAT", "format must be json or csv")
    except PaperError as exc:
        return _fail(exc)


def register_paper_tools(registry: Any) -> None:
    from ..tools import ToolDefinition

    common = {"account_id": {"type": "string"}}
    registry.register(ToolDefinition(
        name="paper_account",
        description="Manage simulation-only forward paper-trading accounts "
                    "(list/create/get/bind a frozen strategy snapshot). Never contacts a broker.",
        input_schema={"type": "object", "properties": {
            "action": {"type": "string",
                       "enum": ["list", "create", "get", "bind"]},
            **common, "name": {"type": "string"},
            "initial_cash": {"type": "number"},
            "base_currency": {"type": "string"},
            "strategy_id": {"type": "string"}, "strategy_hash": {"type": "string"},
            "strategy_version": {"type": "string"}, "experiment_id": {"type": "string"},
            "dataset_hashes": {"type": "object"}, "universe": {"type": "array"},
            "config": {"type": "object"},
        }},
        handler=paper_account, permission=WRITE, risk="low",
        effect=EFFECT, effect_metadata={"simulationOnly": True},
        tags=("paper", "trading", "simulation"), domain="trade",
    ))
    registry.register(ToolDefinition(
        name="paper_order",
        description="Submit, cancel or list simulation-only paper orders. Fills use the "
                    "explicit price supplied; a missing price leaves the order pending.",
        input_schema={"type": "object", "properties": {
            "action": {"type": "string", "enum": ["submit", "cancel", "list"]},
            **common, "order_id": {"type": "string"}, "symbol": {"type": "string"},
            "side": {"type": "string", "enum": ["buy", "sell", "short", "cover"]},
            "quantity": {"type": "number"},
            "order_type": {"type": "string", "enum": ["market", "limit", "stop"]},
            "limit_price": {"type": "number"}, "stop_price": {"type": "number"},
            "price": {"type": "number"}, "commission": {"type": "number"},
            "idempotency_key": {"type": "string"},
            "time_in_force": {"type": "string", "enum": ["gtc", "day"]},
            "market": {"type": "string", "enum": ["equity", "crypto", "fx", "polymarket"]},
            "token_id": {"type": "string"},
            "outcome": {"type": "string"},
        }},
        handler=paper_order, permission=WRITE, risk="low",
        effect=EFFECT, effect_metadata={"simulationOnly": True},
        tags=("paper", "order", "simulation"), domain="trade",
    ))
    registry.register(ToolDefinition(
        name="paper_settle",
        description="Mark a paper account to market from explicit prices, or reconcile it "
                    "from its fill log. Missing prices are refused, never valued at zero.",
        input_schema={"type": "object", "properties": {
            "action": {"type": "string", "enum": ["mark", "reconcile", "settle_polymarket", "settlements"]},
            **common, "prices": {"type": "object"},
        }, "required": ["account_id"]},
        handler=paper_settle, permission=WRITE, risk="low",
        effect=EFFECT, effect_metadata={"simulationOnly": True},
        tags=("paper", "settlement", "simulation"), domain="trade",
    ))
    registry.register(ToolDefinition(
        name="paper_compare",
        description="Compare paper accounts by NAV return, drawdown and realised P&L.",
        input_schema={"type": "object", "properties": {
            "account_ids": {"type": "array"},
        }, "required": ["account_ids"]},
        handler=paper_compare, permission=READ, risk="none",
        tags=("paper", "compare", "simulation"), domain="trade",
    ))
    registry.register(ToolDefinition(
        name="paper_export",
        description="Export a paper account's full ledger as JSON or a fills CSV.",
        input_schema={"type": "object", "properties": {
            **common, "format": {"type": "string", "enum": ["json", "csv"]},
        }, "required": ["account_id"]},
        handler=paper_export, permission=READ, risk="none",
        tags=("paper", "export", "simulation"), domain="trade",
    ))


PAPER_TOOLS = (
    "paper_account", "paper_order", "paper_settle", "paper_compare", "paper_export",
)

__all__ = [
    "PAPER_TOOLS", "paper_account", "paper_compare", "paper_export",
    "paper_order", "paper_settle", "register_paper_tools",
]
