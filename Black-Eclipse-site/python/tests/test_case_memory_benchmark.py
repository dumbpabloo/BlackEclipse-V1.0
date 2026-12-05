"""Frozen A/B for case-context injection — the adoption gate, not a claim.

The benchmark is a deterministic simulator through the REAL graph; these tests
pin the honesty rules: a gain needs recall to correct the procedure, the control
must not move, the retrieval cost must stay inside budget, and a neutral result
must NOT be adopted.
"""

from __future__ import annotations

from harness.evaluation.case_memory_benchmark import (
    ADOPTION_QUALITY_MARGIN,
    FROZEN_TASKS,
    LIVE_ADVERSARIAL_TASKS,
    LIVE_HARD_TASKS,
    LIVE_LOCAL_TASKS,
    LIVE_TASKS,
    RETRIEVAL_BUDGET_MS,
    TaskReport,
    Variant,
    _live_coverage,
    _numeric_correct,
    _requested_tools,
    adoption_verdict,
    run_frozen_suite,
    run_live_suite,
    run_task,
)


def _variant(name: str, score: float, *, control: bool = False) -> Variant:
    return Variant(
        name=name, tool_calls=[], sequence_accuracy=score, exact=score == 1.0,
        wall_ms=10.0, status="completed",
    )


def _report(without: float, with_case: float, *, control: bool = False,
            retrieval_ms: float = 0.1, chars: int = 500) -> TaskReport:
    return TaskReport(
        task_id="t", task="task", control=control,
        without_case=_variant("without_case", without),
        with_case=_variant("with_case", with_case),
        cost={"retrievalMs": retrieval_ms, "injectedChars": chars},
    )


def test_frozen_suite_adopts_when_recall_corrects_the_procedure():
    report = run_frozen_suite()
    assert report["simulated"] is True
    assert report["verdict"]["liveModelQuality"] == "unmeasured"
    assert report["verdict"]["adopted"] is True
    assert report["verdict"]["qualityDelta"] > ADOPTION_QUALITY_MARGIN

    for task in report["tasks"]:
        if task["control"]:
            assert task["qualityDelta"] == 0.0
            assert task["withCase"]["caseVisible"] is False
        else:
            assert task["qualityDelta"] > 0.0
            assert task["withCase"]["caseVisible"] is True
            assert task["withCase"]["sequenceAccuracy"] == 1.0
        assert task["cost"]["retrievalMs"] <= RETRIEVAL_BUDGET_MS


def test_control_task_is_measured_as_equal():
    control = next(task for task in FROZEN_TASKS if task.seed_query is None)
    report = run_task(control)
    assert report.control is True
    assert report.cost["injectedChars"] == 0
    assert report.with_case.sequence_accuracy == report.without_case.sequence_accuracy


def test_verdict_rejects_a_control_regression():
    verdict = adoption_verdict([
        _report(0.33, 1.0),
        _report(1.0, 0.5, control=True),
    ])
    assert verdict["adopted"] is False
    assert verdict["controlRegression"] is True
    assert "CONTROL regressed" in verdict["reason"]


def test_verdict_rejects_a_budget_overrun():
    verdict = adoption_verdict([_report(0.33, 1.0, retrieval_ms=100.0)])
    assert verdict["adopted"] is False
    assert verdict["withinBudget"] is False

    too_long = adoption_verdict([_report(0.33, 1.0, chars=5_000)])
    assert too_long["adopted"] is False


def test_verdict_rejects_a_neutral_result():
    verdict = adoption_verdict([_report(0.5, 0.5)])
    assert verdict["adopted"] is False
    assert verdict["qualityDelta"] == 0.0


def test_verdict_is_unmeasured_when_an_arm_does_not_complete():
    report = _report(0.33, 1.0)
    report.with_case.status = "failed"
    verdict = adoption_verdict([report])
    assert verdict["adopted"] is False
    assert "unmeasured" in verdict["reason"]


