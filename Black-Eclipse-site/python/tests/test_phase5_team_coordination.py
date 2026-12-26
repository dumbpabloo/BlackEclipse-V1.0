"""Phase 5 tests: Deterministic team auto-formation, role assignment,
consensus-gain scoring, idempotent bot reputation ledger, and piggybacked unread notices.
"""

from __future__ import annotations

import pytest

from harness.trading_team.matching import (
    BotFeature,
    form_team_groups,
    score_team_deliverables,
)
from harness.trading_team.reputation import BotReputationStore


def test_form_team_groups_modes_and_determinism():
    bots = [
        BotFeature("bot_a", return_pct_30d=15.0, trade_count_30d=10, primary_market="us"),
        BotFeature("bot_b", return_pct_30d=2.0, trade_count_30d=2, primary_market="us"),
        BotFeature("bot_c", return_pct_30d=22.0, trade_count_30d=14, primary_market="crypto"),
        BotFeature("bot_d", return_pct_30d=-4.0, trade_count_30d=1, primary_market="crypto"),
    ]

    # Deterministic random pairing
    r1 = form_team_groups(bots, assignment_mode="random", team_size=2, mission_key="m1")
    r2 = form_team_groups(bots, assignment_mode="random", team_size=2, mission_key="m1")
    assert r1 == r2
    assert len(r1) == 2
    assert [m["role"] for m in r1[0]["members"]] == ["lead", "analyst"]

    # Homogeneous groups by market + feature score
    homo = form_team_groups(bots, assignment_mode="homogeneous", team_size=2, mission_key="m1")
    assert {m["primaryMarket"] for m in homo[0]["members"]} == {"crypto"}
    assert {m["primaryMarket"] for m in homo[1]["members"]} == {"us"}

    # Heterogeneous pairs highest with lowest across markets
    hetero = form_team_groups(bots, assignment_mode="heterogeneous", team_size=2, mission_key="m1")
    team1_ids = [m["botId"] for m in hetero[0]["members"]]
    assert team1_ids == ["bot_a", "bot_d"]  # top US paired with lowest crypto


def test_score_team_deliverables_ranks_with_consensus_gain():
    ranked = score_team_deliverables([
        {
            "teamId": "solo",
            "members": [{"botId": "b1", "returnPct30d": 5.0}],
            "submissions": [{"confidence": 0.6}],
            "contributions": [{"botId": "b1", "score": 4.0}],
        },
        {
            "teamId": "collab",
            "members": [{"botId": "b2", "returnPct30d": 5.0}, {"botId": "b3", "returnPct30d": 6.0}],
            "submissions": [{"confidence": 0.8}, {"confidence": 0.9}],
            "contributions": [{"botId": "b2", "score": 5.0}, {"botId": "b3", "score": 5.0}],
        },
    ])
    assert ranked[0]["teamId"] == "collab"
    assert ranked[0]["rank"] == 1
    assert ranked[0]["consensusGain"] > ranked[1]["consensusGain"]


def test_bot_reputation_idempotent_grants_and_reversals(tmp_path):
    store = BotReputationStore(str(tmp_path / "rep.db"))
    g1 = store.grant("bot_alpha", 25, "signal_accepted", source_type="signal", source_id="sig_1")
    assert g1["idempotent"] is False
    # Duplicate grant is idempotent
    g1_dup = store.grant("bot_alpha", 25, "signal_accepted", source_type="signal", source_id="sig_1")
    assert g1_dup["idempotent"] is True
    assert store.balance("bot_alpha") == 25

    store.grant("bot_beta", 40, "shootout_win", source_type="shootout", source_id="run_1")
    lb = store.leaderboard()
    assert lb[0]["botId"] == "bot_beta"
    assert lb[1]["botId"] == "bot_alpha"

    # Reverse bot_alpha's grant
    rev = store.reverse(g1["ledgerId"], reason="flagged_duplicate")
    assert rev["reversed"] is True
    assert store.balance("bot_alpha") == 0


def test_piggybacked_unread_notices_are_non_destructive(tmp_path):
    store = BotReputationStore(str(tmp_path / "notices.db"))
    # Clean payload when no notices exist
    clean = store.attach_unread_notices({"ok": True}, "bot_alpha")
    assert "_notices" not in clean

    n1 = store.post_notice("bot_alpha", "Reduce tech exposure below 20%", category="risk", priority="urgent")
    store.post_notice("bot_alpha", "Weekly review scheduled", category="team", priority="normal")

    # Piggybacking is non-destructive (unread stays 2 across multiple tool calls)
    p1 = store.attach_unread_notices({"ok": True}, "bot_alpha")
    p2 = store.attach_unread_notices({"ok": True}, "bot_alpha")
    assert p1["_notices"]["unreadCount"] == 2
    assert p1["_notices"]["urgentIds"] == [n1["noticeId"]]
    assert p2["_notices"]["unreadCount"] == 2

    # Explicit mark_read clears only specified notice
    cleared = store.mark_read("bot_alpha", [n1["noticeId"]])
    assert cleared == 1
    p3 = store.attach_unread_notices({"ok": True}, "bot_alpha")
    assert p3["_notices"]["unreadCount"] == 1
    assert p3["_notices"]["urgentIds"] == []
