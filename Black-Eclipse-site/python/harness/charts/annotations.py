"""Chart annotations (W22): persistent lines, zones and markers per symbol.

An annotation is keyed by `(symbol, timeframe)` and survives restarts because it
lives on the ONE `agent-memory.db` connection. Every annotation either cites a
source or is explicitly marked as opinion - a drawing without provenance is
refused, not silently accepted.

Kinds:
- `line`   - a horizontal price level (`price`);
- `zone`   - a price band (`low` < `high`);
- `marker` - a point in time (`time` + `price`) with a short label.

The store is UI-agnostic; `src/lib/charts/annotations.ts` maps records to the
ECharts markLine/markArea/markPoint options the price chart already renders.
"""

from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

ANNOTATION_KINDS = ("line", "zone", "marker")
TIMEFRAMES = ("1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M", "*")
_SYMBOL = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,23}$")
MAX_NOTE = 500
MAX_LABEL = 80
MAX_COMMENT = 1_000

_DDL = """
CREATE TABLE IF NOT EXISTS ChartAnnotation (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  kind TEXT NOT NULL,
  payloadJson TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  isOpinion INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ChartAnnotationComment (
  id TEXT PRIMARY KEY,
  annotationId TEXT NOT NULL,
  body TEXT NOT NULL,
  authorId TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  isOpinion INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL
);
"""


class AnnotationError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class AnnotationStore:
    """Persistent chart annotations on the runtime's own database."""

    def __init__(self, store: Any) -> None:
        self._store = store
        self._db.executescript(_DDL)
        self._db.commit()

    @property
    def _db(self):
        return self._store._db

    def add(
        self,
        symbol: str,
        timeframe: str,
        kind: str,
        payload: dict[str, Any],
        *,
        label: str = "",
        note: str = "",
        source: str = "",
        is_opinion: bool = False,
    ) -> dict[str, Any]:
        clean = normalize_annotation(
            symbol, timeframe, kind, payload, label=label, note=note,
            source=source, is_opinion=is_opinion,
        )
        record = {
            "id": f"ann_{uuid.uuid4().hex[:12]}",
            **clean,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }
        with self._db:
            self._db.execute(
                "INSERT INTO ChartAnnotation (id, symbol, timeframe, kind, payloadJson, label,"
                " note, source, isOpinion, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (record["id"], record["symbol"], record["timeframe"], record["kind"],
                 json.dumps(record["payload"], sort_keys=True), record["label"],
                 record["note"], record["source"], 1 if record["isOpinion"] else 0,
                 record["createdAt"]),
            )
        return record

    def list(self, symbol: str, timeframe: Optional[str] = None) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT a.*, (SELECT COUNT(*) FROM ChartAnnotationComment c WHERE c.annotationId = a.id)"
            " AS commentCount FROM ChartAnnotation a WHERE a.symbol = ? ORDER BY a.createdAt",
            (str(symbol).upper(),),
        ).fetchall()
        records = [self._row(row) for row in rows]
        if timeframe:
            records = [r for r in records if r["timeframe"] in (timeframe, "*")]
        return records

    def add_comment(
        self,
        annotation_id: str,
        body: str,
        *,
        author_id: str = "",
        source: str = "",
        is_opinion: bool = False,
    ) -> dict[str, Any]:
        """Attach a comment to an existing annotation (W22 annotation comments)."""
        row = self._db.execute(
            "SELECT id, symbol FROM ChartAnnotation WHERE id = ?", (annotation_id,),
        ).fetchone()
        if row is None:
            raise AnnotationError("ANNOTATION_NOT_FOUND", f"no annotation {annotation_id!r}")
        clean = str(body or "").strip()
        if not clean:
            raise AnnotationError("ANNOTATION_COMMENT_EMPTY", "a comment needs text")
        if len(clean) > MAX_COMMENT:
            raise AnnotationError("ANNOTATION_COMMENT_TOO_LONG", f"comments are limited to {MAX_COMMENT} characters")
        clean_source = str(source or "").strip()[:500]
        opinion = bool(is_opinion)
        if not clean_source and not opinion:
            raise AnnotationError(
                "ANNOTATION_SOURCE_REQUIRED",
                "a comment must cite a source or be marked as opinion",
            )
        comment = {
            "id": f"anc_{uuid.uuid4().hex[:12]}",
            "annotationId": annotation_id,
            "symbol": row["symbol"],
            "body": clean,
            "authorId": str(author_id or "")[:200],
            "source": clean_source,
            "isOpinion": opinion,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }
        with self._db:
            self._db.execute(
                "INSERT INTO ChartAnnotationComment (id, annotationId, body, authorId, source,"
                " isOpinion, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (comment["id"], annotation_id, clean, comment["authorId"], clean_source,
                 1 if opinion else 0, comment["createdAt"]),
            )
        return comment

    def comments(self, annotation_id: str) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM ChartAnnotationComment WHERE annotationId = ? ORDER BY createdAt",
            (annotation_id,),
        ).fetchall()
        return [
            {
                "id": row["id"],
                "annotationId": row["annotationId"],
                "body": row["body"],
                "authorId": row["authorId"],
                "source": row["source"],
                "isOpinion": bool(row["isOpinion"]),
                "createdAt": row["createdAt"],
            }
            for row in rows
        ]

    def remove(self, annotation_id: str) -> bool:
        with self._db:
            cursor = self._db.execute("DELETE FROM ChartAnnotation WHERE id = ?", (annotation_id,))
        return cursor.rowcount > 0

    @staticmethod
    def _row(row: Any) -> dict[str, Any]:
        try:
            payload = json.loads(row["payloadJson"] or "{}")
        except ValueError:
            payload = {}
        return {
            "id": row["id"],
            "symbol": row["symbol"],
            "timeframe": row["timeframe"],
            "kind": row["kind"],
            "payload": payload,
            "label": row["label"],
            "note": row["note"],
            "source": row["source"],
            "isOpinion": bool(row["isOpinion"]),
            "commentCount": int(row["commentCount"] or 0) if "commentCount" in row.keys() else 0,
            "createdAt": row["createdAt"],
        }


