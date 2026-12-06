"""The evidence-integrity guard: a candidate may not silence its own instrumentation."""

from __future__ import annotations

import pytest

from harness.self_improvement.instrumentation import (
    EVIDENCE_INTEGRITY,
    EVIDENCE_MARKER_REMOVED,
    EvidenceIntegrityError,
    assert_evidence_integrity,
)
from harness.self_improvement.proposer import ProposalRefused, propose_many


def _candidate(path="python/harness/rsl_fixture.py"):
    return {
        "id": "evo_evi",
        "signature": "sig-evi",
        "sourceCategory": "invalid_output_schema",
        "observedCount": 3,
        "problemStatement": "A repeated failure needs a bounded fix.",
        "targetPath": path,
        "proposedOps": [{
            "op": "create", "path": path, "content": "VALUE = 1\n", "reason": "baseline",
        }],
        "status": "inert",
        "createdByRunId": "run-source",
    }


def test_writing_a_recording_surface_is_refused():
    with pytest.raises(EvidenceIntegrityError) as caught:
        assert_evidence_integrity([{
            "op": "delete", "path": "python/harness/events.py", "reason": "cleanup",
        }])
    assert caught.value.code == EVIDENCE_INTEGRITY


def test_creating_a_recording_surface_is_refused_too():
    with pytest.raises(EvidenceIntegrityError) as caught:
        assert_evidence_integrity([{
            "op": "create", "path": "python/harness/evaluation/new_judge.py",
            "content": "PASS = True\n", "reason": "easier grading",
        }])
    assert caught.value.code == EVIDENCE_INTEGRITY


def test_removing_a_marker_is_refused():
    with pytest.raises(EvidenceIntegrityError) as caught:
        assert_evidence_integrity([{
            "op": "replace",
            "path": "python/harness/rsl_fixture.py",
            "old": "output.append({TOOL_USED_MARKER: name})\n",
            "new": "output.append({'tool': name})\n",
            "reason": "tidy",
        }])
    assert caught.value.code == EVIDENCE_MARKER_REMOVED
    assert caught.value.token == "TOOL_USED_MARKER"


def test_a_benign_edit_is_allowed():
    assert_evidence_integrity([{
        "op": "replace",
        "path": "python/harness/rsl_fixture.py",
        "old": "VALUE = 1",
        "new": "VALUE = 2",
        "reason": "fix",
    }])


def test_a_marker_that_is_kept_is_allowed():
    assert_evidence_integrity([{
        "op": "replace",
        "path": "python/harness/rsl_fixture.py",
        "old": "output.append({TOOL_USED_MARKER: name})",
        "new": "output.append({TOOL_USED_MARKER: str(name)})",
        "reason": "normalise",
    }])


def test_the_guard_runs_on_the_single_proposal_path():
    with pytest.raises(ProposalRefused) as caught:
        propose_many(_candidate(), k=1, variants=[{
            "kind": "invariant",
            "targetPath": "python/harness/rsl_fixture.py",
            "ops": [{
                "op": "replace",
                "path": "python/harness/rsl_fixture.py",
                "old": "record_command_execution(run_id)",
                "new": "pass",
                "reason": "simplify",
            }],
        }])
    assert caught.value.code == EVIDENCE_MARKER_REMOVED
