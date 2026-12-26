"""Tests for deterministic strategy fidelity: Baseline lock, Challenger diff, and drift detection."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pytest

from harness.quant import intent_judge
from harness.quant.fidelity import (
    evaluate_fidelity,
    is_strategy_locked,
    merge_preserved_metadata,
    normalize_fidelity_mode,
    spec_diff,
)
from harness.quant.store import QuantStore
from harness.quant.strategy import parse_strategy
from harness.quant.tools import register_quant_tools
from harness.tools import ToolRegistry

BASE_SPEC = {
    "id": "user_rsi_exact",
    "name": "User Exact RSI",
    "universe": {"symbols": ["TEST"]},
    "timeframes": {"primary": "1d"},
    "indicators": [{"id": "rsi7", "type": "rsi", "params": {"period": 7}}],
    "rules": {
        "entry": {
            "long": {
                "conditions": [
                    {"left": {"ref": "rsi7"}, "op": "<", "right": {"value": 25}}
                ]
            }
        },
        "exit": {
            "long": {
                "conditions": [
                    {"left": {"ref": "rsi7"}, "op": ">", "right": {"value": 70}}
                ]
            }
        },
    },
}


@dataclass
class _FakeCtx:
    quant_store: Any
    user_message: str = ""
    model_settings: Any = None
    data_bridge: Any = None
    session_id: str = "sess_fidelity"
    market_gateway: Any = None


@pytest.fixture
def env(tmp_path):
    from harness.persistence import AgentMemoryStore

    mem = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    store = QuantStore(mem, artifact_root=str(tmp_path / "exp"))
    registry = ToolRegistry()
    register_quant_tools(registry)
    ctx = _FakeCtx(quant_store=store)
    yield registry, ctx, store
    mem.close()


async def _call(registry: ToolRegistry, ctx: _FakeCtx, name: str, args: dict[str, Any]):
    tool = registry.get(name)
    text, data = await tool.handler(args, ctx)
    return text, data


def test_fidelity_mode_validation_fails_closed():
    assert normalize_fidelity_mode("exact") == "exact"
    assert normalize_fidelity_mode("EXACT_PLUS_CHALLENGER") == "exact_plus_challenger"
    assert normalize_fidelity_mode(None) is None
    with pytest.raises(Exception):
        normalize_fidelity_mode("yolo_mode")


def test_needs_semantic_review_covers_mixed_indicator_and_behaviour():
    mixed = "buy the pullback to rising EMA(20) after a gap fill"
    assert intent_judge.needs_semantic_review(mixed, ["ema"]) is True
    assert intent_judge.needs_semantic_review("RSI below 30", ["rsi"]) is False
    assert intent_judge.needs_semantic_review("make it better", []) is False


def test_merge_preserved_metadata_never_wipes_origin_or_baseline():
    prev = {
        "originRequest": "RSI(7) below 25 on TEST",
        "baselineContentHash": "abc123",
        "fidelityMode": "exact",
        "locked": True,
    }
    merged = merge_preserved_metadata(prev, {"note": "custom", "originRequest": ""})
    assert merged["originRequest"] == "RSI(7) below 25 on TEST"
    assert merged["baselineContentHash"] == "abc123"
    assert merged["note"] == "custom"
    assert is_strategy_locked(merged) is True


@pytest.mark.asyncio
async def test_locked_exact_baseline_refuses_in_place_update_and_allows_challenger_clone(env):
    registry, ctx, store = env
    ctx.user_message = "Run my exact RSI(7) < 25 strategy on TEST"

    _, created = await _call(registry, ctx, "create_strategy", {
        "strategy": BASE_SPEC,
        "fidelityMode": "exact",
    })
    assert created["status"] == "OK"
    saved_meta = created["strategy"]["spec"]["metadata"]
    assert saved_meta["locked"] is True
    assert saved_meta["fidelityMode"] == "exact"
    assert saved_meta["baselineContentHash"]
    assert saved_meta["originRequest"] == ctx.user_message

    # In-place mutation of locked baseline must be refused.
    text, refused = await _call(registry, ctx, "update_strategy", {
        "strategyId": "user_rsi_exact",
        "updates": {"indicators": [{"id": "rsi7", "type": "rsi", "params": {"period": 14}}]},
    })
    assert refused["status"] == "REFUSED"
    assert refused["code"] == "STRATEGY_LOCKED"
    assert "clone_strategy" in text

    # Cloning creates a Challenger variant with parent provenance + structured diff,
    # leaving the original locked baseline v1.0.0 completely untouched.
    _, cloned = await _call(registry, ctx, "clone_strategy", {
        "strategyId": "user_rsi_exact",
        "newId": "user_rsi_challenger",
        "newName": "RSI Challenger (period 14)",
        "updates": {"indicators": [{"id": "rsi7", "type": "rsi", "params": {"period": 14}}]},
    })
    assert cloned["status"] == "OK"
    c_spec = cloned["strategy"]["spec"]
    c_meta = c_spec["metadata"]
    assert c_meta["origin"] == "challenger"
    assert c_meta["locked"] is False
    assert c_meta["parentStrategyId"] == "user_rsi_exact"
    assert c_meta["parentVersion"] == "1.0.0"
    assert c_meta["parentContentHash"] == saved_meta["baselineContentHash"]
    assert c_meta["originRequest"] == ctx.user_message
    assert any(d["path"] == "indicators[0].params.period" and d["before"] == 7 and d["after"] == 14
               for d in cloned["specDiff"])

    # Original baseline is still at v1.0.0 with period=7.
    orig = store.get_strategy("user_rsi_exact")
    assert orig["version"] == "1.0.0"
    assert orig["spec"]["indicators"][0]["params"]["period"] == 7

    # Fidelity verdicts distinguish EXACT baseline vs CHALLENGER_DIFF.
    v_base = evaluate_fidelity(parse_strategy(orig["spec"]))
    assert v_base["status"] == "EXACT"
    v_chal = evaluate_fidelity(parse_strategy(c_spec), baseline_spec=orig["spec"])
    assert v_chal["status"] == "CHALLENGER_DIFF"
    assert v_chal["diffCount"] >= 1


@pytest.mark.asyncio
async def test_update_strategy_preserves_origin_request_even_when_metadata_updated(env):
    registry, ctx, store = env
    ctx.user_message = "build an RSI strategy on TEST"
    _, created = await _call(registry, ctx, "create_strategy", {
        "strategy": BASE_SPEC,
        "fidelityMode": "exact_plus_challenger",
    })
    assert created["status"] == "OK"

    # Updating metadata must NOT erase originRequest or baselineContentHash.
    _, updated = await _call(registry, ctx, "update_strategy", {
        "strategyId": "user_rsi_exact",
        "updates": {
            "metadata": {"customTag": "reviewed"},
            "indicators": [{"id": "rsi7", "type": "rsi", "params": {"period": 10}}],
        },
    })
    assert updated["status"] == "OK"
    meta = updated["strategy"]["spec"]["metadata"]
    assert meta["originRequest"] == "build an RSI strategy on TEST"
    assert meta["customTag"] == "reviewed"
    assert meta["baselineContentHash"]

    # Fidelity verdict flags FIDELITY_DRIFT because baseline was mutated without cloning.
    verdict = evaluate_fidelity(parse_strategy(updated["strategy"]["spec"]))
    assert verdict["status"] == "FIDELITY_DRIFT"


@pytest.mark.asyncio
async def test_audit_hardening_blocks_id_override_and_provenance_spoofing(env):
    registry, ctx, store = env
    ctx.user_message = "Run my exact RSI(7) < 25 strategy on TEST"
    _, created = await _call(registry, ctx, "create_strategy", {
        "strategy": {**BASE_SPEC, "metadata": {"baselineContentHash": "spoofed_hash"}},
        "fidelityMode": "exact",
    })
    assert created["status"] == "OK"
    real_hash = created["strategy"]["spec"]["metadata"]["baselineContentHash"]
    assert real_hash != "spoofed_hash"

    # clone_strategy refuses cloning onto the same id.
    _, same_id = await _call(registry, ctx, "clone_strategy", {
        "strategyId": "user_rsi_exact",
        "newId": "user_rsi_exact",
    })
    assert same_id["status"] == "REFUSED"
    assert same_id["code"] == "CLONE_SAME_ID"

    # clone_strategy ignores updates.id / updates.version so it cannot overwrite the locked baseline.
    _, cloned = await _call(registry, ctx, "clone_strategy", {
        "strategyId": "user_rsi_exact",
        "newId": "user_rsi_chal_safe",
        "updates": {
            "id": "user_rsi_exact",
            "version": "9.9.9",
            "indicators": [{"id": "rsi7", "type": "rsi", "params": {"period": 21}}],
        },
    })
    assert cloned["status"] == "OK"
    assert cloned["strategy"]["id"] == "user_rsi_chal_safe"
    assert cloned["strategy"]["version"] == "1.0.0"
    assert store.get_strategy("user_rsi_exact")["version"] == "1.0.0"

    # Provenance fields cannot be spoofed via update_strategy metadata.
    merged = merge_preserved_metadata(
        {"originRequest": "orig", "baselineContentHash": real_hash},
        {"origin": "challenger", "parentContentHash": "forged", "parentStrategyId": "fake"},
    )
    assert "origin" not in merged
    assert "parentContentHash" not in merged
    assert "parentStrategyId" not in merged