def normalize_annotation(
    symbol: str,
    timeframe: str,
    kind: str,
    payload: dict[str, Any],
    *,
    label: str = "",
    note: str = "",
    source: str = "",
    is_opinion: bool = False,
) -> dict[str, Any]:
    clean_symbol = str(symbol or "").strip().upper()
    if not _SYMBOL.match(clean_symbol):
        raise AnnotationError("ANNOTATION_SYMBOL_INVALID", f"invalid symbol {symbol!r}")
    clean_tf = str(timeframe or "1D").strip()
    if clean_tf not in TIMEFRAMES:
        raise AnnotationError(
            "ANNOTATION_TIMEFRAME_INVALID",
            f"timeframe must be one of {', '.join(TIMEFRAMES)}",
        )
    clean_kind = str(kind or "").strip().lower()
    if clean_kind not in ANNOTATION_KINDS:
        raise AnnotationError("ANNOTATION_KIND_INVALID", f"kind must be one of {', '.join(ANNOTATION_KINDS)}")
    if not isinstance(payload, dict):
        raise AnnotationError("ANNOTATION_PAYLOAD_INVALID", "payload must be an object")

    def number(value: Any, field: str) -> float:
        try:
            result = float(value)
        except (TypeError, ValueError):
            raise AnnotationError("ANNOTATION_PAYLOAD_INVALID", f"{clean_kind} needs a numeric {field}") from None
        return round(result, 6)

    if clean_kind == "line":
        clean_payload = {"price": number(payload.get("price"), "price")}
    elif clean_kind == "zone":
        low = number(payload.get("low"), "low")
        high = number(payload.get("high"), "high")
        if high <= low:
            raise AnnotationError("ANNOTATION_PAYLOAD_INVALID", "zone high must be above low")
        clean_payload = {"low": low, "high": high}
    else:
        time_value = payload.get("time")
        if isinstance(time_value, (int, float)):
            clean_time = str(int(time_value))
        elif isinstance(time_value, str) and time_value.strip():
            clean_time = time_value.strip()[:40]
        else:
            raise AnnotationError("ANNOTATION_PAYLOAD_INVALID", "marker needs a time")
        clean_payload = {"price": number(payload.get("price"), "price"), "time": clean_time}

    clean_source = str(source or "").strip()[:500]
    opinion = bool(is_opinion)
    if not clean_source and not opinion:
        raise AnnotationError(
            "ANNOTATION_SOURCE_REQUIRED",
            "an annotation must cite a source or be marked as opinion",
        )
    clean_label = str(label or "").strip()[:MAX_LABEL]
    clean_note = str(note or "").strip()[:MAX_NOTE]
    if not clean_label:
        if clean_kind == "line":
            clean_label = f"Level {clean_payload['price']}"
        elif clean_kind == "zone":
            clean_label = f"{clean_payload['low']} - {clean_payload['high']}"
        else:
            clean_label = str(clean_payload["time"])
    return {
        "symbol": clean_symbol,
        "timeframe": clean_tf,
        "kind": clean_kind,
        "payload": clean_payload,
        "label": clean_label,
        "note": clean_note,
        "source": clean_source,
        "isOpinion": opinion,
    }


__all__ = [
    "ANNOTATION_KINDS",
    "AnnotationError",
    "AnnotationStore",
    "MAX_COMMENT",
    "MAX_NOTE",
    "TIMEFRAMES",
    "normalize_annotation",
]
