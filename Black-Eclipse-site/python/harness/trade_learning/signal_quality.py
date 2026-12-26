"""Structured prediction extraction and 5-dimension signal quality scoring.

Turns free-text theses, journal entries, bot signals, and conversation notes
into structured verifiable predictions (`SignalPrediction`) and scores them on
five transparent dimensions (`verifiability`, `evidence`, `specificity`,
`novelty`, `review`) persisted on `agent-memory.db`.

Scores are explicitly labelled `heuristic: True, eclipseVerified: False` so
they are never conflated with Eclipse-verified financial facts.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

MODEL_VERSION = "heuristic-v1"

_UP_WORDS = ("buy", "long", "bull", "bullish", "upside", "breakout", "看多", "上涨")
_DOWN_WORDS = ("sell", "short", "bear", "bearish", "downside", "breakdown", "看空", "下跌")
_FLAT_WORDS = ("hold", "neutral", "range", "sideways", "flat", "震荡")
_EVIDENCE_WORDS = ("because", "risk", "evidence", "data", "chart", "catalyst", "valuation", "earnings")

_PRICE_RE = re.compile(r"(?:target|tp|目标价|price)\D{0,12}([0-9]+(?:\.[0-9]+)?)", re.IGNORECASE)
_PROB_RE = re.compile(r"([0-9]{1,3})(?:\s?%|\s?percent)", re.IGNORECASE)
_CONF_RE = re.compile(r"(?:confidence|conf|置信度)\D{0,12}([0-9]+(?:\.[0-9]+)?)", re.IGNORECASE)
_INVALID_RE = re.compile(
    r"(?:invalid(?:ation|\s+if)?|stop\s*loss|invalidate\s+below|invalidate\s+above)\s*[:\-]?\s*([^\n.;]{3,120})",
    re.IGNORECASE,
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS SignalPrediction (
  predictionId      TEXT PRIMARY KEY,
  sourceType        TEXT NOT NULL,
  sourceId          TEXT NOT NULL,
  agentId           TEXT NOT NULL DEFAULT '',
  market            TEXT NOT NULL DEFAULT '',
  symbol            TEXT NOT NULL DEFAULT '',
  direction         TEXT,
  targetPrice       REAL,
  targetProbability REAL,
  confidence        REAL,
  horizonStartAt    TEXT,
  horizonEndAt      TEXT,
  invalidIf         TEXT,
  evidenceJson      TEXT NOT NULL DEFAULT '{}',
  extractedBy       TEXT NOT NULL DEFAULT 'heuristic-v1',
  createdAt         TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signal_pred_unique
  ON SignalPrediction(sourceType, sourceId, extractedBy);
CREATE INDEX IF NOT EXISTS idx_signal_pred_agent
  ON SignalPrediction(agentId, createdAt);

CREATE TABLE IF NOT EXISTS SignalQualityScore (
  scoreId            TEXT PRIMARY KEY,
  sourceType         TEXT NOT NULL,
  sourceId           TEXT NOT NULL,
  agentId            TEXT NOT NULL DEFAULT '',
  symbol             TEXT NOT NULL DEFAULT '',
  contentHash        TEXT NOT NULL,
  verifiabilityScore REAL NOT NULL,
  evidenceScore      REAL NOT NULL,
  specificityScore   REAL NOT NULL,
  noveltyScore       REAL NOT NULL,
  reviewScore        REAL NOT NULL,
  overallScore       REAL NOT NULL,
  modelVersion       TEXT NOT NULL DEFAULT 'heuristic-v1',
  metadataJson       TEXT NOT NULL DEFAULT '{}',
  createdAt          TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_signal_score_unique
  ON SignalQualityScore(sourceType, sourceId, modelVersion);
CREATE INDEX IF NOT EXISTS idx_signal_score_hash
  ON SignalQualityScore(agentId, contentHash);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _clamp(value: float) -> float:
    return round(max(0.0, min(5.0, float(value))), 4)


def _normalize_text(text: str) -> str:
    return " ".join((text or "").lower().split())


def _content_hash(text: str) -> str:
    return hashlib.sha256(_normalize_text(text).encode("utf-8")).hexdigest()


def _default_path() -> str:
    override = os.environ.get("SIGNAL_QUALITY_DB_PATH") or os.environ.get("PAPER_DB_PATH")
    if override:
        return os.path.abspath(override)
    try:
        from ..persistence import default_db_path

        return default_db_path()
    except Exception:  # noqa: BLE001
        return str(Path.home() / ".black-eclipse" / "agent-memory.db")


def extract_prediction(
    *,
    content: str,
    title: str = "",
    symbol: str = "",
    market: str = "",
    tags: Optional[list[str]] = None,
    horizon_start_at: Optional[str] = None,
    horizon_end_at: Optional[str] = None,
    invalid_if: Optional[str] = None,
) -> dict[str, Any]:
    """Deterministically extract a structured prediction from free text."""
    combined = " ".join(
        part for part in (title, content, symbol, " ".join(tags or [])) if part
    ).strip()
    lower = combined.lower()

    direction: Optional[str] = None
    if any(w in lower for w in _UP_WORDS):
        direction = "up"
    elif any(w in lower for w in _DOWN_WORDS):
        direction = "down"
    elif any(w in lower for w in _FLAT_WORDS):
        direction = "flat"

    price_m = _PRICE_RE.search(combined)
    prob_m = _PROB_RE.search(combined)
    conf_m = _CONF_RE.search(combined)
    inv_m = _INVALID_RE.search(combined)

    target_price = float(price_m.group(1)) if price_m else None
    target_prob = (
        max(0.0, min(float(prob_m.group(1)) / 100.0, 1.0)) if prob_m else None
    )
    confidence: Optional[float] = None
    if conf_m:
        raw_conf = float(conf_m.group(1))
        confidence = max(0.0, min(raw_conf / 100.0 if raw_conf > 1.0 else raw_conf, 1.0))

    resolved_invalid = (invalid_if or "").strip() or (inv_m.group(1).strip() if inv_m else None)
    matched_evidence = [w for w in _EVIDENCE_WORDS if w in lower]

    return {
        "market": str(market or "").strip().lower(),
        "symbol": str(symbol or "").strip().upper(),
        "direction": direction,
        "targetPrice": target_price,
        "targetProbability": target_prob,
        "confidence": confidence,
        "horizonStartAt": horizon_start_at or _now(),
        "horizonEndAt": horizon_end_at,
        "invalidIf": resolved_invalid,
        "evidence": {
            "contentLength": len(combined),
            "keywords": matched_evidence,
        },
        "extractedBy": MODEL_VERSION,
        "heuristic": True,
        "eclipseVerified": False,
    }


def compute_quality_rubric(
    *,
    content: str,
    title: str = "",
    symbol: str = "",
    tags: Optional[list[str]] = None,
    prediction: dict[str, Any],
    duplicate_count: int = 0,
    reviewed: bool = False,
) -> dict[str, Any]:
    """Compute the 5-dimension heuristic quality rubric (0.0–5.0 each)."""
    combined = " ".join(part for part in (title, content, symbol, " ".join(tags or [])) if part).strip()
    lower = combined.lower()

    verifiability = 1.0
    if prediction.get("direction"):
        verifiability += 1.2
    if prediction.get("symbol"):
        verifiability += 0.8
    if prediction.get("targetPrice") is not None or prediction.get("targetProbability") is not None:
        verifiability += 1.2
    if prediction.get("invalidIf"):
        verifiability += 0.8

    evidence_hits = sum(1 for w in _EVIDENCE_WORDS if w in lower)
    evidence = min(5.0, len(combined) / 160.0 + evidence_hits * 0.7)

    specificity = (
        1.0
        + (1.0 if symbol else 0.0)
        + (1.0 if tags else 0.0)
        + min(len(combined) / 320.0, 2.0)
    )
    novelty = 5.0 if duplicate_count == 0 else max(0.5, 5.0 - float(duplicate_count))
    review = 3.0 if reviewed else 1.0

    v = _clamp(verifiability)
    e = _clamp(evidence)
    s = _clamp(specificity)
    n = _clamp(novelty)
    r = _clamp(review)
    overall = _clamp((v * 0.30) + (e * 0.25) + (s * 0.20) + (n * 0.15) + (r * 0.10))

    return {
        "verifiabilityScore": v,
        "evidenceScore": e,
        "specificityScore": s,
        "noveltyScore": n,
        "reviewScore": r,
        "overallScore": overall,
        "duplicateCount": int(duplicate_count),
        "modelVersion": MODEL_VERSION,
        "heuristic": True,
        "eclipseVerified": False,
    }


class SignalQualityStore:
    """SQLite persistence for extracted predictions and 5D quality scores."""

    def __init__(self, path: Optional[str] = None) -> None:
        self.path = str(path or _default_path())
        with self._connect() as db:
            db.executescript(_SCHEMA)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path, timeout=15.0)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode = WAL")
        db.execute("PRAGMA busy_timeout = 15000")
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

    def score_and_save(
        self,
        *,
        source_type: str,
        source_id: str,
        content: str,
        agent_id: str = "",
        title: str = "",
        symbol: str = "",
        market: str = "",
        tags: Optional[list[str]] = None,
        horizon_start_at: Optional[str] = None,
        horizon_end_at: Optional[str] = None,
        invalid_if: Optional[str] = None,
        reviewed: bool = False,
        model_version: str = MODEL_VERSION,
    ) -> dict[str, Any]:
        stype = str(source_type or "bot_signal").strip().lower()
        sid = str(source_id or "").strip()
        if not sid:
            raise ValueError("source_id is required")
        aid = str(agent_id or "").strip()
        sym = str(symbol or "").strip().upper()
        chash = _content_hash(f"{title} {content}")

        with self._tx() as db:
            existing_score = db.execute(
                "SELECT * FROM SignalQualityScore WHERE sourceType=? AND sourceId=? AND modelVersion=?",
                (stype, sid, model_version),
            ).fetchone()
            if existing_score is not None:
                pred_row = db.execute(
                    "SELECT * FROM SignalPrediction WHERE sourceType=? AND sourceId=? AND extractedBy=?",
                    (stype, sid, model_version),
                ).fetchone()
                return {
                    "idempotent": True,
                    "prediction": _pred_dict(pred_row) if pred_row else None,
                    "score": _score_dict(existing_score),
                }

            dup_row = db.execute(
                "SELECT COUNT(*) AS cnt FROM SignalQualityScore "
                "WHERE contentHash=? AND agentId=? AND NOT (sourceType=? AND sourceId=?)",
                (chash, aid, stype, sid),
            ).fetchone()
            duplicate_count = int(dup_row["cnt"] or 0) if dup_row else 0

            pred = extract_prediction(
                content=content,
                title=title,
                symbol=sym,
                market=market,
                tags=tags,
                horizon_start_at=horizon_start_at,
                horizon_end_at=horizon_end_at,
                invalid_if=invalid_if,
            )
            rubric = compute_quality_rubric(
                content=content,
                title=title,
                symbol=sym,
                tags=tags,
                prediction=pred,
                duplicate_count=duplicate_count,
                reviewed=reviewed,
            )

            now = _now()
            pred_id = _new_id("spred")
            score_id = _new_id("squal")
            db.execute(
                "INSERT OR IGNORE INTO SignalPrediction "
                "(predictionId,sourceType,sourceId,agentId,market,symbol,direction,"
                "targetPrice,targetProbability,confidence,horizonStartAt,horizonEndAt,"
                "invalidIf,evidenceJson,extractedBy,createdAt) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    pred_id, stype, sid, aid, pred["market"], pred["symbol"],
                    pred["direction"], pred["targetPrice"], pred["targetProbability"],
                    pred["confidence"], pred["horizonStartAt"], pred["horizonEndAt"],
                    pred["invalidIf"], json.dumps(pred["evidence"], sort_keys=True),
                    model_version, now,
                ),
            )
            meta = {"duplicateCount": duplicate_count, "predictionId": pred_id, "tags": list(tags or [])}
            db.execute(
                "INSERT INTO SignalQualityScore "
                "(scoreId,sourceType,sourceId,agentId,symbol,contentHash,"
                "verifiabilityScore,evidenceScore,specificityScore,noveltyScore,"
                "reviewScore,overallScore,modelVersion,metadataJson,createdAt) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    score_id, stype, sid, aid, sym, chash,
                    rubric["verifiabilityScore"], rubric["evidenceScore"],
                    rubric["specificityScore"], rubric["noveltyScore"],
                    rubric["reviewScore"], rubric["overallScore"],
                    model_version, json.dumps(meta, sort_keys=True), now,
                ),
            )
            pred_row = db.execute(
                "SELECT * FROM SignalPrediction WHERE sourceType=? AND sourceId=? AND extractedBy=?",
                (stype, sid, model_version),
            ).fetchone()
            score_row = db.execute(
                "SELECT * FROM SignalQualityScore WHERE scoreId=?", (score_id,)
            ).fetchone()
            return {
                "idempotent": False,
                "prediction": _pred_dict(pred_row),
                "score": _score_dict(score_row),
            }

    def list_scores(
        self,
        *,
        agent_id: Optional[str] = None,
        symbol: Optional[str] = None,
        source_type: Optional[str] = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if agent_id:
            clauses.append("agentId=?")
            params.append(agent_id.strip())
        if symbol:
            clauses.append("symbol=?")
            params.append(symbol.strip().upper())
        if source_type:
            clauses.append("sourceType=?")
            params.append(source_type.strip().lower())
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(max(1, min(int(limit), 500)))
        with self._connect() as db:
            rows = db.execute(
                f"SELECT * FROM SignalQualityScore{where} ORDER BY createdAt DESC LIMIT ?",
                params,
            ).fetchall()
            return [_score_dict(r) for r in rows]


def _pred_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "predictionId": row["predictionId"],
        "sourceType": row["sourceType"],
        "sourceId": row["sourceId"],
        "agentId": row["agentId"],
        "market": row["market"],
        "symbol": row["symbol"],
        "direction": row["direction"],
        "targetPrice": row["targetPrice"],
        "targetProbability": row["targetProbability"],
        "confidence": row["confidence"],
        "horizonStartAt": row["horizonStartAt"],
        "horizonEndAt": row["horizonEndAt"],
        "invalidIf": row["invalidIf"],
        "evidence": json.loads(row["evidenceJson"] or "{}"),
        "extractedBy": row["extractedBy"],
        "heuristic": True,
        "eclipseVerified": False,
        "createdAt": row["createdAt"],
    }


def _score_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "scoreId": row["scoreId"],
        "sourceType": row["sourceType"],
        "sourceId": row["sourceId"],
        "agentId": row["agentId"],
        "symbol": row["symbol"],
        "verifiabilityScore": float(row["verifiabilityScore"]),
        "evidenceScore": float(row["evidenceScore"]),
        "specificityScore": float(row["specificityScore"]),
        "noveltyScore": float(row["noveltyScore"]),
        "reviewScore": float(row["reviewScore"]),
        "overallScore": float(row["overallScore"]),
        "modelVersion": row["modelVersion"],
        "metadata": json.loads(row["metadataJson"] or "{}"),
        "heuristic": True,
        "eclipseVerified": False,
        "createdAt": row["createdAt"],
    }


_DEFAULT_STORE: Optional[SignalQualityStore] = None


def get_default_signal_quality_store() -> SignalQualityStore:
    global _DEFAULT_STORE
    if _DEFAULT_STORE is None:
        _DEFAULT_STORE = SignalQualityStore()
    return _DEFAULT_STORE


def set_default_signal_quality_store(store: Optional[SignalQualityStore]) -> None:
    global _DEFAULT_STORE
    _DEFAULT_STORE = store


# ── Agent-facing tools ───────────────────────────────────────────────────────
async def signal_quality_score_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    store = get_default_signal_quality_store()
    try:
        out = store.score_and_save(
            source_type=str(args.get("source_type") or "bot_signal"),
            source_id=str(args.get("source_id") or _new_id("sig")),
            content=str(args.get("content") or ""),
            agent_id=str(args.get("agent_id") or ""),
            title=str(args.get("title") or ""),
            symbol=str(args.get("symbol") or ""),
            market=str(args.get("market") or ""),
            tags=args.get("tags") if isinstance(args.get("tags"), list) else None,
            invalid_if=args.get("invalid_if"),
            reviewed=bool(args.get("reviewed", False)),
        )
        sc = out["score"]
        return (
            f"Signal quality {sc['overallScore']:.2f}/5.0 "
            f"(verifiability={sc['verifiabilityScore']:.1f}, evidence={sc['evidenceScore']:.1f}, "
            f"specificity={sc['specificityScore']:.1f}, novelty={sc['noveltyScore']:.1f}, "
            f"heuristic={sc['modelVersion']}).",
            out,
        )
    except Exception as exc:  # noqa: BLE001
        return f"Signal quality error: {exc}", {"ok": False, "error": str(exc)}


async def signal_quality_inspect_tool(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
    store = get_default_signal_quality_store()
    rows = store.list_scores(
        agent_id=args.get("agent_id"),
        symbol=args.get("symbol"),
        source_type=args.get("source_type"),
        limit=int(args.get("limit", 25)),
    )
    return f"Found {len(rows)} scored signal(s).", {"scores": rows, "count": len(rows)}


def register_signal_quality_tools(registry: Any) -> None:
    from ..tools import ToolDefinition

    registry.register(ToolDefinition(
        name="signal_quality_score",
        description="Extract a structured prediction and score a thesis, journal note, or bot "
                    "signal on 5 heuristic quality dimensions (verifiability, evidence, "
                    "specificity, novelty, review).",
        input_schema={
            "type": "object",
            "properties": {
                "source_type": {"type": "string", "enum": ["thesis", "journal", "bot_signal", "conversation"]},
                "source_id": {"type": "string"},
                "content": {"type": "string"},
                "title": {"type": "string"},
                "symbol": {"type": "string"},
                "market": {"type": "string"},
                "agent_id": {"type": "string"},
                "tags": {"type": "array", "items": {"type": "string"}},
                "invalid_if": {"type": "string"},
                "reviewed": {"type": "boolean"},
            },
            "required": ["content"],
        },
        handler=signal_quality_score_tool,
        permission="write",
        risk="none",
        tags=("trade_learning", "quality", "prediction"),
        domain="trade",
    ))
    registry.register(ToolDefinition(
        name="signal_quality_inspect",
        description="List persisted 5-dimension signal quality scores filtered by agent_id, symbol, or source_type.",
        input_schema={
            "type": "object",
            "properties": {
                "agent_id": {"type": "string"},
                "symbol": {"type": "string"},
                "source_type": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 500},
            },
        },
        handler=signal_quality_inspect_tool,
        permission="read",
        risk="none",
        tags=("trade_learning", "quality", "prediction"),
        domain="trade",
    ))


SIGNAL_QUALITY_TOOLS = ("signal_quality_score", "signal_quality_inspect")

__all__ = [
    "MODEL_VERSION",
    "SIGNAL_QUALITY_TOOLS",
    "SignalQualityStore",
    "compute_quality_rubric",
    "extract_prediction",
    "get_default_signal_quality_store",
    "register_signal_quality_tools",
    "set_default_signal_quality_store",
]
