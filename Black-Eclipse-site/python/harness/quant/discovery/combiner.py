"""Stage 3 (Find or Combine Ideas) — orthogonal, complexity-capped idea builder.

Enforces two discipline rules so combined strategies stay readable and avoid
overfitting:
  1. Hard cap: 1 Core Signal + at most 1 Filter + at most 1 Risk Overlay.
  2. Redundancy guard: if two return series have Pearson |r| > `max_corr`
     (default 0.85), reject the combination with `REJECTED_REDUNDANT`.

Works 100% deterministically offline (zero LLM keys required).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

DEFAULT_MAX_CORR = 0.85


@dataclass(frozen=True)
class IdeaComponent:
    id: str
    role: str  # "signal" | "filter" | "risk_overlay"
    source: str  # "alpha_collection" | "zoo" | "library" | "paper" | "invented"
    param_count: int = 1
    rule_count: int = 1
    returns: Optional[tuple[float, ...]] = None
    metadata: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "role": self.role,
            "source": self.source,
            "paramCount": self.param_count,
            "ruleCount": self.rule_count,
            "metadata": dict(self.metadata),
        }


def pearson_correlation(a: Sequence[float], b: Sequence[float]) -> Optional[float]:
    """Pure-stdlib Pearson correlation over overlapping finite prefix."""
    n = min(len(a), len(b))
    if n < 3:
        return None
    pairs = [
        (float(x), float(y))
        for x, y in zip(a[:n], b[:n])
        if math.isfinite(float(x)) and math.isfinite(float(y))
    ]
    if len(pairs) < 3:
        return None
    mx = sum(x for x, _ in pairs) / len(pairs)
    my = sum(y for _, y in pairs) / len(pairs)
    dx = [x - mx for x, _ in pairs]
    dy = [y - my for _, y in pairs]
    den_x = sum(v * v for v in dx)
    den_y = sum(v * v for v in dy)
    if den_x <= 1e-18 or den_y <= 1e-18:
        return None
    num = sum(x * y for x, y in zip(dx, dy))
    return max(-1.0, min(1.0, num / math.sqrt(den_x * den_y)))


def combine_ideas(
    signal: IdeaComponent,
    filter_rule: Optional[IdeaComponent] = None,
    risk_overlay: Optional[IdeaComponent] = None,
    *,
    max_corr: float = DEFAULT_MAX_CORR,
) -> dict[str, Any]:
    """Combine at most 1 Signal + 1 Filter + 1 Risk Overlay with redundancy checks."""
    if not (0.0 < float(max_corr) <= 1.0):
        raise ValueError(f"max_corr must be in (0, 1], got {max_corr!r}")
    if signal.role != "signal":
        return {"status": "REJECTED_INVALID_ROLE", "reason": f"primary component must have role='signal', got {signal.role!r}"}
    if filter_rule is not None and filter_rule.role != "filter":
        return {"status": "REJECTED_INVALID_ROLE", "reason": f"filter_rule must have role='filter', got {filter_rule.role!r}"}
    if risk_overlay is not None and risk_overlay.role != "risk_overlay":
        return {"status": "REJECTED_INVALID_ROLE", "reason": f"risk_overlay must have role='risk_overlay', got {risk_overlay.role!r}"}

    components = [c for c in (signal, filter_rule, risk_overlay) if c is not None]
    seen_ids: set[str] = set()
    for comp in components:
        if comp.id in seen_ids:
            return {
                "status": "REJECTED_REDUNDANT",
                "reason": f"duplicate component id {comp.id!r}; cannot stack an idea with itself",
                "correlations": [],
            }
        seen_ids.add(comp.id)
    correlations: list[dict[str, Any]] = []
    for i in range(len(components)):
        for j in range(i + 1, len(components)):
            ca, cb = components[i], components[j]
            if ca.returns is not None and cb.returns is not None:
                corr = pearson_correlation(ca.returns, cb.returns)
                if corr is not None:
                    correlations.append({"pair": [ca.id, cb.id], "corr": round(corr, 4)})
                    if abs(corr) > max_corr:
                        return {
                            "status": "REJECTED_REDUNDANT",
                            "reason": (
                                f"{ca.id} and {cb.id} are too correlated "
                                f"(|r|={abs(corr):.3f} > {max_corr:.2f}); avoid redundant stacking"
                            ),
                            "correlations": correlations,
                        }

    origin = (
        "combined"
        if len(components) > 1
        else ("found" if signal.source in ("alpha_collection", "zoo", "library", "paper") else "invented")
    )
    param_count = sum(c.param_count for c in components)
    rule_count = sum(c.rule_count for c in components)
    combo_id = "+".join(c.id for c in components)
    paper_citations = [
        {
            "paperId": c.metadata.get("paperId"),
            "title": c.metadata.get("title"),
            "url": c.metadata.get("url"),
            "formula": c.metadata.get("formula"),
        }
        for c in components
        if c.source == "paper" and c.metadata.get("paperId")
    ]
    return {
        "status": "OK",
        "id": combo_id,
        "origin": origin,
        "components": [c.to_dict() for c in components],
        "complexity": {
            "componentCount": len(components),
            "paramCount": param_count,
            "ruleCount": rule_count,
        },
        "correlations": correlations,
        "paperCitations": paper_citations,
    }


def find_regime_candidates(regime: str) -> list[dict[str, Any]]:
    """Offline-safe starter catalog mapping market regime to Alpha Collection / library candidates."""
    r = str(regime or "").strip().lower()
    if "trend" in r or "momentum" in r:
        return [
            {"id": "alpha_collection:alpha101:momentum", "role": "signal", "source": "alpha_collection", "family": "alpha101"},
            {"id": "lib:trend_breakout", "role": "signal", "source": "library", "family": "trend"},
            {"id": "lib:vol_regime_filter", "role": "filter", "source": "library", "family": "regime"},
            {"id": "lib:vol_target_overlay", "role": "risk_overlay", "source": "library", "family": "risk"},
        ]
    if "mean" in r or "revert" in r or "range" in r:
        return [
            {"id": "alpha_collection:gtja191:reversion", "role": "signal", "source": "alpha_collection", "family": "gtja191"},
            {"id": "lib:rsi_zscore_reversion", "role": "signal", "source": "library", "family": "mean_reversion"},
            {"id": "lib:trend_exhaustion_filter", "role": "filter", "source": "library", "family": "regime"},
            {"id": "lib:drawdown_stop_overlay", "role": "risk_overlay", "source": "library", "family": "risk"},
        ]
    return [
        {"id": "alpha_collection:qlib158:composite", "role": "signal", "source": "alpha_collection", "family": "qlib158"},
        {"id": "alpha_collection:fundamental:quality", "role": "filter", "source": "alpha_collection", "family": "fundamental"},
        {"id": "lib:vol_target_overlay", "role": "risk_overlay", "source": "library", "family": "risk"},
    ]


__all__ = [
    "DEFAULT_MAX_CORR",
    "IdeaComponent",
    "combine_ideas",
    "find_regime_candidates",
    "pearson_correlation",
]
