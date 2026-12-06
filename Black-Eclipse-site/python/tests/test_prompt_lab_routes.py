"""Prompt Lab operator routes: opportunities, sessions and persisted evidence."""

from __future__ import annotations

import pytest

import harness.routers.prompt_lab as prompt_lab_router
from harness.code.evolution_store import EvolutionStore
from harness.persistence import AgentMemoryStore
from harness.self_improvement.prompt_lab import PromptLabStore


class _Service:
    def __init__(self, store: AgentMemoryStore) -> None:
        self.store = store


@pytest.fixture()
def store(tmp_path, monkeypatch):
    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    service = _Service(memory)
    monkeypatch.setattr(prompt_lab_router, "service", service)
    yield memory
    memory.close()


def _target() -> dict:
    return {
        "id": "agent.eclipse.reasoning",
        "kind": "system_block",
        "baseText": "Do the task carefully.",
        "immutablePrefix": "You are Eclipse. ",
        "immutableSuffix": "",
    }


def test_an_opportunity_is_evaluated_and_persisted(store):
    result = prompt_lab_router.create_opportunity({
        "target": _target(),
        "triggerKind": "measured_regression",
        "evidenceSignature": "regression-1",
        "window": "2026-W49",
        "signals": {
            "volumePerWeek": 12,
            "headroom": 0.12,
            "measurability": 0.9,
            "risk": 0.2,
            "confidence": 0.8,
            "estimatedCostUsd": 1.0,
        },
    })
    assert result["success"] is True
    assert result["opportunity"]["eligible"] is True
    listed = prompt_lab_router.list_opportunities(status=None, limit=10)
    assert listed["opportunities"][0]["id"] == result["opportunity"]["id"]


@pytest.mark.asyncio
async def test_a_session_runs_through_the_real_evaluator_and_stages_inert(store):
    target = _target()
    target["baseText"] = ""
    result = await prompt_lab_router.start_session({
        "target": target,
        "baseSnapshot": {
            "systemPrompt": "You are Eclipse. Do the task carefully.",
            "toolNames": [],
            "maxSteps": 8,
            "maxToolCalls": 4,
        },
        "dataset": "benchmark_v1",
        "taskIds": ["core.echo.001"],
        "split": "validation",
        "config": {
            "maxSteps": 0, "candidatesPerStep": 1,
            "initialPrompts": ["Do the task carefully."],
        },
        "stage": True,
    })
    assert result["success"] is True
    session = result["session"]
    assert session["baselineScore"] is None
    assert session["bestScore"] == 1.0
    assert result["staged"]["staged"] is True
    saved = PromptLabStore(store).get_session(session["id"])
    assert saved is not None
    assert saved["bestScore"] == 1.0
    row = EvolutionStore(store).get_candidate(result["staged"]["candidateId"])
    assert row["status"] == "inert"
    assert row["sourceCategory"] == "prompt-lab"
    assert row["surfaceConfig"]["scope"].startswith("prompt-lab:")


@pytest.mark.asyncio
async def test_a_persisted_session_can_be_staged_later(store):
    target = _target()
    target["baseText"] = ""
    base = {
        "systemPrompt": "You are Eclipse. Do the task carefully.",
        "toolNames": [],
        "maxSteps": 8,
        "maxToolCalls": 4,
    }
    started = await prompt_lab_router.start_session({
        "target": target,
        "baseSnapshot": base,
        "dataset": "benchmark_v1",
        "taskIds": ["core.echo.001"],
        "split": "validation",
        "config": {
            "maxSteps": 0, "candidatesPerStep": 1,
            "initialPrompts": ["Do the task carefully."],
        },
        "stage": False,
    })
    session_id = started["session"]["id"]
    staged = prompt_lab_router.stage_session(session_id, {"baseSnapshot": base})
    assert staged["staged"]["staged"] is True
    assert staged["staged"]["candidateId"]
