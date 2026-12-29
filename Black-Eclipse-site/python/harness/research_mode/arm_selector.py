"""Overfitting-aware contextual bandit for alternating Factor/Model/Ensemble R&D.

Inspired by RD-Agent(Q)'s `LinearThompsonTwoArm`, adapted to Black Eclipse's
strict verification & overfitting invariants:
  * Context vector is built strictly from verified metrics (`UNAVAILABLE` fields
    are masked to 0.0 and listed in `missingFields` — never fabricated).
  * Failed rigor gates (look-ahead, low DSR, high PBO) yield 0.0 reward so the
    bandit learns which arm produces surviving out-of-sample edge.
  * The 3rd `ensemble` arm unlocks only once >= 2 validated parent lineages exist.
  * State is pure JSON (`to_dict`/`from_dict`) persisted on `ResearchSession`
    metadata in `agent-memory.db` — zero pickle.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping, Optional, Sequence

import numpy as np

BANDIT_ARMS: tuple[str, ...] = ("factor", "model", "ensemble")
CONTEXT_FIELDS: tuple[str, ...] = (
    "ic",
    "icir",
    "netSharpe",
    "dsr",
    "negMaxDrawdown",
    "negTurnover",
    "oosRetention",
    "negPbo",
)
DEFAULT_REWARD_WEIGHTS: tuple[float, ...] = (0.12, 0.10, 0.25, 0.18, 0.10, 0.08, 0.10, 0.07)


@dataclass(frozen=True)
class ContextExtraction:
    vector: np.ndarray
    missingFields: tuple[str, ...]


def _finite_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def extract_context_vector(metrics: Mapping[str, Any]) -> ContextExtraction:
    """Build the 8D context vector from verified metrics; record missing fields honestly."""
    raw_map: dict[str, Optional[float]] = {
        "ic": _finite_float(metrics.get("testIC", metrics.get("ic"))),
        "icir": _finite_float(metrics.get("icir")),
        "netSharpe": _finite_float(metrics.get("netSharpe", metrics.get("sharpe"))),
        "dsr": _finite_float(metrics.get("dsr")),
        "negMaxDrawdown": (
            -abs(v) if (v := _finite_float(metrics.get("maxDrawdown"))) is not None else None
        ),
        "negTurnover": (
            -abs(v) if (v := _finite_float(metrics.get("averageTurnover", metrics.get("turnover")))) is not None else None
        ),
        "oosRetention": (
            1.0 - abs(v) if (v := _finite_float(metrics.get("oosDecay"))) is not None else _finite_float(metrics.get("oosRetention"))
        ),
        "negPbo": (-abs(v) if (v := _finite_float(metrics.get("pbo"))) is not None else None),
    }
    vec = np.zeros(len(CONTEXT_FIELDS), dtype=float)
    missing: list[str] = []
    for idx, name in enumerate(CONTEXT_FIELDS):
        val = raw_map[name]
        if val is None:
            missing.append(name)
        else:
            vec[idx] = val
    return ContextExtraction(vector=vec, missingFields=tuple(missing))


def compute_reward(
    metrics: Mapping[str, Any],
    *,
    rigor_passed: bool = True,
    weights: Sequence[float] = DEFAULT_REWARD_WEIGHTS,
) -> float:
    """Risk- & overfitting-adjusted reward in [-1, 1]; failed rigor yields 0.0."""
    if not rigor_passed:
        return 0.0
    ctx = extract_context_vector(metrics)
    if len(ctx.missingFields) == len(CONTEXT_FIELDS):
        return 0.0
    w = np.asarray(weights, dtype=float)
    return float(math.tanh(float(np.dot(w, ctx.vector))))


class QuantArmBandit:
    """Linear Thompson Sampling bandit over `factor`, `model`, and `ensemble` arms."""

    def __init__(
        self,
        *,
        dim: int = len(CONTEXT_FIELDS),
        prior_var: float = 10.0,
        noise_var: float = 0.5,
        weights: Sequence[float] = DEFAULT_REWARD_WEIGHTS,
        seed: Optional[int] = None,
    ) -> None:
        self.dim = int(dim)
        self.prior_var = float(prior_var)
        self.noise_var = float(noise_var)
        self.weights = tuple(float(x) for x in weights)
        self._rng = np.random.default_rng(seed)
        self.mean: dict[str, np.ndarray] = {arm: np.zeros(self.dim, dtype=float) for arm in BANDIT_ARMS}
        self.precision: dict[str, np.ndarray] = {
            arm: np.eye(self.dim, dtype=float) / self.prior_var for arm in BANDIT_ARMS
        }
        self.pulls: dict[str, int] = {arm: 0 for arm in BANDIT_ARMS}

    def eligible_arms(self, *, validated_lineages: int = 0) -> tuple[str, ...]:
        if validated_lineages >= 2:
            return BANDIT_ARMS
        return ("factor", "model")

    def sample_arm_score(self, arm: str, x: np.ndarray) -> float:
        p_mat = 0.5 * (self.precision[arm] + self.precision[arm].T)
        try:
            cov = np.linalg.inv(p_mat + 1e-6 * np.eye(self.dim))
            chol = np.linalg.cholesky(cov)
            w_sample = self.mean[arm] + chol @ self._rng.standard_normal(self.dim)
        except np.linalg.LinAlgError:
            w_sample = self.mean[arm]
        return float(np.dot(w_sample, x))

    def decide(
        self,
        metrics: Mapping[str, Any],
        *,
        validated_lineages: int = 0,
    ) -> dict[str, Any]:
        """Select the next R&D arm and return transparent telemetry."""
        ctx = extract_context_vector(metrics)
        arms = self.eligible_arms(validated_lineages=validated_lineages)
        scores = {arm: round(self.sample_arm_score(arm, ctx.vector), 6) for arm in arms}
        chosen = max(arms, key=lambda a: scores[a])
        return {
            "arm": chosen,
            "scores": scores,
            "eligibleArms": list(arms),
            "pulls": dict(self.pulls),
            "missingFields": list(ctx.missingFields),
        }

    def update(
        self,
        arm: str,
        metrics: Mapping[str, Any],
        *,
        rigor_passed: bool = True,
    ) -> float:
        """Update posterior for `arm` using verified metrics; returns realized reward."""
        if arm not in BANDIT_ARMS:
            raise ValueError(f"unknown bandit arm {arm!r}")
        ctx = extract_context_vector(metrics)
        reward = compute_reward(metrics, rigor_passed=rigor_passed, weights=self.weights)
        p_old = self.precision[arm]
        p_new = p_old + np.outer(ctx.vector, ctx.vector) / self.noise_var
        rhs = p_old @ self.mean[arm] + (reward / self.noise_var) * ctx.vector
        self.precision[arm] = p_new
        self.mean[arm] = np.linalg.solve(p_new + 1e-9 * np.eye(self.dim), rhs)
        self.pulls[arm] = self.pulls.get(arm, 0) + 1
        return reward

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": 1,
            "dim": self.dim,
            "priorVar": self.prior_var,
            "noiseVar": self.noise_var,
            "weights": list(self.weights),
            "pulls": dict(self.pulls),
            "mean": {arm: [float(v) for v in self.mean[arm]] for arm in BANDIT_ARMS},
            "precision": {
                arm: [[float(c) for c in row] for row in self.precision[arm]] for arm in BANDIT_ARMS
            },
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any], *, seed: Optional[int] = None) -> "QuantArmBandit":
        obj = cls(
            dim=int(data.get("dim", len(CONTEXT_FIELDS))),
            prior_var=float(data.get("priorVar", 10.0)),
            noise_var=float(data.get("noiseVar", 0.5)),
            weights=data.get("weights", DEFAULT_REWARD_WEIGHTS),
            seed=seed,
        )
        raw_pulls = data.get("pulls") or {}
        raw_mean = data.get("mean") or {}
        raw_prec = data.get("precision") or {}
        for arm in BANDIT_ARMS:
            if arm in raw_pulls:
                obj.pulls[arm] = max(0, int(raw_pulls[arm]))
            if arm in raw_mean:
                arr = np.asarray(raw_mean[arm], dtype=float)
                if arr.shape != (obj.dim,) or not np.all(np.isfinite(arr)):
                    raise ValueError(f"invalid bandit mean for arm {arm!r}")
                obj.mean[arm] = arr
            if arm in raw_prec:
                mat = np.asarray(raw_prec[arm], dtype=float)
                if mat.shape != (obj.dim, obj.dim) or not np.all(np.isfinite(mat)):
                    raise ValueError(f"invalid bandit precision matrix for arm {arm!r}")
                obj.precision[arm] = mat
        return obj


__all__ = [
    "BANDIT_ARMS",
    "CONTEXT_FIELDS",
    "DEFAULT_REWARD_WEIGHTS",
    "ContextExtraction",
    "QuantArmBandit",
    "compute_reward",
    "extract_context_vector",
]
