"""Promotion evidence: both axes plus a gated transfer verdict, never blended."""

from __future__ import annotations

from harness.self_improvement.config import RSLConfig
from harness.self_improvement.evidence import build_evidence


def _arm(base: float, candidate: float, n: int = 10):
    return {
        "base": {f"t{i}": base for i in range(n)},
        "candidate": {f"t{i}": candidate for i in range(n)},
    }


def test_transfer_off_is_reported_as_off_not_as_a_pass():
    evidence = build_evidence(
        RSLConfig(), general={"successRate": 0.5},
        optimization=_arm(0.0, 1.0), held_out=_arm(0.0, 1.0),
    )
    assert evidence["transfer"]["status"] == "off"
    assert evidence["transfer"]["verdict"] is None
    assert evidence["fitness"]["dimensions"]["general"]["successRate"] == 0.5


def test_transfer_on_without_arms_is_not_compared():
    config = RSLConfig.from_dict({"transferProbe": True})
    evidence = build_evidence(config, general={"successRate": 0.5})
    assert evidence["transfer"]["status"] == "not_compared"
    assert evidence["transfer"]["verdict"] == "inconclusive"


def test_transfer_on_measures_the_verdict():
    config = RSLConfig.from_dict({"transferProbe": True, "transferMinTasks": 5})
    evidence = build_evidence(
        config, general={"successRate": 0.5},
        optimization=_arm(0.0, 1.0), held_out=_arm(0.0, 1.0),
        identity="transfer:abc",
    )
    assert evidence["transfer"]["status"] == "measured"
    assert evidence["transfer"]["verdict"] == "transfers"
    assert evidence["transfer"]["identity"] == "transfer:abc"


def test_the_bundle_never_blends():
    evidence = build_evidence(RSLConfig(), general={"successRate": 0.5})
    assert evidence["blended"] is None
    assert "dimensions" in evidence["fitness"]


def test_the_loop_exposes_the_bundle(tmp_path):
    from harness.persistence import AgentMemoryStore
    from harness.self_improvement.loop import RSLLoop

    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    try:
        loop = RSLLoop(run_store=memory)
        evidence = loop.promotion_evidence(general={"successRate": 0.5})
        assert evidence["transfer"]["status"] == "off"
        assert evidence["fitness"]["dimensions"]["general"]["successRate"] == 0.5
    finally:
        memory.close()
