"""Durable forward paper-trading ledger (simulation only).

The ledger is deliberately self-contained: it imports no broker adapter and
makes no network call. Orders fill only against an execution price supplied by
the caller; a missing price leaves the order pending instead of inventing one.
Marks refuse to value a book when any open position lacks a price.

Storage lives on the harness SQLite database (`agent-memory.db`, or
`PAPER_DB_PATH` when set). Cash, average cost and realised P&L are computed with
``Decimal`` and persisted as REAL rounded to 8 decimal places.
"""

from __future__ import annotations

import json
import math
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Iterator, Optional

_ZERO = Decimal("0")
_Q = Decimal("0.00000001")


class PaperError(ValueError):
    """A paper-ledger refusal with a machine-readable code."""

    def __init__(self, code: str, message: str, status_code: int = 400,
                 detail: Optional[dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)
        self.status_code = int(status_code)
        self.detail = dict(detail or {})

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "detail": self.detail}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _dec(
    value: Any,
    name: str,
    *,
    positive: bool = False,
    non_negative: bool = False,
) -> Decimal:
    if isinstance(value, bool) or value is None or value == "":
        raise PaperError("INVALID_NUMBER", f"{name} must be a number")
    try:
        out = Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError) as exc:
        raise PaperError("INVALID_NUMBER", f"{name} must be a finite number") from exc
    if not out.is_finite():
        raise PaperError("INVALID_NUMBER", f"{name} must be a finite number")
    if positive and out <= 0:
        raise PaperError("INVALID_NUMBER", f"{name} must be positive")
    if non_negative and out < 0:
        raise PaperError("INVALID_NUMBER", f"{name} cannot be negative")
    return out


