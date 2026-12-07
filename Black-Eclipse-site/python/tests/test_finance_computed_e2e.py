"""End-to-end: a contradicted `analysis_run` output is disclosed by the answer seam.

Runs the REAL `execute_run` with the REAL `analysis_run` tool (sandbox) and a
scripted model whose final answer states a different value. Asserts both the
user-visible caveat and the persisted `financeAnalysis.valueMismatches` that task
verification reads.
"""

from __future__ import annotations

import asyncio
import os
import tempfile

import pytest
from langchain_core.messages import AIMessage

from harness import graph as graph_module
from harness.analysis_tools import analysis_run, analysis_schema
from harness.code import sandbox as sandbox_mod
from harness.code.execution import interpreter_path
from harness.research.web_tools import (
    finance_calc,
    finance_growth,
    finance_metrics,
    finance_series,
    finance_valuation,
)
from harness.evaluation import runner as eval_runner
from harness.persistence import AgentMemoryStore
from harness.schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from harness.tools import ToolDefinition, ToolRegistry


def _has_analysis_runner() -> bool:
    """The computed-output test runs the real sandbox; skip where it is absent."""
    try:
        sandbox_mod.select_backend()
    except sandbox_mod.SandboxUnavailable:
        return False
    return bool(interpreter_path())


requires_analysis_runner = pytest.mark.skipif(
    not _has_analysis_runner(), reason="sandbox/interpreter unavailable",
)


class _Model:
    def __init__(self, call: dict, answer: str):
        self.call = call
        self.answer = answer
        self.called = False

    def bind_tools(self, tools):
        return self

    async def ainvoke(self, messages):
        if not self.called:
            self.called = True
            return AIMessage(content="", tool_calls=[{
                "id": "call_analysis", "name": self.call["name"],
                "args": self.call["args"],
            }])
        return AIMessage(content=self.answer)

    async def astream(self, messages):
        yield await self.ainvoke(messages)