def test_live_tier_is_unmeasured_without_a_runtime():
    report = run_live_suite(None)
    assert report["status"] == "unmeasured"
    assert report["liveModelQuality"] == "unmeasured"
    assert "no live service" in report["reason"]


def test_numeric_grade_accepts_the_correct_value_and_rejects_a_wrong_one():
    assert _numeric_correct("The Sortino ratio is 10.36.", (10.3563, 50.6349)) == 1.0
    assert _numeric_correct("Sortino: 50.63", (10.3563, 50.6349)) == 1.0
    assert _numeric_correct("The Sortino ratio is 12.0.", (10.3563, 50.6349)) == 0.0
    # A prose drawdown may omit the negative sign.
    assert _numeric_correct("Max drawdown: 33.33%.", (-33.3333,)) == 1.0
    assert _numeric_correct("no number here", (10.0,)) == 0.0
    assert _numeric_correct("anything", ()) is None


def test_requested_tools_resolve_a_lazy_tool_invoke_target():
    events = [
        {"type": "tool.requested", "data": {"name": "tool_search"}},
        {"type": "tool.requested", "data": {"name": "tool_invoke"}},
        {"type": "tool.completed", "data": {
            "name": "tool_invoke",
            "card": {"fields": [{"label": "name", "value": "finance_calc"}]},
        }},
        {"type": "tool.requested", "data": {"name": "finance_metrics"}},
    ]
    assert _requested_tools(events) == ["finance_calc", "finance_metrics"]


def test_live_adversarial_tasks_require_the_time_series_tool():
    assert LIVE_ADVERSARIAL_TASKS
    for task in LIVE_ADVERSARIAL_TASKS:
        assert task.required
        assert "finance_calc" not in task.expected
    assert {tool for task in LIVE_ADVERSARIAL_TASKS for tool in task.required} == {
        "finance_series", "calculate_drawdown",
    }


def test_live_hard_tasks_require_a_catalogue_lookup_first():
    assert LIVE_HARD_TASKS
    for task in LIVE_HARD_TASKS:
        assert task.expected[0] == "finance_metric_catalog"
        assert set(task.expected) <= {
            "finance_metric_catalog", "finance_calc", "finance_metrics",
        }


def test_live_local_tasks_use_bridge_free_real_tools():
    canonical = {tool for task in LIVE_LOCAL_TASKS for tool in task.expected}
    assert canonical == {"finance_calc", "finance_metrics"}


def test_model_settings_resolve_from_the_front_door_env(monkeypatch):
    from harness.evaluation.case_memory_benchmark import model_settings_from_env

    assert model_settings_from_env() is None
    monkeypatch.setenv("ECLIPSE_SKILL_EVAL_MODEL", "opencode-go:deepseek-v4.1-flash")
    monkeypatch.setenv("ECLIPSE_SKILL_EVAL_API_KEY", "secret-not-printed")
    monkeypatch.setenv("ECLIPSE_SKILL_EVAL_BASE_URL", "https://opencode.ai/inference/go/openai/v1")
    settings = model_settings_from_env()
    assert settings is not None
    assert settings.provider == "opencode-go"
    assert settings.model == "deepseek-v4.1-flash"
    assert settings.api_key == "secret-not-printed"
    assert settings.base_url.endswith("/v1")


def test_live_coverage_accepts_equivalent_tools():
    task = LIVE_TASKS[0]
    assert _live_coverage(task.expected, []) == 0.0
    assert _live_coverage(task.expected, [
        "financial_resolve_entity", "market_get_ohlcv", "finance_series",
    ]) == 1.0
    assert _live_coverage(task.expected, ["financial_resolve_entity"]) == 1 / 3


def test_suite_is_deterministic_in_quality():
    first = run_frozen_suite()
    second = run_frozen_suite()
    assert first["verdict"]["qualityDelta"] == second["verdict"]["qualityDelta"]
    assert first["verdict"]["adopted"] == second["verdict"]["adopted"]
    assert [t["qualityDelta"] for t in first["tasks"]] == [
        t["qualityDelta"] for t in second["tasks"]
    ]
