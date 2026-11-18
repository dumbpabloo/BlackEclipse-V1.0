import json
import os
import sqlite3

DB = os.path.join(".black-eclipse", "soak-iso", "agent-memory.db")
BOT = "auto_87fb48d33d6741f58e33"
START = "2026-11-18T03:02:00Z"

db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=10)
db.row_factory = sqlite3.Row
rows = db.execute(
    "SELECT startedAt,state,decision FROM AutomationExecution "
    "WHERE automationId=? AND startedAt>=? ORDER BY startedAt",
    (BOT, START),
).fetchall()
codes: dict[str, int] = {}
for row in rows:
    decision = json.loads(row["decision"] or "{}")
    key = decision.get("code") or decision.get("outcome") or "none"
    codes[key] = codes.get(key, 0) + 1
ledger = db.execute(
    "SELECT COUNT(*) FROM BrokerOrder WHERE createdAt>=?", (START,)
).fetchone()[0]
last = rows[-1] if rows else None
last_code = "-"
if last:
    last_code = (json.loads(last["decision"] or "{}").get("code") or "ok")
print(
    f"iso fires={len(rows)} ledger={ledger} "
    f"last={last['startedAt'] if last else '-'} {last_code} {json.dumps(codes)}"
)
