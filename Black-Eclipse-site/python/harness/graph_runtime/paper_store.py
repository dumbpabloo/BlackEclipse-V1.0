"""Legacy adapter: the Graph Studio paper store now writes to `PaperLedger`.

`PaperAccountStore` keeps its old surface (`snapshot`, `apply_fill`, guard
claims) so Graph Studio nodes do not change, but there is ONE paper truth: the
forward `PaperLedger` tables on the same SQLite database. Existing
`GraphPaperAccount` / `GraphPaperFill` rows are migrated once on construction;
after that the old tables are read-only history and never written again.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from ..paper.legacy import migrate_legacy_paper
from ..paper.store import PaperError, PaperLedger
from ..persistence import now_iso


class PaperAccountError(ValueError):
    """A paper-account operation the caller must see (bad state, missing store)."""


_GUARD_SCHEMA = """
CREATE TABLE IF NOT EXISTS GraphTradingGuard (
  scope     TEXT NOT NULL,
  guardKey  TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (scope, guardKey)
);
"""


class PaperAccountStore:
    """Compatibility adapter over `PaperLedger` (simulation only)."""

    def __init__(self, store: Any) -> None:
        self._store = store
        self._db.executescript(_GUARD_SCHEMA)
        self._db.commit()
        db_path = getattr(store, "path", None)
        if db_path:
            self.ledger = PaperLedger(str(db_path))
            try:
                self.migration = migrate_legacy_paper(str(db_path), self.ledger)
            except Exception:  # noqa: BLE001 - migration must not block graph boot
                self.migration = {"accountsMigrated": 0, "fillsMigrated": 0}
        else:  # pragma: no cover - in-memory stores have no filesystem path
            self.ledger = PaperLedger()
            self.migration = {"accountsMigrated": 0, "fillsMigrated": 0}

    @property
    def _db(self):
        return self._store._db

    def _view(self, account_id: str, initial_cash: float = 100_000.0) -> dict[str, Any]:
        try:
            data = self.ledger.get_account(account_id)
        except PaperError:
            return {
                "accountId": account_id,
                "cash": float(initial_cash),
                "positions": {},
                "realizedPnl": 0.0,
                "bookValue": float(initial_cash),
                "createdAt": None,
                "updatedAt": None,
            }
        positions = {
            item["symbol"]: {
                "quantity": item["quantity"],
                "averagePrice": item["avgCost"],
            }
            for item in data["positions"]
        }
        book = float(data["cash"]) + sum(
            float(item["quantity"]) * float(item["avgCost"])
            for item in data["positions"]
        )
        return {
            "accountId": data["accountId"],
            "cash": float(data["cash"]),
            "positions": positions,
            "realizedPnl": float(data["realizedPnl"]),
            "bookValue": book,
            "createdAt": data["createdAt"],
            "updatedAt": data["updatedAt"],
        }

    def snapshot(self, account_id: str, *, initial_cash: float = 100_000.0) -> dict[str, Any]:
        return self._view(account_id, initial_cash)

    def apply_fill(
        self,
        account_id: str,
        *,
        symbol: str,
        side: str,
        quantity: float,
        price: float,
        commission: float = 0.0,
        initial_cash: float = 100_000.0,
        run_id: Optional[str] = None,
        node_id: Optional[str] = None,
    ) -> dict[str, Any]:
        try:
            self.ledger.get_account(account_id)
        except PaperError:
            try:
                self.ledger.create_account(
                    name=f"Graph paper {account_id}",
                    initial_cash=initial_cash,
                    account_id=account_id,
                )
            except PaperError:
                pass
        try:
            order = self.ledger.submit_order(
                account_id,
                symbol=symbol,
                side=side,
                quantity=quantity,
                order_type="market",
                price=price,
                commission=commission,
            )
        except PaperError as exc:
            raise PaperAccountError(f"{exc.code}: {exc.message}") from exc
        if order.get("status") != "filled":
            raise PaperAccountError(
                f"PAPER_FILL_REFUSED: {order.get('reason') or order.get('status')}"
            )
        view = self._view(account_id, initial_cash)
        view["runId"] = run_id
        view["nodeId"] = node_id
        return view

    def claim_guard(self, scope: str, key: str) -> bool:
        """Claim one idempotency key. False means it was already used."""
        cursor = self._db.execute(
            "INSERT OR IGNORE INTO GraphTradingGuard (scope, guardKey, createdAt)"
            " VALUES (?, ?, ?)",
            (str(scope), str(key), now_iso()),
        )
        self._db.commit()
        return int(cursor.rowcount or 0) > 0

    def release_guard(self, scope: str, key: str) -> None:
        self._db.execute(
            "DELETE FROM GraphTradingGuard WHERE scope=? AND guardKey=?",
            (str(scope), str(key)),
        )
        self._db.commit()

    def prune_guards(self, days: int = 90) -> int:
        cutoff = (
            datetime.now(timezone.utc) - timedelta(days=max(1, int(days)))
        ).isoformat()
        cursor = self._db.execute(
            "DELETE FROM GraphTradingGuard WHERE createdAt < ?", (cutoff,)
        )
        self._db.commit()
        return int(cursor.rowcount or 0)


__all__ = ["PaperAccountError", "PaperAccountStore"]
