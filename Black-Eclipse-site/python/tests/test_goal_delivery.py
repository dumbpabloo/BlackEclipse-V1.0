"""The goal completion gate asserts delivery, not only provenance."""

from __future__ import annotations

from types import SimpleNamespace

from harness.goals.delivery import (
    answer_delivery_issue,
    should_write_report,
    write_goal_report,
)


def _goal(**kwargs):
    data = {
        "id": "goal_1", "objective": "Backtest BTC strategies", "task_id": "task_1",
        "contract": {"taskType": "finance"},
    }
    data.update(kwargs)
    return SimpleNamespace(**data)


class _Artifacts:
    def __init__(self):
        self.calls = []

    def register_bytes(self, data, **kwargs):
        self.calls.append((data, kwargs))
        return SimpleNamespace(id="art_report", name=kwargs["name"])


def test_a_truncated_answer_cannot_satisfy_the_completion_gate():
    issue = answer_delivery_issue("...45 candidate strategies tested, on")
    assert "truncated" in issue


def test_an_empty_or_refusal_answer_is_not_a_deliverable():
    assert "empty" in answer_delivery_issue("")
    assert "refusal" in answer_delivery_issue(
        "I could not retrieve the data needed to answer."
    )


def test_a_finished_answer_passes():
    assert answer_delivery_issue(
        "Verdict: keep btc_r35_g200. It returned 18.4% after costs, with a "
        "1.21 Sharpe over 2015-2026; the other 44 candidates were rejected."
    ) == ""


def test_a_long_goal_report_is_persisted_and_referenced():
    artifacts = _Artifacts()
    service = SimpleNamespace(artifacts=artifacts)
    report = write_goal_report(
        service, _goal(), "run_1", "x" * 2_000, turn=3,
    )
    assert report is not None
    assert report["path"] == "artifact://art_report"
    assert artifacts.calls[0][1]["idempotency_key"] == "goal-report:goal_1:run_1"
    assert artifacts.calls[0][1]["metadata"]["turn"] == 3


def test_a_short_answer_needs_no_report():
    assert should_write_report(
        _goal(contract={"taskType": "other"}), "short", truncated=False,
    ) is False
