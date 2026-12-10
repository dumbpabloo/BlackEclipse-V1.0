"""Five-prompt QA for the quant-library agent surface.

Each prompt runs through the REAL LangGraph runtime with the deterministic
``ScriptedModel`` (no network, no live model) and must:

1. resolve the prompt to a surface that contains the `ql_*` tool,
2. execute that tool in the real registry,
3. finish the run, with the tool COMPLETED (not failed/truncated).

The prompts use tiny deterministic arrays, so the QA is about prompt → surface →
tool → answer, not a market-data benchmark.
"""

from __future__ import annotations

import asyncio
import os

from harness.evaluation.runner import EvaluationRunner, ScriptedAgentInvoker
from harness.evaluation.store import EvaluationStore
from harness.evaluation.tasks import load_dataset
from harness.persistence import AgentMemoryStore

HERE = os.path.dirname(__file__)
PROMPTS = os.path.join(HERE, "quantlibs_qa_v1.json")

EXPECTED = {
    "qa.quantlibs.indicators.001": "ql_indicators",
    "qa.quantlibs.derivatives.001": "ql_derivatives",
    "qa.quantlibs.timeseries.001": "ql_timeseries",
    "qa.quantlibs.performance.001": "ql_performance",
    "qa.quantlibs.capabilities.001": "ql_capabilities",
}


def test_five_quant_library_prompts_run_end_to_end(tmp_path):
    dataset = load_dataset(PROMPTS)
    assert len(dataset.tasks) == 5
    store = AgentMemoryStore(str(tmp_path / "quantlibs-qa.db"))
    try:
        runner = EvaluationRunner(
            store, invoker=ScriptedAgentInvoker(store),
            eval_store=EvaluationStore(store),
        )
        suite = asyncio.run(runner.run_suite(
            dataset.tasks,
            dataset_name=dataset.name,
            dataset_version=dataset.version,
            dataset_checksum=dataset.checksum,
            trials=1,
            persist=False,
        ))
    finally:
        store.close()

    by_id = {result.task.id: result for result in suite.tasks}
    assert set(by_id) == set(EXPECTED)
    assert suite.measured_trials == 5
    assert suite.passed, {
        task_id: [trial.to_dict() for trial in result.trials if not trial.passed]
        for task_id, result in by_id.items()
    }

    for task_id, tool_name in EXPECTED.items():
        result = by_id[task_id]
        assert result.trials, task_id
        for trial in result.trials:
            assert trial.passed, (task_id, trial.to_dict())
            calls = trial.trajectory.tool_calls()
            names = [call["name"] for call in calls]
            assert tool_name in names, (task_id, names)
            selected = [call for call in calls if call["name"] == tool_name]
            assert any(call.get("status") == "completed" for call in selected), (
                task_id, selected,
            )
            assert not [call for call in calls if call.get("status") == "failed"], (
                task_id, calls,
            )
