"""One-way migration of the legacy Graph Studio paper book into PaperLedger.

`graph_runtime/paper_store.py` is now a compatibility adapter over `PaperLedger`.
This module reads the old `GraphPaperAccount` / `GraphPaperFill` rows directly
from the same SQLite database and replays them into the new ledger, preserving
account ids. It is idempotent: an account already present in the new ledger is
skipped, so a restart cannot double-import fills.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .store import PaperError, PaperLedger


def _tables(db: sqlite3.Connection) -> set[str]:
    return {
        row[0]
        for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }


def migrate_legacy_paper(
    db_path: str, ledger: Optional[PaperLedger] = None,
) -> dict[str, Any]:
    """Replay legacy GraphPaper rows into `ledger`; returns a migration report."""
    target = ledger or PaperLedger(db_path)
    report: dict[str, Any] = {
        "accountsMigrated": 0,
        "fillsMigrated": 0,
        "accountsSkipped": 0,
        "accounts": [],
        "mode": "paper",
        "simulation": True,
    }
    db = sqlite3.connect(db_path, timeout=15.0)
    db.row_factory = sqlite3.Row
    try:
        tables = _tables(db)
        if "GraphPaperAccount" not in tables or "GraphPaperFill" not in tables:
            return report
        accounts = db.execute(
            "SELECT * FROM GraphPaperAccount ORDER BY createdAt"
        ).fetchall()
        for row in accounts:
            account_id = str(row["accountId"])
            try:
                target.get_account(account_id)
                report["accountsSkipped"] += 1
                continue
            except PaperError:
                pass
            fills = db.execute(
                "SELECT * FROM GraphPaperFill WHERE accountId=? "
                "ORDER BY createdAt, id",
                (account_id,),
            ).fetchall()
            # Reconstruct the opening cash from the legacy ending cash and the
            # signed cash flow of every historical fill.
            flow = 0.0
            for fill in fills:
                notional = float(fill["notional"])
                fee = float(fill["commission"] or 0.0)
                flow += -notional - fee if str(fill["side"]) == "buy" else notional - fee
            initial = max(0.00000001, float(row["cash"]) - flow)
            target.create_account(
                name=f"Legacy {account_id}",
                initial_cash=initial,
                base_currency="USD",
                account_id=account_id,
            )
            migrated = 0
            for fill in fills:
                try:
                    target.submit_order(
                        account_id,
                        symbol=str(fill["symbol"]),
                        side=str(fill["side"]),
                        quantity=float(fill["quantity"]),
                        order_type="market",
                        price=float(fill["price"]),
                        commission=float(fill["commission"] or 0.0),
                    )
                    migrated += 1
                except PaperError:
                    # A fill that cannot be replayed (e.g. insufficient legacy
                    # cash) is reported by omission, never silently invented.
                    continue
            report["accountsMigrated"] += 1
            report["fillsMigrated"] += migrated
            report["accounts"].append(
                {"accountId": account_id, "fills": migrated, "totalFills": len(fills)}
            )
    finally:
        db.close()
    return report


__all__ = ["migrate_legacy_paper"]
