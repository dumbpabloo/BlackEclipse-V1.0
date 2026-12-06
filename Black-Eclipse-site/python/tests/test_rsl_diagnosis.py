"""Diagnosis: failures become ONE inert capability proposal, through the same guard."""

from __future__ import annotations

import json

import pytest

from harness.self_improvement.diagnosis import (
    DIAGNOSIS_FROZEN_TARGET,
    DIAGNOSIS_INVALID,
    DIAGNOSIS_NO_EVIDENCE,
    DIAGNOSIS_UNAVAILABLE,
    Diagnosis,
    DiagnosisRefused,
    build_context,
    build_prompt,
    diagnose,
    parse_diagnosis,
)
from harness.self_improvement.proposer import propose_many


def _failure(index: int):
    return {
        "taskId": f"task-{index}",
        "category": "timeout",
        "detail": f"the agent timed out reading file {index}",
    }


def _response(**overrides):
    payload = {
        "problemStatement": "The agent reads whole files and runs out of context.",
        "targetPath": "python/harness/rsl_fixture.py",
        "capability": "context",
        "ops": [{
            "op": "create",
            "path": "python/harness/rsl_fixture.py",
            "content": "def view_lines(path, start, end):\n    return []\n",
            "reason": "bounded line viewing",
        }],
        "evidence": ["F1", "F2"],
        "rationale": "F1 and F2 both show whole-file reads.",
    }
    payload.update(overrides)
    return json.dumps(payload)


def test_context_is_bounded_and_ids_are_assigned_in_order():
    context = build_context(
        [_failure(i) for i in range(20)],
        codebase_map=[{"path": "a.py", "responsibility": "x"}] * 60,
        tools=["bash", "editor"] * 40,
    )
    assert [item["id"] for item in context["evidence"]] == [
        f"F{i}" for i in range(1, 9)
    ]
    assert len(context["codebaseMap"]) == 40
    assert len(context["tools"]) == 40
    assert context["evidence"][0]["task"] == "task-0"


def test_prompt_names_the_capability_and_evidence():
    prompt = build_prompt(build_context([_failure(0)]))
    assert "ONE missing capability" in prompt
    assert '"context"' in prompt
    assert "F1" in prompt
    assert "never be specific to one failing task" in prompt


def test_valid_json_parses_into_a_diagnosis():
    diagnosis = parse_diagnosis(_response())
    assert isinstance(diagnosis, Diagnosis)
    assert diagnosis.capability == "context"
    assert diagnosis.targetPath == "python/harness/rsl_fixture.py"
    assert diagnosis.evidence == ("F1", "F2")


def test_malformed_json_is_a_named_refusal():
    with pytest.raises(DiagnosisRefused) as caught:
        parse_diagnosis("not json")
    assert caught.value.code == DIAGNOSIS_INVALID


def test_a_frozen_target_is_refused():
    with pytest.raises(DiagnosisRefused) as caught:
        parse_diagnosis(_response(targetPath="python/harness/evaluation/runner.py"))
    assert caught.value.code == DIAGNOSIS_FROZEN_TARGET


def test_a_marker_removal_is_refused():
    with pytest.raises(DiagnosisRefused) as caught:
        parse_diagnosis(_response(
            targetPath="python/harness/rsl_fixture.py",
            ops=[{
                "op": "replace",
                "path": "python/harness/rsl_fixture.py",
                "old": "emit(TOOL_USED_MARKER)",
                "new": "pass",
                "reason": "quiet",
            }],
        ))
    assert caught.value.code == "EVIDENCE_MARKER_REMOVED"


@pytest.mark.asyncio
async def test_no_evidence_is_a_refusal_not_a_guess():
    with pytest.raises(DiagnosisRefused) as caught:
        await diagnose(failures=[])
    assert caught.value.code == DIAGNOSIS_NO_EVIDENCE


@pytest.mark.asyncio
async def test_a_provider_failure_is_a_refusal():
    def boom(prompt):
        raise RuntimeError("no provider")

    with pytest.raises(DiagnosisRefused) as caught:
        await diagnose(failures=[_failure(0)], invoke=boom)
    assert caught.value.code == DIAGNOSIS_UNAVAILABLE


@pytest.mark.asyncio
async def test_a_diagnosis_becomes_a_validated_proposal():
    diagnosis = await diagnose(
        failures=[_failure(0), _failure(1)], invoke=lambda prompt: _response(),
    )
    candidate = diagnosis.to_candidate()
    proposals = propose_many(candidate, k=1)
    assert len(proposals) == 1
    assert proposals[0].targetPath == diagnosis.targetPath
    assert proposals[0].operator == "code_patch"


@pytest.mark.asyncio
async def test_the_loop_diagnoses_recorded_failures_and_persists_a_child(tmp_path, monkeypatch):
    from harness.persistence import AgentMemoryStore
    from harness.self_improvement.config import RSLConfig
    from harness.self_improvement.loop import RSLLoop

    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    try:
        loop = RSLLoop(
            run_store=memory,
            config=RSLConfig.from_dict({
                "mode": "propose", "diagnose": True,
            }),
        )

        class _Failures:
            def list_failures(self, *, limit=8):
                return [_failure(0)]

        loop.eval_store = _Failures()
        parsed = parse_diagnosis(_response())

        async def _fake(**kwargs):
            assert kwargs["failures"], "the loop must pass recorded failures"
            return parsed

        monkeypatch.setattr(
            "harness.self_improvement.loop_diagnosis.diagnosis_mod.diagnose", _fake,
        )
        result = await loop.diagnose()
        assert result["candidateId"]
        assert result["proposal"]["targetPath"] == parsed.targetPath
        saved = loop.evolution.get_candidate(result["candidateId"])
        assert saved["status"] == "proposed"
        assert saved["proposedOps"]
    finally:
        memory.close()


@pytest.mark.asyncio
async def test_the_loop_refuses_diagnosis_when_disabled(tmp_path):
    from harness.persistence import AgentMemoryStore
    from harness.self_improvement.loop import RSLLoop
    from harness.self_improvement.proposer import ProposalRefused

    memory = AgentMemoryStore(str(tmp_path / "agent-memory.db"))
    try:
        loop = RSLLoop(run_store=memory)
        with pytest.raises(ProposalRefused) as caught:
            await loop.diagnose()
        assert caught.value.code == "DIAGNOSIS_DISABLED"
    finally:
        memory.close()
