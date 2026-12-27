"""Model Runtime persistence — its OWN domain, separate from the financial JDdS.

This module owns the `ModelRequest` and `ModelHealth` tables on the harness's
`agent-memory.db` connection. It is standalone (not mixed into
`persistence.py`) so that ratcheted module needs no edit and the model layer's
storage is discoverable in one place.

Nothing here stores prompts, tool output or credentials. Pricing that was
unknown is stored as NULL, never 0, so the UI renders the honest "unknown" state.
"""

from __future__ import annotations

import datetime as _dt
import json
from typing import Any, Optional

MODEL_RUNTIME_SCHEMA = """
-- Model Runtime persistence (provider-agnostic model layer). This is the model
-- runtime's OWN domain, deliberately separate from the financial JDdS vault. One
-- bounded row per model request: routing decision, normalized usage and cost.
-- Pricing that was unknown is stored as NULL (never 0), so the UI renders the
-- honest "cost unknown" state. `decision` is a bounded, already-redacted JSON
-- trace: no credentials, no prompts, no provider payloads.
CREATE TABLE IF NOT EXISTS ModelRequest (
  id            TEXT PRIMARY KEY,
  runId         TEXT,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  task          TEXT,
  fallback      INTEGER NOT NULL DEFAULT 0,
  success       INTEGER NOT NULL,
  errorClass    TEXT,
  retries       INTEGER NOT NULL DEFAULT 0,
  inputTokens   INTEGER NOT NULL DEFAULT 0,
  outputTokens  INTEGER NOT NULL DEFAULT 0,
  cachedTokens  INTEGER NOT NULL DEFAULT 0,
  totalTokens   INTEGER NOT NULL DEFAULT 0,
  tokensEstimated INTEGER NOT NULL DEFAULT 0,
  latencyMs     REAL NOT NULL DEFAULT 0,
  ttftMs        REAL,
  costTotal     REAL,
  costCurrency  TEXT,
  costKind      TEXT,
  costEstimated INTEGER NOT NULL DEFAULT 0,
  decision      TEXT,
  createdAt     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_request_run   ON ModelRequest(runId);
CREATE INDEX IF NOT EXISTS idx_model_request_model ON ModelRequest(provider, model);
CREATE INDEX IF NOT EXISTS idx_model_request_created ON ModelRequest(createdAt);

-- Rolling per-provider/model health aggregate, upserted from usage records. A
-- bounded counter (not a time series) so the store never grows without limit:
-- sample count + success/failure counts + last-known latency.
CREATE TABLE IF NOT EXISTS ModelHealth (
  key          TEXT PRIMARY KEY,
  samples      INTEGER NOT NULL DEFAULT 0,
  successes    INTEGER NOT NULL DEFAULT 0,
  failures     INTEGER NOT NULL DEFAULT 0,
  lastLatencyMs REAL,
  lastSeenAt   TEXT NOT NULL
);
"""


