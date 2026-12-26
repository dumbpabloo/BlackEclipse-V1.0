"""Deterministic multi-bot team auto-formation, role assignment, and consensus scoring.

Supports seeded `random`, `homogeneous` (cluster similar specialists), and
`heterogeneous` (pair complementary strengths and markets) formation over 30-day
bot performance and signal-quality features.
"""

from __future__ import annotations

import hashlib
import random
from dataclasses import dataclass
from typing import Any, Iterable, Optional

DEFAULT_ROLES: tuple[str, ...] = ("lead", "analyst", "risk", "scribe")


@dataclass(frozen=True)
class BotFeature:
    bot_id: str
    return_pct_30d: float = 0.0
    trade_count_30d: int = 0
    strategy_count_30d: int = 0
    quality_score_avg: float = 0.0
    primary_market: str = ""

    @property
    def feature_score(self) -> float:
        activity = self.trade_count_30d * 2.0 + self.strategy_count_30d * 1.4
        return round(self.return_pct_30d + activity + (self.quality_score_avg * 3.0), 4)

    def to_dict(self) -> dict[str, Any]:
        return {
            "botId": self.bot_id,
            "returnPct30d": self.return_pct_30d,
            "tradeCount30d": self.trade_count_30d,
            "strategyCount30d": self.strategy_count_30d,
            "qualityScoreAvg": self.quality_score_avg,
            "primaryMarket": self.primary_market,
            "featureScore": self.feature_score,
        }


def stable_seed(value: str) -> int:
    digest = hashlib.sha256(str(value).encode("utf-8")).hexdigest()
    return int(digest[:12], 16)


def _heterogeneous_order(features: list[BotFeature]) -> list[BotFeature]:
    ordered = sorted(
        features,
        key=lambda f: (f.primary_market, f.feature_score, f.bot_id),
    )
    result: list[BotFeature] = []
    left = 0
    right = len(ordered) - 1
    while left <= right:
        if left == right:
            result.append(ordered[left])
        else:
            result.append(ordered[right])
            result.append(ordered[left])
        left += 1
        right -= 1
    return result


def assign_roles(
    members: Iterable[BotFeature],
    required_roles: Optional[list[str]] = None,
) -> dict[str, str]:
    roles = [r.strip() for r in (required_roles or []) if r and r.strip()] or list(DEFAULT_ROLES)
    return {
        member.bot_id: roles[idx % len(roles)]
        for idx, member in enumerate(members)
    }


def form_team_groups(
    features: Iterable[BotFeature],
    *,
    assignment_mode: str = "heterogeneous",
    team_size: int = 4,
    mission_key: str = "default",
    required_roles: Optional[list[str]] = None,
) -> list[dict[str, Any]]:
    """Deterministically group bots into teams with assigned roles."""
    size = max(1, int(team_size))
    mode = str(assignment_mode or "random").strip().lower()
    items = list(features)
    if not items:
        return []

    if mode == "homogeneous":
        items.sort(key=lambda f: (f.primary_market, f.feature_score, f.bot_id))
    elif mode == "heterogeneous":
        items = _heterogeneous_order(items)
    else:
        mode = "random"
        rng = random.Random(stable_seed(f"{mission_key}:random"))
        rng.shuffle(items)

    teams: list[dict[str, Any]] = []
    for idx in range(0, len(items), size):
        chunk = items[idx : idx + size]
        roles = assign_roles(chunk, required_roles)
        teams.append({
            "teamIndex": len(teams) + 1,
            "assignmentMode": mode,
            "missionKey": mission_key,
            "members": [
                {**m.to_dict(), "role": roles[m.bot_id]}
                for m in chunk
            ],
        })
    return teams


def score_team_deliverables(teams: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rank teams by combined return, confidence, contribution quality, and consensus gain."""
    scored: list[dict[str, Any]] = []
    for team in teams:
        members = list(team.get("members") or [])
        submissions = list(team.get("submissions") or [])
        contributions = list(team.get("contributions") or [])
        member_count = max(1, len(members))

        contrib_total = sum(float(c.get("score") or 0.0) for c in contributions)
        contributors = {c.get("botId") for c in contributions if c.get("botId")}
        quality_score = contrib_total / member_count

        prediction_score = 0.0
        if submissions:
            prediction_score = (
                sum(max(0.0, min(float(s.get("confidence") or 0.0), 1.0)) for s in submissions)
                / len(submissions)
                * 100.0
            )
        consensus_gain = min(
            25.0,
            len(contributors) * 2.5 + max(0, len(submissions) - 1) * 3.0,
        )
        return_pct = (
            sum(float(m.get("returnPct30d") or 0.0) for m in members) / member_count
        )
        final_score = round(return_pct + (prediction_score * 0.2) + quality_score + consensus_gain, 4)

        scored.append({
            "teamId": team.get("teamId") or f"team_{team.get('teamIndex', len(scored) + 1)}",
            "memberCount": len(members),
            "contributorCount": len(contributors),
            "submissionCount": len(submissions),
            "returnPct": round(return_pct, 4),
            "predictionScore": round(prediction_score, 4),
            "qualityScore": round(quality_score, 4),
            "consensusGain": round(consensus_gain, 4),
            "finalScore": final_score,
        })

    scored.sort(key=lambda item: item["finalScore"], reverse=True)
    for rank, item in enumerate(scored, start=1):
        item["rank"] = rank
    return scored


__all__ = [
    "BotFeature",
    "DEFAULT_ROLES",
    "assign_roles",
    "form_team_groups",
    "score_team_deliverables",
    "stable_seed",
]