def test_execute_run_discloses_a_contradicted_finance_metrics_output():
    registry = ToolRegistry()
    registry.register(ToolDefinition(
        name="finance_metrics", description="Compute a deterministic ratio/margin metric.",
        input_schema={
            "type": "object",
            "properties": {
                "metric": {"type": "string"},
                "inputs": {"type": "object"},
                "extra": {"type": "object"},
            },
            "required": ["metric", "inputs"],
        },
        handler=finance_metrics, permission="read", risk="low", timeout_ms=10_000,
    ))
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=["finance_metrics"], maxSteps=6,
    )
    request = RunRequest(
        runId="e2e_finance_metrics_output",
        input=RunInput(query="Compute the gross margin."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-metrics-e2e-"), "agent-memory.db")
    )
    model = _Model(
        {"name": "finance_metrics", "args": {
            "metric": "gross_margin",
            "inputs": {"gross_profit": 600, "revenue": 1000},
        }},
        "The gross margin is 40%.",
    )
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        result = asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    assert "computed result" in result.output
    assert "gross" in result.output.lower()
    assert result.research is not None
    mismatches = result.research.get("financeAnalysis", {}).get("valueMismatches") or []
    assert any("gross_margin" in item.lower() for item in mismatches)


def test_execute_run_discloses_a_contradicted_finance_growth_output():
    registry = ToolRegistry()
    registry.register(ToolDefinition(
        name="finance_growth", description="Compute deterministic growth.",
        input_schema={
            "type": "object",
            "properties": {
                "current": {"type": "number"}, "prior": {"type": "number"},
                "kind": {"type": "string"}, "years": {"type": "number"},
            },
            "required": ["current", "prior"],
        },
        handler=finance_growth, permission="read", risk="low", timeout_ms=10_000,
    ))
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=["finance_growth"], maxSteps=6,
    )
    request = RunRequest(
        runId="e2e_finance_growth_output",
        input=RunInput(query="Compute the 3-year CAGR."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-growth-e2e-"), "agent-memory.db")
    )
    model = _Model(
        {"name": "finance_growth", "args": {
            "current": 133.1, "prior": 100, "kind": "cagr", "years": 3,
        }},
        "The CAGR is 12%.",
    )
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        result = asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    assert "computed result" in result.output
    assert "cagr" in result.output.lower()
    assert result.research is not None
    mismatches = result.research.get("financeAnalysis", {}).get("valueMismatches") or []
    assert any("cagr" in item.lower() for item in mismatches)


def test_execute_run_discloses_a_contradicted_finance_valuation_output():
    registry = ToolRegistry()
    registry.register(ToolDefinition(
        name="finance_valuation", description="Compute WACC/DCF.",
        input_schema={
            "type": "object",
            "properties": {"kind": {"type": "string"}, "inputs": {"type": "object"}},
            "required": ["kind", "inputs"],
        },
        handler=finance_valuation, permission="read", risk="low", timeout_ms=10_000,
    ))
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=["finance_valuation"], maxSteps=6,
    )
    request = RunRequest(
        runId="e2e_finance_valuation_output",
        input=RunInput(query="Compute WACC."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-valuation-e2e-"), "agent-memory.db")
    )
    model = _Model(
        {"name": "finance_valuation", "args": {
            "kind": "wacc",
            "inputs": {
                "market_cap": 1000, "total_debt": 400, "risk_free_rate": 0.04,
                "beta": 1.1, "equity_risk_premium": 0.05,
                "cost_of_debt": 0.06, "tax_rate": 0.21,
            },
        }},
        "The WACC is 6%.",
    )
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        result = asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    assert "computed result" in result.output
    assert "wacc" in result.output.lower()
    assert result.research is not None
    mismatches = result.research.get("financeAnalysis", {}).get("valueMismatches") or []
    assert any("wacc" in item.lower() for item in mismatches)


def test_execute_run_discloses_a_contradicted_finance_series_output():
    registry = ToolRegistry()
    registry.register(ToolDefinition(
        name="finance_series", description="Compute a deterministic time-series metric.",
        input_schema={
            "type": "object",
            "properties": {
                "metric": {"type": "string"},
                "observations": {"type": "array"},
                "input": {"type": "string"},
                "options": {"type": "object"},
            },
            "required": ["metric", "observations"],
        },
        handler=finance_series, permission="read", risk="low", timeout_ms=10_000,
    ))
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=["finance_series"], maxSteps=6,
    )
    request = RunRequest(
        runId="e2e_finance_series_output",
        input=RunInput(query="Compute the maximum drawdown."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-series-e2e-"), "agent-memory.db")
    )
    prices = [{"date": f"2024-{i + 1:02d}", "value": value}
              for i, value in enumerate([100, 120, 90, 110, 80, 95])]
    model = _Model(
        {"name": "finance_series", "args": {
            "metric": "max_drawdown", "observations": prices, "input": "prices",
        }},
        "The max drawdown is 20%.",
    )
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        result = asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    assert "computed result" in result.output
    assert "drawdown" in result.output.lower()
    assert result.research is not None
    mismatches = result.research.get("financeAnalysis", {}).get("valueMismatches") or []
    assert any("max_drawdown" in item.lower() for item in mismatches)


def test_execute_run_discloses_a_contradicted_finance_calc_output():
    registry = ToolRegistry()
    registry.register(ToolDefinition(
        name="finance_calc", description="Compute one deterministic business metric.",
        input_schema={
            "type": "object",
            "properties": {"metric": {"type": "string"}, "inputs": {"type": "object"}},
            "required": ["metric", "inputs"],
        },
        handler=finance_calc, permission="read", risk="low", timeout_ms=10_000,
    ))
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=["finance_calc"], maxSteps=6,
    )
    request = RunRequest(
        runId="e2e_finance_calc_output",
        input=RunInput(query="Compute the P/E ratio."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-calc-e2e-"), "agent-memory.db")
    )
    model = _Model(
        {"name": "finance_calc", "args": {
            "metric": "pe", "inputs": {"price": 100, "eps": 5},
        }},
        "The PE ratio is 30.",
    )
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        result = asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    assert "computed result" in result.output
    assert "pe" in result.output.lower()
    assert result.research is not None
    mismatches = result.research.get("financeAnalysis", {}).get("valueMismatches") or []
    assert any("pe" in item.lower() for item in mismatches)


@requires_analysis_runner
def test_execute_run_discloses_a_contradicted_computed_output():
    registry = ToolRegistry()
    registry.register(ToolDefinition(
        name="analysis_run", description="Compute in the analysis sandbox.",
        input_schema=analysis_schema(), handler=analysis_run,
        permission="read", risk="low", timeout_ms=30_000,
    ))
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent.", tools=["analysis_run"], maxSteps=6,
    )
    request = RunRequest(
        runId="e2e_computed_output",
        input=RunInput(query="Compute the Sharpe ratio."),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model="benchmark", base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
        analysisEnabled=True,
    )
    store = AgentMemoryStore(
        os.path.join(tempfile.mkdtemp(prefix="be-computed-e2e-"), "agent-memory.db")
    )
    model = _Model(
        {"name": "analysis_run", "args": {
            "purpose": "compute sharpe",
            "source": "result = {'sharpe_ratio': 0.8}",
        }},
        "The Sharpe ratio is 1.2.",
    )
    eval_runner.install_model_seam()
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001
    try:
        result = asyncio.run(graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), store,
        ))
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001

    assert "computed result" in result.output
    assert "sharpe" in result.output.lower()
    assert result.research is not None
    mismatches = result.research.get("financeAnalysis", {}).get("valueMismatches") or []
    assert any("sharpe" in item.lower() for item in mismatches)
