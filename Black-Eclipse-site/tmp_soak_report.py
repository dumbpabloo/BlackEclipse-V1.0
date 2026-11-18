"""Authoritative soak report: coverage, decisions, ledger and duplicates."""

import json
import os
import sqlite3
from collections import Counter, defaultdict

DB = os.path.join(".black-eclipse", "soak-iso", "agent-memory.db")
BOT = "auto_87fb48d33d6741f58e33"
START = "2026-11-18T03:02:00Z"

db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=10)
db.row_factory = sqlite3.Row

rows = db.execute(
    "SELECT id, startedAt, state, decision FROM AutomationExecution "
    "WHERE automationId=? AND startedAt>=? ORDER BY startedAt",
    (BOT, START),
).fetchall()

codes: Counter[str] = Counter()
minutes: defaultdict[str, int] = defaultdict(int)
order_ids = set()
filled = 0
for row in rows:
    decision = json.loads(row["decision"] or "{}")
    codes[decision.get("code") or decision.get("outcome") or "none"] += 1
    minutes[row["startedAt"][:16]] += 1
    if decision.get("orderId"):
        filled += 1
        order_ids.add(decision["orderId"])

dupe_minutes = {k: v for k, v in minutes.items() if v > 1}
ledger = db.execute(
    "SELECT COUNT(*) FROM BrokerOrder WHERE createdAt>=?", (START,)
).fetchone()[0]
first = rows[0]["startedAt"] if rows else "-"
last = rows[-1]["startedAt"] if rows else "-"
print("window   ", first, "->", last)
print("fires    ", len(rows), "| distinct minutes", len(minutes), "| duplicate minutes", len(dupe_minutes))
print("filled   ", filled, "| distinct orderIds", len(order_ids))
print("ledger   ", ledger, "new row(s)")
print("codes    ", json.dumps(dict(codes), sort_keys=True))