class ModelRuntimeStore:
    """Owns the model-runtime tables on the harness's `agent-memory.db`.

    A thin adapter over an existing `AgentMemoryStore`'s connection: it applies
    its own idempotent DDL on construction (so the ratcheted `persistence.py`
    needs no edit) and exposes the two write seams the runtime's `UsageStore`
    sink needs. Kept duck-typed — only `_db` is required from the host store.
    """

    def __init__(self, store: Any) -> None:
        self._host = store
        self._db = getattr(store, "_db", None)
        if self._db is None:  # pragma: no cover - defensive
            raise TypeError("ModelRuntimeStore requires a store exposing `_db`")
        self._db.executescript(MODEL_RUNTIME_SCHEMA)
        self._db.commit()

    def record_model_request(self, record: dict[str, Any]) -> None:
        """Persist one model request row (usage/cost/routing decision)."""
        from ..persistence import now_iso, new_id

        cost = record.get("cost") or {}
        decision = record.get("decision")
        self._db.execute(
            """INSERT INTO ModelRequest
               (id, runId, provider, model, task, fallback, success, errorClass, retries,
                inputTokens, outputTokens, cachedTokens, totalTokens, tokensEstimated,
                latencyMs, ttftMs, costTotal, costCurrency, costKind, costEstimated,
                decision, createdAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                record.get("requestId") or new_id("mreq"),
                record.get("runId"),
                record.get("provider") or "unknown",
                record.get("model") or "unknown",
                record.get("task"),
                1 if record.get("fallback") else 0,
                1 if record.get("success") else 0,
                record.get("errorClass"),
                int(record.get("retries") or 0),
                int(record.get("inputTokens") or 0),
                int(record.get("outputTokens") or 0),
                int(record.get("cachedTokens") or 0),
                int(record.get("totalTokens") or 0),
                1 if record.get("tokensEstimated") else 0,
                float(record.get("latencyMs") or 0.0),
                record.get("ttftMs"),
                cost.get("totalCost"),
                cost.get("currency"),
                cost.get("kind"),
                1 if cost.get("estimated") else 0,
                json.dumps(decision) if decision else None,
                now_iso(),
            ),
        )
        self._db.commit()

    def upsert_model_health(self, record: dict[str, Any]) -> None:
        """Upsert the rolling health counter for a provider/model key."""
        from ..persistence import now_iso

        key = f"{record.get('provider') or 'unknown'}/{record.get('model') or 'unknown'}"
        success = 1 if record.get("success") else 0
        self._db.execute(
            """INSERT INTO ModelHealth
               (key, samples, successes, failures, lastLatencyMs, lastSeenAt)
               VALUES (?, 1, ?, ?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET
                 samples = samples + 1,
                 successes = successes + ?,
                 failures = failures + ?,
                 lastLatencyMs = excluded.lastLatencyMs,
                 lastSeenAt = excluded.lastSeenAt""",
            (
                key, success, 0 if success else 1, record.get("latencyMs"), now_iso(),
                success, 0 if success else 1,
            ),
        )
        self._db.commit()

    def list_model_requests(self, limit: int = 50) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 500))
        rows = self._db.execute(
            "SELECT * FROM ModelRequest ORDER BY createdAt DESC LIMIT ?", (limit,)
        ).fetchall()
        out: list[dict[str, Any]] = []
        for row in rows:
            item = dict(row)
            if item.get("decision"):
                try:
                    item["decision"] = json.loads(item["decision"])
                except (TypeError, ValueError):
                    item["decision"] = None
            out.append(item)
        return out

    def model_health_summary(self) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ModelHealth ORDER BY samples DESC"
        ).fetchall()
        return [dict(r) for r in rows]

    # ── Usage analytics (charts) ────────────────────────────────────────────
    # Aggregated from the persisted ModelRequest ledger so the Usage view can
    # chart history across runtime restarts. Unknown cost stays NULL/None (never
    # 0) and is surfaced as `unpricedRequests` so the UI can say "not priced".
    def usage_analytics(self, days: int = 30) -> dict[str, Any]:
        days = max(1, min(int(days), 365))
        now = _dt.datetime.now(_dt.timezone.utc)
        since_dt = now - _dt.timedelta(days=days)
        since = since_dt.strftime("%Y-%m-%dT%H:%M:%S") + ".000Z"

        totals = self._db.execute(
            """SELECT
                 COUNT(*)                                   AS requests,
                 COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) AS successful,
                 COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed,
                 COALESCE(SUM(inputTokens), 0)              AS inputTokens,
                 COALESCE(SUM(outputTokens), 0)             AS outputTokens,
                 COALESCE(SUM(cachedTokens), 0)             AS cachedTokens,
                 COALESCE(SUM(totalTokens), 0)              AS totalTokens,
                 COALESCE(SUM(CASE WHEN costTotal IS NOT NULL THEN 1 ELSE 0 END), 0) AS pricedRequests,
                 COALESCE(SUM(CASE WHEN costTotal IS NULL THEN 1 ELSE 0 END), 0)     AS unpricedRequests,
                 COALESCE(SUM(costTotal), 0)                AS costTotal,
                 COALESCE(SUM(CASE WHEN tokensEstimated = 1 THEN 1 ELSE 0 END), 0) AS estimatedTokensRequests,
                 COALESCE(SUM(CASE WHEN fallback = 1 THEN 1 ELSE 0 END), 0) AS fallbacks,
                 COALESCE(SUM(retries), 0)                  AS retries,
                 AVG(CASE WHEN latencyMs > 0 THEN latencyMs END) AS avgLatencyMs,
                 MIN(createdAt)                             AS firstRequestAt,
                 MAX(createdAt)                             AS lastRequestAt
               FROM ModelRequest WHERE createdAt >= ?""",
            (since,),
        ).fetchone()

        latencies = [
            float(r["latencyMs"])
            for r in self._db.execute(
                "SELECT latencyMs FROM ModelRequest WHERE createdAt >= ? AND latencyMs > 0",
                (since,),
            ).fetchall()
        ]

        by_day_rows = self._db.execute(
            """SELECT substr(createdAt, 1, 10) AS date,
                      COUNT(*) AS requests,
                      COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) AS successful,
                      COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed,
                      COALESCE(SUM(inputTokens), 0)  AS inputTokens,
                      COALESCE(SUM(outputTokens), 0) AS outputTokens,
                      COALESCE(SUM(cachedTokens), 0) AS cachedTokens,
                      COALESCE(SUM(totalTokens), 0)  AS totalTokens,
                      SUM(costTotal) AS costTotal,
                      COALESCE(SUM(CASE WHEN costTotal IS NULL THEN 1 ELSE 0 END), 0) AS unpricedRequests,
                      AVG(CASE WHEN latencyMs > 0 THEN latencyMs END) AS avgLatencyMs
               FROM ModelRequest WHERE createdAt >= ?
               GROUP BY date ORDER BY date ASC""",
            (since,),
        ).fetchall()

        def group_rows(column: str, label: str) -> list[dict[str, Any]]:
            rows = self._db.execute(
                f"""SELECT COALESCE({column}, 'untagged') AS {label},
                          COUNT(*) AS requests,
                          COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) AS successful,
                          COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed,
                          COALESCE(SUM(inputTokens), 0)  AS inputTokens,
                          COALESCE(SUM(outputTokens), 0) AS outputTokens,
                          COALESCE(SUM(cachedTokens), 0) AS cachedTokens,
                          COALESCE(SUM(totalTokens), 0)  AS totalTokens,
                          COALESCE(SUM(CASE WHEN costTotal IS NOT NULL THEN 1 ELSE 0 END), 0) AS pricedRequests,
                          COALESCE(SUM(CASE WHEN costTotal IS NULL THEN 1 ELSE 0 END), 0) AS unpricedRequests,
                          COALESCE(SUM(costTotal), 0) AS costTotal,
                          AVG(CASE WHEN latencyMs > 0 THEN latencyMs END) AS avgLatencyMs,
                          MAX(createdAt) AS lastSeenAt
                   FROM ModelRequest WHERE createdAt >= ?
                   GROUP BY {column}
                   ORDER BY totalTokens DESC, requests DESC""",
                (since,),
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                item = dict(r)
                priced = int(item.get("pricedRequests") or 0)
                item["costTotal"] = round(float(item["costTotal"]), 6) if priced else None
                out.append(item)
            return out

        model_rows = self._db.execute(
            """SELECT COALESCE(provider, 'unknown') AS provider,
                      COALESCE(model, 'unknown') AS model,
                      COUNT(*) AS requests,
                      COALESCE(SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END), 0) AS successful,
                      COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed,
                      COALESCE(SUM(inputTokens), 0)  AS inputTokens,
                      COALESCE(SUM(outputTokens), 0) AS outputTokens,
                      COALESCE(SUM(cachedTokens), 0) AS cachedTokens,
                      COALESCE(SUM(totalTokens), 0)  AS totalTokens,
                      COALESCE(SUM(CASE WHEN costTotal IS NOT NULL THEN 1 ELSE 0 END), 0) AS pricedRequests,
                      COALESCE(SUM(CASE WHEN costTotal IS NULL THEN 1 ELSE 0 END), 0) AS unpricedRequests,
                      COALESCE(SUM(costTotal), 0) AS costTotal,
                      AVG(CASE WHEN latencyMs > 0 THEN latencyMs END) AS avgLatencyMs,
                      MAX(createdAt) AS lastSeenAt
               FROM ModelRequest WHERE createdAt >= ?
               GROUP BY provider, model
               ORDER BY totalTokens DESC, requests DESC""",
            (since,),
        ).fetchall()
        by_model: list[dict[str, Any]] = []
        for r in model_rows:
            item = dict(r)
            priced = int(item.get("pricedRequests") or 0)
            item["costTotal"] = round(float(item["costTotal"]), 6) if priced else None
            by_model.append(item)

        # Provider rollup via the same SQL aggregation so latency averages stay
        # exact (weighted by measured requests, not by total requests).
        by_provider = group_rows("provider", "provider")
        by_task = group_rows("task", "task")

        hour_rows = self._db.execute(
            """SELECT CAST(substr(createdAt, 12, 2) AS INTEGER) AS hour,
                      COUNT(*) AS requests,
                      COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failed,
                      COALESCE(SUM(inputTokens), 0)  AS inputTokens,
                      COALESCE(SUM(outputTokens), 0) AS outputTokens,
                      COALESCE(SUM(cachedTokens), 0) AS cachedTokens,
                      COALESCE(SUM(totalTokens), 0)  AS totalTokens,
                      AVG(CASE WHEN latencyMs > 0 THEN latencyMs END) AS avgLatencyMs
               FROM ModelRequest WHERE createdAt >= ?
               GROUP BY hour ORDER BY hour ASC""",
            (since,),
        ).fetchall()
        hour_map = {int(r["hour"]): r for r in hour_rows if r["hour"] is not None}
        by_hour = []
        for h in range(24):
            r = hour_map.get(h)
            by_hour.append(
                {
                    "hour": h,
                    "requests": int(r["requests"]) if r else 0,
                    "failed": int(r["failed"]) if r else 0,
                    "inputTokens": int(r["inputTokens"]) if r else 0,
                    "outputTokens": int(r["outputTokens"]) if r else 0,
                    "cachedTokens": int(r["cachedTokens"]) if r else 0,
                    "totalTokens": int(r["totalTokens"]) if r else 0,
                    "avgLatencyMs": round(float(r["avgLatencyMs"]), 2)
                    if r and r["avgLatencyMs"] is not None else None,
                }
            )

        bucket_defs = [
            ("<1s", "latencyMs < 1000"),
            ("1-3s", "latencyMs >= 1000 AND latencyMs < 3000"),
            ("3-10s", "latencyMs >= 3000 AND latencyMs < 10000"),
            ("10-30s", "latencyMs >= 10000 AND latencyMs < 30000"),
            (">30s", "latencyMs >= 30000"),
        ]
        bucket_cols = ", ".join(
            f"COALESCE(SUM(CASE WHEN {cond} THEN 1 ELSE 0 END), 0) AS b{i}"
            for i, (_, cond) in enumerate(bucket_defs)
        )
        bucket_row = self._db.execute(
            f"SELECT {bucket_cols} FROM ModelRequest WHERE createdAt >= ? AND latencyMs > 0",
            (since,),
        ).fetchone()
        latency_buckets = [
            {"label": label, "count": int(bucket_row[f"b{i}"])}
            for i, (label, _) in enumerate(bucket_defs)
        ]

        error_rows = self._db.execute(
            """SELECT COALESCE(errorClass, 'unknown') AS errorClass, COUNT(*) AS count
               FROM ModelRequest WHERE createdAt >= ? AND success = 0
               GROUP BY errorClass ORDER BY count DESC LIMIT 10""",
            (since,),
        ).fetchall()

        # Continuous day axis: a missing day is 0 activity, not a shorter axis.
        day_rollup = {r["date"]: r for r in by_day_rows}
        start_date = since_dt.date()
        end_date = now.date()
        by_day: list[dict[str, Any]] = []
        cursor = start_date
        while cursor <= end_date:
            key = cursor.isoformat()
            r = day_rollup.get(key)
            priced = r is not None and r["costTotal"] is not None
            by_day.append(
                {
                    "date": key,
                    "requests": int(r["requests"]) if r else 0,
                    "successful": int(r["successful"]) if r else 0,
                    "failed": int(r["failed"]) if r else 0,
                    "inputTokens": int(r["inputTokens"]) if r else 0,
                    "outputTokens": int(r["outputTokens"]) if r else 0,
                    "cachedTokens": int(r["cachedTokens"]) if r else 0,
                    "totalTokens": int(r["totalTokens"]) if r else 0,
                    "costTotal": round(float(r["costTotal"]), 6) if priced else None,
                    "unpricedRequests": int(r["unpricedRequests"]) if r else 0,
                    "avgLatencyMs": round(float(r["avgLatencyMs"]), 2)
                    if r and r["avgLatencyMs"] is not None else None,
                }
            )
            cursor += _dt.timedelta(days=1)

        def percentile(values: list[float], q: float) -> Optional[float]:
            if not values:
                return None
            ordered = sorted(values)
            index = max(0, min(len(ordered) - 1, int(round(q * (len(ordered) - 1)))))
            return round(ordered[index], 2)

        priced_requests = int(totals["pricedRequests"] or 0)
        return {
            "windowDays": days,
            "since": since,
            "totals": {
                "requests": int(totals["requests"] or 0),
                "successful": int(totals["successful"] or 0),
                "failed": int(totals["failed"] or 0),
                "inputTokens": int(totals["inputTokens"] or 0),
                "outputTokens": int(totals["outputTokens"] or 0),
                "cachedTokens": int(totals["cachedTokens"] or 0),
                "totalTokens": int(totals["totalTokens"] or 0),
                "pricedRequests": priced_requests,
                "unpricedRequests": int(totals["unpricedRequests"] or 0),
                "costTotal": round(float(totals["costTotal"]), 6) if priced_requests else None,
                "tokensEstimatedRequests": int(totals["estimatedTokensRequests"] or 0),
                "fallbacks": int(totals["fallbacks"] or 0),
                "retries": int(totals["retries"] or 0),
                "avgLatencyMs": round(float(totals["avgLatencyMs"]), 2)
                if totals["avgLatencyMs"] is not None else None,
                "p50LatencyMs": percentile(latencies, 0.50),
                "p95LatencyMs": percentile(latencies, 0.95),
                "firstRequestAt": totals["firstRequestAt"],
                "lastRequestAt": totals["lastRequestAt"],
            },
            "byDay": by_day,
            "byModel": by_model,
            "byProvider": by_provider,
            "byTask": by_task,
            "byHour": by_hour,
            "latencyBuckets": latency_buckets,
            "errors": [dict(r) for r in error_rows],
        }


__all__ = ["MODEL_RUNTIME_SCHEMA", "ModelRuntimeStore"]


