"""Transfer probe: a lift must survive a held-out set and another model."""

from __future__ import annotations

from harness.self_improvement.transfer import (
    assess_transfer,
    probe_identity,
    transfer_record,
)


def _arm(base: dict[str, float], candidate: dict[str, float]):
    return {"base": base, "candidate": candidate}


def _tasks(n: int):
    return {f"t{i}": f"t{i}" for i in range(n)}


def test_a_lift_that_survives_every_arm_transfers():
    ids = _tasks(10)
    assessment = assess_transfer(
        optimization=_arm({t: 0.0 for t in ids}, {t: 1.0 for t in ids}),
        held_out=_arm({t: 0.0 for t in ids}, {t: 1.0 for t in ids}),
        cross_model=_arm({t: 0.0 for t in ids}, {t: 1.0 for t in ids}),
    )
    assert assessment["verdict"] == "transfers"
    assert assessment["arms"]["heldOut"]["ciLow"] > 0


def test_held_out_flat_is_overfit():
    ids = _tasks(10)
    assessment = assess_transfer(
        optimization=_arm({t: 0.0 for t in ids}, {t: 1.0 for t in ids}),
        held_out=_arm({t: 0.5 for t in ids}, {t: 0.5 for t in ids}),
    )
    assert assessment["verdict"] == "overfit"
    assert "held-out" in assessment["reason"]


def test_a_cross_model_drop_is_overfit():
    ids = _tasks(10)
    assessment = assess_transfer(
        optimization=_arm({t: 0.0 for t in ids}, {t: 1.0 for t in ids}),
        held_out=_arm({t: 0.0 for t in ids}, {t: 1.0 for t in ids}),
        cross_model=_arm({t: 0.8 for t in ids}, {t: 0.2 for t in ids}),
    )
    assert assessment["verdict"] == "overfit"
    assert "other model" in assessment["reason"]


def test_a_thin_arm_is_inconclusive():
    assessment = assess_transfer(
        optimization=_arm({"t0": 0.0}, {"t0": 1.0}),
        held_out=_arm({"t0": 0.0}, {"t0": 1.0}),
        min_tasks=5,
    )
    assert assessment["verdict"] == "inconclusive"


def test_no_optimization_lift_is_named():
    ids = _tasks(10)
    assessment = assess_transfer(
        optimization=_arm({t: 0.5 for t in ids}, {t: 0.5 for t in ids}),
        held_out=_arm({t: 0.5 for t in ids}, {t: 0.5 for t in ids}),
    )
    assert assessment["verdict"] == "no_optimization_lift"


def test_probe_identity_is_stable_and_model_sensitive():
    first = probe_identity(
        provider="anthropic", model="claude", corpus_checksum="abc", split="release",
    )
    again = probe_identity(
        provider="anthropic", model="claude", corpus_checksum="abc", split="release",
    )
    other = probe_identity(
        provider="anthropic", model="other", corpus_checksum="abc", split="release",
    )
    assert first == again
    assert first != other
    assert "claude" not in first


def test_the_record_carries_the_verdict_and_arms():
    record = transfer_record("transfer:x", {"verdict": "transfers", "arms": {"a": 1}})
    assert record["identity"] == "transfer:x"
    assert record["verdict"] == "transfers"
    assert record["promoted"] is False
