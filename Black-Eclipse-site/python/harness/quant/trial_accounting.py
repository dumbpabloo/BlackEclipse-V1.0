"""Automatic trial accounting and hard DSR/PBO promotion gating.

In an agentic quant harness, an LLM can run dozens of parameter sweeps in a
single session and cherry-pick the best Sharpe ("p-hacking at machine speed").
This module records every backtest/sweep trial against a ``hypothesis_id`` in an
append-only SQLite ledger and evaluates Deflated Sharpe Ratio (DSR) and
Probability of Backtest Overfitting (PBO) using the *actual logged trial count*.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

from .errors import QuantError
from .multiple_testing import deflated_sharpe
from .store import QuantStore

DEFAULT_MIN_DSR = 0.95
DEFAULT_MAX_PBO = 0.50

_SCHEMA = """
CREATE TABLE IF NOT EXISTS QuantHypothesisTrial (
  id TEXT PRIMARY KEY,
  hypothesisId TEXT NOT NULL,
  strategyId TEXT,
  version TEXT,
  experimentId TEXT,
  sharpe REAL NOT NULL,
  dsr REAL,
  pbo REAL,
  metaJson TEXT,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qht_hyp ON QuantHypothesisTrial(hypothesisId, createdAt);
"""


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class PromotionGateError(QuantError):
    code = "PROMOTION_GATE_FAILED"


class TrialLedger:
    """Append-only trial counter per hypothesis on the ONE QuantStore DB."""

    def __init__(self, store: QuantStore) -> None:
        self.store = store
        self._db = store._db
        self._db.executescript(_SCHEMA)
        self._db.commit()

    def record_trial(
        self,
        hypothesis_id: str,
        *,
        sharpe: float,
        strategy_id: Optional[str] = None,
        version: Optional[str] = None,
        experiment_id: Optional[str] = None,
        dsr: Optional[float] = None,
        pbo: Optional[float] = None,
        meta: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        hid = str(hypothesis_id or "").strip()
        if not hid:
            raise ValueError("hypothesis_id is required to record a trial")
        trial_id = f"trl_{uuid.uuid4().hex[:12]}"
        created_at = _now()
        self._db.execute(
            "INSERT INTO QuantHypothesisTrial "
            "(id,hypothesisId,strategyId,version,experimentId,sharpe,dsr,pbo,metaJson,createdAt) "
            "VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                trial_id,
                hid,
                strategy_id,
                version,
                experiment_id,
                float(sharpe),
                float(dsr) if dsr is not None else None,
                float(pbo) if pbo is not None else None,
                json.dumps(meta or {}, sort_keys=True, default=str),
                created_at,
            ),
        )
        self._db.commit()
        return {
            "id": trial_id,
            "hypothesisId": hid,
            "strategyId": strategy_id,
            "version": version,
            "experimentId": experiment_id,
            "sharpe": float(sharpe),
            "dsr": float(dsr) if dsr is not None else None,
            "pbo": float(pbo) if pbo is not None else None,
            "createdAt": created_at,
        }

    def list_trials(self, hypothesis_id: str) -> list[dict[str, Any]]:
        rows = self._db.execute(
            "SELECT * FROM QuantHypothesisTrial WHERE hypothesisId=? ORDER BY createdAt ASC",
            (str(hypothesis_id),),
        ).fetchall()
        return [
            {
                "id": r["id"],
                "hypothesisId": r["hypothesisId"],
                "strategyId": r["strategyId"],
                "version": r["version"],
                "experimentId": r["experimentId"],
                "sharpe": float(r["sharpe"]),
                "dsr": float(r["dsr"]) if r["dsr"] is not None else None,
                "pbo": float(r["pbo"]) if r["pbo"] is not None else None,
                "meta": json.loads(r["metaJson"] or "{}"),
                "createdAt": r["createdAt"],
            }
            for r in rows
        ]

    def trial_count(self, hypothesis_id: str) -> int:
        row = self._db.execute(
            "SELECT COUNT(*) AS n FROM QuantHypothesisTrial WHERE hypothesisId=?",
            (str(hypothesis_id),),
        ).fetchone()
        return int(row["n"]) if row is not None else 0

    def trial_sharpes(self, hypothesis_id: str) -> list[float]:
        rows = self._db.execute(
            "SELECT sharpe FROM QuantHypothesisTrial WHERE hypothesisId=? ORDER BY createdAt ASC",
            (str(hypothesis_id),),
        ).fetchall()
        return [float(r["sharpe"]) for r in rows]


def evaluate_promotion_gate(
    returns: Sequence[float],
    *,
    trial_sharpes: Optional[Sequence[float]] = None,
    pbo_value: Optional[float] = None,
    min_dsr: float = DEFAULT_MIN_DSR,
    max_pbo: float = DEFAULT_MAX_PBO,
) -> dict[str, Any]:
    """Evaluate hard DSR and PBO promotion thresholds from real trial history."""
    reasons: list[str] = []
    sharpes = [float(x) for x in (trial_sharpes or ())]
    dsr_result = deflated_sharpe(list(returns), trial_sharpes=sharpes if len(sharpes) >= 2 else None)

    dsr_val: Optional[float] = None
    if not dsr_result.get("available"):
        reasons.append(f"DSR unavailable: {dsr_result.get('reason', 'insufficient trials')}")
    else:
        raw_dsr = dsr_result.get("deflatedSharpeRatio")
        if raw_dsr is None:
            raw_dsr = dsr_result.get("dsr")
        dsr_val = float(raw_dsr)
        if dsr_val < float(min_dsr):
            reasons.append(f"DSR {dsr_val:.4f} < required {min_dsr:.2f} (trials={len(sharpes)})")

    pbo_num: Optional[float] = None
    if pbo_value is None:
        reasons.append("PBO is required for promotion")
    else:
        pbo_num = float(pbo_value)
        if pbo_num > float(max_pbo):
            reasons.append(f"PBO {pbo_num:.4f} > allowed {max_pbo:.2f}")

    return {
        "passed": len(reasons) == 0,
        "reasons": reasons,
        "trialCount": len(sharpes),
        "dsr": dsr_val,
        "dsrDetail": dsr_result,
        "pbo": pbo_num,
        "thresholds": {"minDsr": float(min_dsr), "maxPbo": float(max_pbo)},
    }


__all__ = [
    "DEFAULT_MAX_PBO",
    "DEFAULT_MIN_DSR",
    "PromotionGateError",
    "TrialLedger",
    "evaluate_promotion_gate",
]