def _validate_market_lot_size(symbol: str, side: str, qty: Decimal) -> None:
    """Enforce market-specific lot-size rules (e.g. China A-shares 100-share buy lots)."""
    if side == "buy" and symbol.endswith((".SH", ".SZ")):
        if qty != int(qty) or int(qty) % 100 != 0:
            lower = max(100, (int(qty) // 100) * 100)
            upper = ((int(qty) // 100) + 1) * 100
            raise PaperError(
                "INVALID_LOT_SIZE",
                f"China A-share buys ({symbol}) must be multiples of 100 shares (got {qty})",
                400,
                {"symbol": symbol, "lotSize": 100, "suggestions": [lower, upper]},
            )


def _f(value: Decimal) -> float:
    return float(value.quantize(_Q, rounding=ROUND_HALF_UP))


def _default_path() -> str:
    override = os.environ.get("PAPER_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001 - standalone usage
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


_SCHEMA = """
CREATE TABLE IF NOT EXISTS PaperAccount (
  accountId     TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  baseCurrency  TEXT NOT NULL DEFAULT 'USD',
  initialCash   REAL NOT NULL,
  cash          REAL NOT NULL,
  realizedPnl   REAL NOT NULL DEFAULT 0,
  strategyId    TEXT,
  strategyHash  TEXT,
  createdAt     TEXT NOT NULL,
  updatedAt     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS PaperBinding (
  accountId       TEXT PRIMARY KEY,
  strategyId      TEXT NOT NULL,
  strategyVersion TEXT NOT NULL DEFAULT '',
  strategyHash    TEXT NOT NULL,
  experimentId    TEXT NOT NULL DEFAULT '',
  datasetHashes   TEXT NOT NULL DEFAULT '{}',
  universe        TEXT NOT NULL DEFAULT '[]',
  config          TEXT NOT NULL DEFAULT '{}',
  frozenAt        TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS PaperOrder (
  orderId        TEXT PRIMARY KEY,
  accountId      TEXT NOT NULL,
  symbol         TEXT NOT NULL,
  side           TEXT NOT NULL,
  quantity       REAL NOT NULL,
  orderType      TEXT NOT NULL,
  limitPrice     REAL,
  stopPrice      REAL,
  timeInForce    TEXT NOT NULL DEFAULT 'gtc',
  status         TEXT NOT NULL,
  reason         TEXT NOT NULL DEFAULT '',
  idempotencyKey TEXT,
  filledQuantity REAL NOT NULL DEFAULT 0,
  filledPrice    REAL,
  commission     REAL NOT NULL DEFAULT 0,
  createdAt      TEXT NOT NULL,
  updatedAt      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_order_idem
  ON PaperOrder(accountId, idempotencyKey) WHERE idempotencyKey IS NOT NULL;
CREATE TABLE IF NOT EXISTS PaperFill (
  fillId      TEXT PRIMARY KEY,
  orderId     TEXT NOT NULL,
  accountId   TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  side        TEXT NOT NULL,
  quantity    REAL NOT NULL,
  price       REAL NOT NULL,
  commission  REAL NOT NULL DEFAULT 0,
  notional    REAL NOT NULL,
  realizedPnl REAL NOT NULL DEFAULT 0,
  createdAt   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_fill_account ON PaperFill(accountId, createdAt);
CREATE TABLE IF NOT EXISTS PaperPosition (
  accountId TEXT NOT NULL,
  symbol    TEXT NOT NULL,
  quantity  REAL NOT NULL,
  avgCost   REAL NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (accountId, symbol)
);
CREATE TABLE IF NOT EXISTS PaperMark (
  markId         TEXT PRIMARY KEY,
  accountId      TEXT NOT NULL,
  nav            REAL NOT NULL,
  cash           REAL NOT NULL,
  positionsValue REAL NOT NULL,
  peakNav        REAL NOT NULL,
  drawdown       REAL NOT NULL,
  prices         TEXT NOT NULL DEFAULT '{}',
  createdAt      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS PaperReconciliation (
  reconcileId  TEXT PRIMARY KEY,
  accountId    TEXT NOT NULL,
  ok           INTEGER NOT NULL,
  differences  TEXT NOT NULL DEFAULT '[]',
  stored       TEXT NOT NULL,
  recomputed   TEXT NOT NULL,
  createdAt    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS PaperSettlement (
  settlementId  TEXT PRIMARY KEY,
  accountId     TEXT NOT NULL,
  market        TEXT NOT NULL DEFAULT 'polymarket',
  symbol        TEXT NOT NULL,
  tokenId       TEXT NOT NULL DEFAULT '',
  outcome       TEXT NOT NULL DEFAULT '',
  resolvedPrice REAL NOT NULL,
  quantity      REAL NOT NULL,
  realizedPnl   REAL NOT NULL DEFAULT 0,
  sourceUrl     TEXT NOT NULL DEFAULT '',
  settledAt     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_settlement_account ON PaperSettlement(accountId, settledAt);
"""

_ADDITIVE_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("PaperOrder", "market", "TEXT NOT NULL DEFAULT 'equity'"),
    ("PaperOrder", "tokenId", "TEXT NOT NULL DEFAULT ''"),
    ("PaperOrder", "outcome", "TEXT NOT NULL DEFAULT ''"),
    ("PaperFill", "market", "TEXT NOT NULL DEFAULT 'equity'"),
    ("PaperFill", "tokenId", "TEXT NOT NULL DEFAULT ''"),
    ("PaperFill", "outcome", "TEXT NOT NULL DEFAULT ''"),
    ("PaperPosition", "market", "TEXT NOT NULL DEFAULT 'equity'"),
    ("PaperPosition", "tokenId", "TEXT NOT NULL DEFAULT ''"),
    ("PaperPosition", "outcome", "TEXT NOT NULL DEFAULT ''"),
)


def _normalize_market(value: Optional[str]) -> str:
    text = str(value or "equity").strip().lower()
    return text or "equity"


def _canonical_symbol(symbol: str, market: str, outcome: str) -> str:
    raw = str(symbol or "").strip()
    if market == "polymarket":
        # Preserve slug/conditionId casing while isolating Yes/No outcomes in the PK.
        out = str(outcome or "").strip()
        if out and not raw.upper().endswith(":" + out.upper()):
            return f"{raw}:{out.upper()}"
        return raw
    return raw.upper()


class PaperLedger:
    """SQLite paper ledger. Every mutation is local and simulation-only."""

    def __init__(self, path: Optional[str] = None) -> None:
        self.path = str(path or _default_path())
        with self._connect() as db:
            db.executescript(_SCHEMA)
            self._ensure_additive_columns(db)

    @staticmethod
    def _ensure_additive_columns(db: sqlite3.Connection) -> None:
        for table, column, ddl in _ADDITIVE_COLUMNS:
            existing = {r["name"] for r in db.execute(f"PRAGMA table_info({table})").fetchall()}
            if column not in existing:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path, timeout=15.0)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA busy_timeout = 15000")
        db.execute("PRAGMA foreign_keys = ON")
        try:
            yield db
        finally:
            db.close()

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
            except Exception:
                db.rollback()
                raise
            else:
                db.commit()

    # ── accounts ─────────────────────────────────────────────────────────────
    def create_account(self, *, name: str, initial_cash: float,
                       base_currency: str = "USD",
                       account_id: Optional[str] = None) -> dict[str, Any]:
        label = str(name or "").strip()
        if not label:
            raise PaperError("INVALID_ACCOUNT", "name is required")
        cash = _dec(initial_cash, "initial_cash", positive=True)
        currency = str(base_currency or "USD").strip().upper()
        if len(currency) != 3 or not currency.isalpha():
            raise PaperError("INVALID_CURRENCY", "base_currency must be a 3-letter code")
        now = _now()
        account_id = str(account_id or "").strip() or _new_id("paper")
        with self._tx() as db:
            if db.execute(
                "SELECT 1 FROM PaperAccount WHERE accountId=?", (account_id,)
            ).fetchone() is not None:
                raise PaperError("ACCOUNT_EXISTS", f"paper account {account_id!r} exists", 409)
            db.execute(
                "INSERT INTO PaperAccount (accountId,name,baseCurrency,initialCash,cash,"
                "realizedPnl,createdAt,updatedAt) VALUES (?,?,?,?,?,0,?,?)",
                (account_id, label, currency, _f(cash), _f(cash), now, now),
            )
        return self.get_account(account_id)

    def _account_row(self, db: sqlite3.Connection, account_id: str) -> sqlite3.Row:
        row = db.execute("SELECT * FROM PaperAccount WHERE accountId=?", (account_id,)).fetchone()
        if row is None:
            raise PaperError("ACCOUNT_NOT_FOUND", f"no paper account {account_id!r}", 404)
        return row

    def _positions(self, db: sqlite3.Connection, account_id: str) -> list[dict[str, Any]]:
        rows = db.execute(
            "SELECT * FROM PaperPosition WHERE accountId=? ORDER BY symbol", (account_id,)
        ).fetchall()
        return [
            {
                "symbol": r["symbol"],
                "quantity": float(r["quantity"]),
                "avgCost": float(r["avgCost"]),
                "market": r["market"] if "market" in r.keys() else "equity",
                "tokenId": r["tokenId"] if "tokenId" in r.keys() else "",
                "outcome": r["outcome"] if "outcome" in r.keys() else "",
                "updatedAt": r["updatedAt"],
            }
            for r in rows
        ]

    def list_open_positions(
        self,
        *,
        market: Optional[str] = None,
        account_id: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if market:
            clauses.append("market=?")
            params.append(_normalize_market(market))
        if account_id:
            clauses.append("accountId=?")
            params.append(account_id)
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._connect() as db:
            rows = db.execute(
                f"SELECT * FROM PaperPosition{where} ORDER BY accountId, symbol", params
            ).fetchall()
            return [
                {
                    "accountId": r["accountId"],
                    "symbol": r["symbol"],
                    "quantity": float(r["quantity"]),
                    "avgCost": float(r["avgCost"]),
                    "market": r["market"],
                    "tokenId": r["tokenId"],
                    "outcome": r["outcome"],
                    "updatedAt": r["updatedAt"],
                }
                for r in rows
            ]

    def get_account(self, account_id: str) -> dict[str, Any]:
        with self._connect() as db:
            row = self._account_row(db, account_id)
            binding = db.execute(
                "SELECT * FROM PaperBinding WHERE accountId=?", (account_id,)
            ).fetchone()
            return {
                "accountId": row["accountId"],
                "name": row["name"],
                "baseCurrency": row["baseCurrency"],
                "initialCash": float(row["initialCash"]),
                "cash": float(row["cash"]),
                "realizedPnl": float(row["realizedPnl"]),
                "positions": self._positions(db, account_id),
                "binding": _binding_dict(binding) if binding else None,
                "createdAt": row["createdAt"],
                "updatedAt": row["updatedAt"],
                "mode": "paper",
                "simulation": True,
            }

    def list_accounts(self) -> list[dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT accountId FROM PaperAccount ORDER BY createdAt DESC"
            ).fetchall()
        return [self.get_account(r["accountId"]) for r in rows]

    def bind_strategy(self, account_id: str, *, strategy_id: str, strategy_hash: str,
                      strategy_version: str = "", experiment_id: str = "",
                      dataset_hashes: Optional[dict[str, Any]] = None,
                      universe: Optional[list[str]] = None,
                      config: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        sid = str(strategy_id or "").strip()
        shash = str(strategy_hash or "").strip()
        if not sid:
            raise PaperError("INVALID_BINDING", "strategyId is required")
        if not shash:
            raise PaperError("INVALID_BINDING", "strategyHash is required")
        payload = (
            sid, str(strategy_version or ""), shash, str(experiment_id or ""),
            json.dumps(dataset_hashes or {}, sort_keys=True),
            json.dumps(list(universe or []), sort_keys=True),
            json.dumps(config or {}, sort_keys=True),
        )
        with self._tx() as db:
            self._account_row(db, account_id)
            existing = db.execute(
                "SELECT * FROM PaperBinding WHERE accountId=?", (account_id,)
            ).fetchone()
            if existing is not None:
                frozen = (
                    existing["strategyId"], existing["strategyVersion"],
                    existing["strategyHash"], existing["experimentId"],
                    existing["datasetHashes"], existing["universe"], existing["config"],
                )
                if frozen != payload:
                    raise PaperError(
                        "BINDING_CONFLICT",
                        "this paper account is already bound to a different strategy snapshot",
                        409,
                    )
                return _binding_dict(existing)
            now = _now()
            db.execute(
                "INSERT INTO PaperBinding (accountId,strategyId,strategyVersion,strategyHash,"
                "experimentId,datasetHashes,universe,config,frozenAt) VALUES (?,?,?,?,?,?,?,?,?)",
                (account_id, *payload, now),
            )
            db.execute(
                "UPDATE PaperAccount SET strategyId=?, strategyHash=?, updatedAt=? WHERE accountId=?",
                (sid, shash, now, account_id),
            )
            row = db.execute(
                "SELECT * FROM PaperBinding WHERE accountId=?", (account_id,)
            ).fetchone()
            return _binding_dict(row)

    # ── orders / fills ───────────────────────────────────────────────────────
    def submit_order(self, account_id: str, *, symbol: str, side: str, quantity: float,
                     order_type: str = "market", limit_price: Optional[float] = None,
                     stop_price: Optional[float] = None, price: Optional[float] = None,
                     commission: float = 0.0, idempotency_key: Optional[str] = None,
                     time_in_force: str = "gtc", market: str = "equity",
                     token_id: str = "", outcome: str = "") -> dict[str, Any]:
        mkt = _normalize_market(market)
        tok = str(token_id or "").strip()
        out = str(outcome or "").strip()
        sym = _canonical_symbol(symbol, mkt, out)
        if not sym:
            raise PaperError("INVALID_ORDER", "symbol is required")
        s = str(side or "").strip().lower()
        if s not in ("buy", "sell", "short", "cover"):
            raise PaperError("INVALID_ORDER", "side must be buy, sell, short or cover")
        qty = _dec(quantity, "quantity", positive=True)
        _validate_market_lot_size(sym, s, qty)
        kind = str(order_type or "market").strip().lower()
        if kind not in ("market", "limit", "stop"):
            raise PaperError("INVALID_ORDER", "orderType must be market, limit or stop")
        limit = _dec(limit_price, "limitPrice", positive=True) if limit_price is not None else None
        stop = _dec(stop_price, "stopPrice", positive=True) if stop_price is not None else None
        if kind == "limit" and limit is None:
            raise PaperError("INVALID_ORDER", "a limit order needs limitPrice")
        if kind == "stop" and stop is None:
            raise PaperError("INVALID_ORDER", "a stop order needs stopPrice")
        exec_price = _dec(price, "price", positive=True) if price is not None else None
        fee = _dec(commission if commission is not None else 0, "commission")
        if fee < 0:
            raise PaperError("INVALID_ORDER", "commission cannot be negative")
        tif = str(time_in_force or "gtc").strip().lower()
        if tif not in ("gtc", "day"):
            raise PaperError("INVALID_ORDER", "timeInForce must be gtc or day")
        key = str(idempotency_key).strip() if idempotency_key not in (None, "") else None

        now = _now()
        with self._tx() as db:
            account = self._account_row(db, account_id)
            if key is not None:
                prior = db.execute(
                    "SELECT * FROM PaperOrder WHERE accountId=? AND idempotencyKey=?",
                    (account_id, key),
                ).fetchone()
                if prior is not None:
                    return self._order_payload(db, prior)
            status = "open"
            reason = ""
            ready = False
            if exec_price is None:
                status = "pending"
                reason = "PRICE_UNAVAILABLE"
            elif kind == "limit" and not (
                    exec_price <= limit if s in ("buy", "cover") else exec_price >= limit):
                reason = "CONDITION_NOT_MET"
            elif kind == "stop" and not (
                    exec_price >= stop if s in ("buy", "cover") else exec_price <= stop):
                reason = "CONDITION_NOT_MET"
            else:
                ready = True

            order_id = _new_id("porder")
            filled_qty = _ZERO
            realized = _ZERO
            if ready:
                cash = _dec(account["cash"], "cash")
                positions = {
                    r["symbol"]: (_dec(r["quantity"], "quantity"), _dec(r["avgCost"], "avgCost"))
                    for r in db.execute(
                        "SELECT * FROM PaperPosition WHERE accountId=?", (account_id,)
                    ).fetchall()
                }
                held, avg = positions.get(sym, (_ZERO, _ZERO))
                # Opposite-side position guard: never flip long<->short in one order.
                if s == "buy" and held < _ZERO:
                    raise PaperError(
                        "OPPOSITE_SIDE_OPEN",
                        f"cannot buy {sym} while holding a short position ({held}); cover first",
                        409,
                        {"symbol": sym, "held": _f(held), "side": s},
                    )
                if s == "short" and held > _ZERO:
                    raise PaperError(
                        "OPPOSITE_SIDE_OPEN",
                        f"cannot short {sym} while holding a long position ({held}); sell first",
                        409,
                        {"symbol": sym, "held": _f(held), "side": s},
                    )
                notional = exec_price * qty
                if s == "buy":
                    cost = notional + fee
                    if cash < cost:
                        status, reason = "rejected", "INSUFFICIENT_CASH"
                    else:
                        new_qty = held + qty
                        new_avg = (held * avg + notional + fee) / new_qty
                        cash -= cost
                        status, filled_qty = "filled", qty
                        db.execute(
                            "INSERT INTO PaperPosition (accountId,symbol,quantity,avgCost,market,tokenId,outcome,updatedAt)"
                            " VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(accountId,symbol) DO UPDATE SET"
                            " quantity=excluded.quantity, avgCost=excluded.avgCost,"
                            " market=excluded.market, tokenId=CASE WHEN excluded.tokenId!='' THEN excluded.tokenId ELSE PaperPosition.tokenId END,"
                            " outcome=CASE WHEN excluded.outcome!='' THEN excluded.outcome ELSE PaperPosition.outcome END,"
                            " updatedAt=excluded.updatedAt",
                            (account_id, sym, _f(new_qty), _f(new_avg), mkt, tok, out, now),
                        )
                elif s == "sell":
                    if held < qty:
                        status, reason = "rejected", "INSUFFICIENT_POSITION"
                    else:
                        proceeds = notional - fee
                        realized = (exec_price - avg) * qty - fee
                        cash += proceeds
                        remaining = held - qty
                        status, filled_qty = "filled", qty
                        if remaining <= _ZERO:
                            db.execute(
                                "DELETE FROM PaperPosition WHERE accountId=? AND symbol=?",
                                (account_id, sym),
                            )
                        else:
                            db.execute(
                                "UPDATE PaperPosition SET quantity=?, updatedAt=?"
                                " WHERE accountId=? AND symbol=?",
                                (_f(remaining), now, account_id, sym),
                            )
                elif s == "short":
                    # Reserve 100% notional collateral + fee for simulated shorting.
                    collateral = notional + fee
                    if cash < collateral:
                        status, reason = "rejected", "INSUFFICIENT_CASH"
                    else:
                        abs_held = abs(held)
                        new_abs = abs_held + qty
                        new_avg = (abs_held * avg + notional - fee) / new_abs
                        cash -= collateral
                        status, filled_qty = "filled", qty
                        db.execute(
                            "INSERT INTO PaperPosition (accountId,symbol,quantity,avgCost,market,tokenId,outcome,updatedAt)"
                            " VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(accountId,symbol) DO UPDATE SET"
                            " quantity=excluded.quantity, avgCost=excluded.avgCost,"
                            " market=excluded.market, tokenId=CASE WHEN excluded.tokenId!='' THEN excluded.tokenId ELSE PaperPosition.tokenId END,"
                            " outcome=CASE WHEN excluded.outcome!='' THEN excluded.outcome ELSE PaperPosition.outcome END,"
                            " updatedAt=excluded.updatedAt",
                            (account_id, sym, _f(-new_abs), _f(new_avg), mkt, tok, out, now),
                        )
                else:  # cover
                    abs_held = abs(held) if held < _ZERO else _ZERO
                    if abs_held < qty:
                        status, reason = "rejected", "INSUFFICIENT_POSITION"
                    else:
                        realized = (avg - exec_price) * qty - fee
                        # Release entry collateral plus realized PnL.
                        cash += (avg * qty) + realized
                        remaining_abs = abs_held - qty
                        status, filled_qty = "filled", qty
                        if remaining_abs <= _ZERO:
                            db.execute(
                                "DELETE FROM PaperPosition WHERE accountId=? AND symbol=?",
                                (account_id, sym),
                            )
                        else:
                            db.execute(
                                "UPDATE PaperPosition SET quantity=?, updatedAt=?"
                                " WHERE accountId=? AND symbol=?",
                                (_f(-remaining_abs), now, account_id, sym),
                            )
                if status == "filled":
                    db.execute(
                        "UPDATE PaperAccount SET cash=?, realizedPnl=realizedPnl+?, updatedAt=?"
                        " WHERE accountId=?",
                        (_f(cash), _f(realized), now, account_id),
                    )
                    db.execute(
                        "INSERT INTO PaperFill (fillId,orderId,accountId,symbol,side,quantity,"
                        "price,commission,notional,realizedPnl,market,tokenId,outcome,createdAt)"
                        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (_new_id("pfill"), order_id, account_id, sym, s, _f(qty),
                         _f(exec_price), _f(fee), _f(notional), _f(realized), mkt, tok, out, now),
                    )

            db.execute(
                "INSERT INTO PaperOrder (orderId,accountId,symbol,side,quantity,orderType,"
                "limitPrice,stopPrice,timeInForce,status,reason,idempotencyKey,"
                "filledQuantity,filledPrice,commission,market,tokenId,outcome,createdAt,updatedAt)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (order_id, account_id, sym, s, _f(qty), kind,
                 _f(limit) if limit is not None else None,
                 _f(stop) if stop is not None else None, tif, status, reason, key,
                 _f(filled_qty),
                 _f(exec_price) if status == "filled" else None,
                 _f(fee) if status == "filled" else 0.0, mkt, tok, out, now, now),
            )
            row = db.execute("SELECT * FROM PaperOrder WHERE orderId=?", (order_id,)).fetchone()
            return self._order_payload(db, row)

    def _order_payload(self, db: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
        fills = db.execute(
            "SELECT * FROM PaperFill WHERE orderId=? ORDER BY createdAt", (row["orderId"],)
        ).fetchall()
        return {
            "orderId": row["orderId"],
            "accountId": row["accountId"],
            "symbol": row["symbol"],
            "side": row["side"],
            "quantity": float(row["quantity"]),
            "orderType": row["orderType"],
            "limitPrice": row["limitPrice"],
            "stopPrice": row["stopPrice"],
            "timeInForce": row["timeInForce"],
            "status": row["status"],
            "reason": row["reason"] or None,
            "idempotencyKey": row["idempotencyKey"],
            "filledQuantity": float(row["filledQuantity"]),
            "filledPrice": row["filledPrice"],
            "commission": float(row["commission"]),
            "market": row["market"] if "market" in row.keys() else "equity",
            "tokenId": row["tokenId"] if "tokenId" in row.keys() else "",
            "outcome": row["outcome"] if "outcome" in row.keys() else "",
            "fills": [
                {"fillId": f["fillId"], "quantity": float(f["quantity"]),
                 "price": float(f["price"]), "commission": float(f["commission"]),
                 "notional": float(f["notional"]), "realizedPnl": float(f["realizedPnl"]),
                 "createdAt": f["createdAt"]}
                for f in fills
            ],
            "createdAt": row["createdAt"],
            "updatedAt": row["updatedAt"],
            "mode": "paper",
            "simulation": True,
        }

    def cancel_order(self, account_id: str, order_id: str) -> dict[str, Any]:
        with self._tx() as db:
            self._account_row(db, account_id)
            row = db.execute(
                "SELECT * FROM PaperOrder WHERE orderId=? AND accountId=?",
                (order_id, account_id),
            ).fetchone()
            if row is None:
                raise PaperError("ORDER_NOT_FOUND", f"no paper order {order_id!r}", 404)
            if row["status"] not in ("open", "pending"):
                raise PaperError("ORDER_NOT_CANCELLABLE", f"order is {row['status']}", 409)
            db.execute(
                "UPDATE PaperOrder SET status='cancelled', reason='CANCELLED_BY_USER',"
                " updatedAt=? WHERE orderId=?", (_now(), order_id),
            )
            row = db.execute("SELECT * FROM PaperOrder WHERE orderId=?", (order_id,)).fetchone()
            return self._order_payload(db, row)

    def list_orders(self, account_id: str) -> list[dict[str, Any]]:
        with self._connect() as db:
            self._account_row(db, account_id)
            rows = db.execute(
                "SELECT * FROM PaperOrder WHERE accountId=? ORDER BY createdAt", (account_id,)
            ).fetchall()
            return [self._order_payload(db, r) for r in rows]

    def list_fills(self, account_id: str) -> list[dict[str, Any]]:
        with self._connect() as db:
            self._account_row(db, account_id)
            rows = db.execute(
                "SELECT * FROM PaperFill WHERE accountId=? ORDER BY createdAt", (account_id,)
            ).fetchall()
            return [
                {"fillId": r["fillId"], "orderId": r["orderId"], "symbol": r["symbol"],
                 "side": r["side"], "quantity": float(r["quantity"]),
                 "price": float(r["price"]), "commission": float(r["commission"]),
                 "notional": float(r["notional"]),
                 "realizedPnl": float(r["realizedPnl"]), "createdAt": r["createdAt"]}
                for r in rows
            ]

    # ── marks / reconciliation ───────────────────────────────────────────────
    def mark(self, account_id: str, prices: dict[str, Any]) -> dict[str, Any]:
        clean: dict[str, Decimal] = {}
        for sym, raw in (prices or {}).items():
            # Zero is a valid quote for worthless expired options or losing
            # resolved prediction-market outcomes; only negative values are invalid.
            clean[str(sym).strip().upper()] = _dec(raw, f"prices[{sym}]", non_negative=True)
        with self._tx() as db:
            account = self._account_row(db, account_id)
            positions = self._positions(db, account_id)
            missing = [p["symbol"] for p in positions if p["symbol"] not in clean]
            if missing:
                raise PaperError(
                    "PRICE_UNAVAILABLE",
                    "cannot mark to market; missing price for " + ", ".join(missing),
                    422, {"missing": missing},
                )
            values = _ZERO
            for p in positions:
                q = _dec(p["quantity"], "quantity")
                px = clean[p["symbol"]]
                if q >= _ZERO:
                    values += q * px
                else:
                    # Short position equity: entry collateral + (avg - mark) * |qty|
                    avg = _dec(p["avgCost"], "avgCost")
                    values += (Decimal("2") * avg - px) * abs(q)
            cash = _dec(account["cash"], "cash")
            nav = cash + values
            peak_row = db.execute(
                "SELECT MAX(nav) AS peak FROM PaperMark WHERE accountId=?", (account_id,)
            ).fetchone()
            prior_peak = _dec(peak_row["peak"], "peak") if peak_row and peak_row["peak"] is not None else _ZERO
            initial = _dec(account["initialCash"], "initialCash")
            peak = max(nav, prior_peak, initial)
            drawdown = (peak - nav) / peak if peak > _ZERO else _ZERO
            mark_id = _new_id("pmark")
            now = _now()
            db.execute(
                "INSERT INTO PaperMark (markId,accountId,nav,cash,positionsValue,peakNav,"
                "drawdown,prices,createdAt) VALUES (?,?,?,?,?,?,?,?,?)",
                (mark_id, account_id, _f(nav), _f(cash), _f(values), _f(peak),
                 _f(drawdown), json.dumps({k: _f(v) for k, v in sorted(clean.items())}), now),
            )
            return {
                "markId": mark_id, "accountId": account_id, "nav": _f(nav),
                "cash": _f(cash), "positionsValue": _f(values), "peakNav": _f(peak),
                "drawdown": _f(drawdown), "prices": {k: _f(v) for k, v in clean.items()},
                "createdAt": now, "mode": "paper",
            }

    def list_marks(self, account_id: str) -> list[dict[str, Any]]:
        with self._connect() as db:
            self._account_row(db, account_id)
            rows = db.execute(
                "SELECT * FROM PaperMark WHERE accountId=? ORDER BY createdAt", (account_id,)
            ).fetchall()
            return [
                {"markId": r["markId"], "nav": float(r["nav"]), "cash": float(r["cash"]),
                 "positionsValue": float(r["positionsValue"]), "peakNav": float(r["peakNav"]),
                 "drawdown": float(r["drawdown"]), "prices": json.loads(r["prices"]),
                 "createdAt": r["createdAt"]}
                for r in rows
            ]

    def reconcile(self, account_id: str) -> dict[str, Any]:
        with self._tx() as db:
            account = self._account_row(db, account_id)
            fills = db.execute(
                "SELECT * FROM PaperFill WHERE accountId=? ORDER BY createdAt, fillId",
                (account_id,),
            ).fetchall()
            cash = _dec(account["initialCash"], "initialCash")
            realized = _ZERO
            positions: dict[str, tuple[Decimal, Decimal]] = {}
            for f in fills:
                qty = _dec(f["quantity"], "quantity")
                price = _dec(f["price"], "price")
                fee = _dec(f["commission"], "commission")
                sym = f["symbol"]
                held, avg = positions.get(sym, (_ZERO, _ZERO))
                if f["side"] == "buy":
                    cash -= price * qty + fee
                    new_qty = held + qty
                    positions[sym] = (new_qty, (held * avg + price * qty + fee) / new_qty)
                elif f["side"] == "sell":
                    cash += price * qty - fee
                    realized += (price - avg) * qty - fee
                    remaining = held - qty
                    if remaining <= _ZERO:
                        positions.pop(sym, None)
                    else:
                        positions[sym] = (remaining, avg)
                elif f["side"] == "short":
                    abs_held = abs(held)
                    new_abs = abs_held + qty
                    cash -= price * qty + fee
                    positions[sym] = (-new_abs, (abs_held * avg + price * qty - fee) / new_abs)
                else:  # cover
                    abs_held = abs(held)
                    step_realized = (avg - price) * qty - fee
                    realized += step_realized
                    cash += (avg * qty) + step_realized
                    remaining_abs = abs_held - qty
                    if remaining_abs <= _ZERO:
                        positions.pop(sym, None)
                    else:
                        positions[sym] = (-remaining_abs, avg)
            recomputed_positions = {
                sym: {"quantity": _f(q), "avgCost": _f(a)}
                for sym, (q, a) in sorted(positions.items())
            }
            stored_positions = {
                p["symbol"]: {"quantity": _f(_dec(p["quantity"], "q")),
                              "avgCost": _f(_dec(p["avgCost"], "a"))}
                for p in self._positions(db, account_id)
            }
            diffs: list[dict[str, Any]] = []
            if abs(cash - _dec(account["cash"], "cash")) > _Q:
                diffs.append({"field": "cash", "stored": float(account["cash"]),
                              "recomputed": _f(cash)})
            if abs(realized - _dec(account["realizedPnl"], "r")) > _Q:
                diffs.append({"field": "realizedPnl", "stored": float(account["realizedPnl"]),
                              "recomputed": _f(realized)})
            if recomputed_positions != stored_positions:
                diffs.append({"field": "positions", "stored": stored_positions,
                              "recomputed": recomputed_positions})
            report = {
                "reconcileId": _new_id("precon"), "accountId": account_id,
                "ok": not diffs, "differences": diffs,
                "stored": {"cash": float(account["cash"]),
                           "realizedPnl": float(account["realizedPnl"]),
                           "positions": stored_positions},
                "recomputed": {"cash": _f(cash), "realizedPnl": _f(realized),
                               "positions": recomputed_positions},
                "fillCount": len(fills), "createdAt": _now(),
            }
            db.execute(
                "INSERT INTO PaperReconciliation (reconcileId,accountId,ok,differences,"
                "stored,recomputed,createdAt) VALUES (?,?,?,?,?,?,?)",
                (report["reconcileId"], account_id, 1 if report["ok"] else 0,
                 json.dumps(diffs, sort_keys=True), json.dumps(report["stored"], sort_keys=True),
                 json.dumps(report["recomputed"], sort_keys=True), report["createdAt"]),
            )
            return report

    def list_reconciliations(self, account_id: str) -> list[dict[str, Any]]:
        with self._connect() as db:
            self._account_row(db, account_id)
            rows = db.execute(
                "SELECT * FROM PaperReconciliation WHERE accountId=? ORDER BY createdAt",
                (account_id,),
            ).fetchall()
            return [
                {"reconcileId": r["reconcileId"], "ok": bool(r["ok"]),
                 "differences": json.loads(r["differences"]), "stored": json.loads(r["stored"]),
                 "recomputed": json.loads(r["recomputed"]), "createdAt": r["createdAt"]}
                for r in rows
            ]

    # ── prediction / expiry settlements ──────────────────────────────────────
    def settle_position(
        self,
        account_id: str,
        *,
        symbol: str,
        resolved_price: float,
        source_url: str = "",
    ) -> dict[str, Any]:
        """Atomically settle an open position at a resolved price (including 0.0)."""
        settle_px = _dec(resolved_price, "resolved_price", non_negative=True)
        now = _now()
        with self._tx() as db:
            account = self._account_row(db, account_id)
            pos = db.execute(
                "SELECT * FROM PaperPosition WHERE accountId=? AND symbol=?",
                (account_id, symbol),
            ).fetchone()
            if pos is None:
                pos = db.execute(
                    "SELECT * FROM PaperPosition WHERE accountId=? AND UPPER(symbol)=UPPER(?)",
                    (account_id, symbol),
                ).fetchone()
            if pos is None:
                raise PaperError("POSITION_NOT_FOUND", f"no open position {symbol!r}", 404)

            sym = pos["symbol"]
            held = _dec(pos["quantity"], "quantity")
            avg = _dec(pos["avgCost"], "avgCost")
            mkt = pos["market"] if "market" in pos.keys() else "polymarket"
            tok = pos["tokenId"] if "tokenId" in pos.keys() else ""
            out = pos["outcome"] if "outcome" in pos.keys() else ""
            cash = _dec(account["cash"], "cash")

            abs_qty = abs(held)
            notional = settle_px * abs_qty
            if held >= _ZERO:
                close_side = "sell"
                realized = (settle_px - avg) * abs_qty
                cash += notional
            else:
                close_side = "cover"
                realized = (avg - settle_px) * abs_qty
                cash += (avg * abs_qty) + realized

            order_id = _new_id("psettle_ord")
            settlement_id = _new_id("psettle")
            db.execute("DELETE FROM PaperPosition WHERE accountId=? AND symbol=?", (account_id, sym))
            db.execute(
                "UPDATE PaperAccount SET cash=?, realizedPnl=realizedPnl+?, updatedAt=?"
                " WHERE accountId=?",
                (_f(cash), _f(realized), now, account_id),
            )
            db.execute(
                "INSERT INTO PaperFill (fillId,orderId,accountId,symbol,side,quantity,"
                "price,commission,notional,realizedPnl,market,tokenId,outcome,createdAt)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (_new_id("pfill"), order_id, account_id, sym, close_side, _f(abs_qty),
                 _f(settle_px), 0.0, _f(notional), _f(realized), mkt, tok, out, now),
            )
            db.execute(
                "INSERT INTO PaperSettlement (settlementId,accountId,market,symbol,tokenId,"
                "outcome,resolvedPrice,quantity,realizedPnl,sourceUrl,settledAt)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (settlement_id, account_id, mkt, sym, tok, out, _f(settle_px),
                 _f(abs_qty), _f(realized), str(source_url or ""), now),
            )
            return {
                "settlementId": settlement_id,
                "accountId": account_id,
                "market": mkt,
                "symbol": sym,
                "tokenId": tok,
                "outcome": out,
                "resolvedPrice": _f(settle_px),
                "quantity": _f(abs_qty),
                "realizedPnl": _f(realized),
                "cashAfter": _f(cash),
                "sourceUrl": str(source_url or ""),
                "settledAt": now,
                "mode": "paper",
                "simulation": True,
            }

    def list_settlements(self, account_id: str) -> list[dict[str, Any]]:
        with self._connect() as db:
            self._account_row(db, account_id)
            rows = db.execute(
                "SELECT * FROM PaperSettlement WHERE accountId=? ORDER BY settledAt DESC",
                (account_id,),
            ).fetchall()
            return [
                {
                    "settlementId": r["settlementId"],
                    "accountId": r["accountId"],
                    "market": r["market"],
                    "symbol": r["symbol"],
                    "tokenId": r["tokenId"],
                    "outcome": r["outcome"],
                    "resolvedPrice": float(r["resolvedPrice"]),
                    "quantity": float(r["quantity"]),
                    "realizedPnl": float(r["realizedPnl"]),
                    "sourceUrl": r["sourceUrl"],
                    "settledAt": r["settledAt"],
                }
                for r in rows
            ]


def _binding_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "accountId": row["accountId"], "strategyId": row["strategyId"],
        "strategyVersion": row["strategyVersion"], "strategyHash": row["strategyHash"],
        "experimentId": row["experimentId"],
        "datasetHashes": json.loads(row["datasetHashes"] or "{}"),
        "universe": json.loads(row["universe"] or "[]"),
        "config": json.loads(row["config"] or "{}"),
        "frozenAt": row["frozenAt"],
    }


_DEFAULT: Optional[PaperLedger] = None


def get_default_ledger() -> PaperLedger:
    global _DEFAULT
    if _DEFAULT is None:
        _DEFAULT = PaperLedger()
    return _DEFAULT


def set_default_ledger(ledger: Optional[PaperLedger]) -> None:
    global _DEFAULT
    _DEFAULT = ledger


def reset_default_ledger() -> None:
    global _DEFAULT
    _DEFAULT = None


__all__ = [
    "PaperError",
    "PaperLedger",
    "get_default_ledger",
    "reset_default_ledger",
    "set_default_ledger",
]
