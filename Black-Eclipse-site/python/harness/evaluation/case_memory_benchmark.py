"""Frozen A/B: does case-context injection improve a task's tool procedure?

`delegate_benchmark.py` compares two orchestration paths. This module does the
same for CASE MEMORY: the SAME frozen tasks run through the REAL
`execute_run` graph twice, and the only axis that changes is whether
`_case_context` injects a verified prior tool trajectory.

Honesty rules (the same discipline as `delegate_benchmark`):

  * the model is a deterministic simulator, not a provider. It follows the
    injected worked shape when one is present and a fixed naive order otherwise,
    so the comparison measures whether RECALL CORRECTS A KNOWN PROCEDURE FAILURE
    (compute-before-fetch), not live model quality;
  * the report says `simulated: true` and publishes live-model quality as
    `unmeasured` — never a fabricated provider number;
  * a CONTROL task with no seeded case must show zero delta; if it does not, the
    gain is not attributable to recall and the verdict is `adopted: false`;
  * the feature is adopted only when quality rises, the control is unchanged,
    and the retrieval cost stays inside a fixed budget. An unmeasured/neutral
    result keeps the feature off — no benefit is assumed.
"""

from __future__ import annotations

import asyncio
import difflib
import os
import re
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

from ..events import EventBus
from ..persistence import AgentMemoryStore
from ..schemas import AgentConfig, ModelSettings, RunInput, RunRequest
from ..tools import ToolContext, ToolDefinition, ToolRegistry
from . import runner as eval_runner
from ..eclipse_memory.cases import MemoryCaseStore
from ..eclipse_memory.store import EclipseMemoryStore
from ..graph_context import _case_context

#: Retrieval cost budgets. A case block is a convenience: it must be cheap and
#: bounded, or it is not worth the prompt it occupies.
RETRIEVAL_BUDGET_MS = 50.0
INJECTION_CHAR_BUDGET = 1_200

#: A quality gain must clear this absolute sequence-accuracy delta.
ADOPTION_QUALITY_MARGIN = 0.01

_ANSWER = "Benchmark answer: the requested measure is reported."

#: Each live arm is bounded. A hung provider/tool loop must become an honest
#: `unmeasured` row, never an indefinite benchmark process.
LIVE_TASK_TIMEOUT_S = float(
    os.environ.get("ECLIPSE_CASE_MEMORY_LIVE_TIMEOUT_S") or 180.0
)


@dataclass(frozen=True)
class BenchTool:
    """One deterministic no-op tool; the benchmark grades its NAME and order."""

    name: str


@dataclass(frozen=True)
class CaseTask:
    id: str
    prompt: str
    entity: Optional[str]
    expected: tuple[str, ...]          # the correct, dependency-ordered chain
    naive: tuple[str, ...]             # compute-before-fetch: the known failure
    seed_query: Optional[str] = None   # None = CONTROL task (no case seeded)
    note: str = ""
    #: Tools the answer MUST use, when the case's recorded chain contains
    #: optional steps (e.g. a catalogue lookup) that the model may legitimately
    #: skip. Empty = grade the whole `expected` chain.
    required: tuple[str, ...] = ()
    #: Correct numeric answer(s), computed offline with the SAME engine. More
    #: than one when a legitimate convention choice changes the value (e.g.
    #: Sortino annualized daily vs monthly). Empty = no numeric grade.
    expected_values: tuple[float, ...] = ()
    value_tolerance: float = 0.03


#: Frozen, offline, small. `naive` is deliberately the dependency-violating
#: order an unstructured ReAct step produces; the case records the correct one.
FROZEN_TASKS: tuple[CaseTask, ...] = (
    CaseTask(
        id="vol_aapl",
        prompt="Compute the 20-day volatility for AAPL during 2024.",
        entity="AAPL",
        expected=("bench_resolve", "bench_prices", "bench_series"),
        naive=("bench_series", "bench_prices", "bench_resolve"),
        seed_query="What was AAPL's 20-day price volatility in 2024?",
        note="compute-before-fetch (the paper's temporal-misalignment failure)",
    ),
    CaseTask(
        id="pe_msft",
        prompt="Calculate MSFT's trailing P/E as of 2024-12-31.",
        entity="MSFT",
        expected=("bench_resolve", "bench_fundamentals", "bench_calc"),
        naive=("bench_calc", "bench_fundamentals", "bench_resolve"),
        seed_query="MSFT trailing P/E at the end of 2024",
        note="calculate-before-retrieve",
    ),
    CaseTask(
        id="yield_curve",
        prompt="Show the US 10-year Treasury yield curve for 2024.",
        entity=None,
        expected=("bench_resolve", "bench_macro", "bench_series"),
        naive=("bench_series", "bench_macro", "bench_resolve"),
        seed_query="US 10-year Treasury yield during 2024",
        note="series-before-macro",
    ),
    CaseTask(
        id="control_note",
        prompt="Summarise the attached note.",
        entity=None,
        expected=("bench_read", "bench_summarize"),
        naive=("bench_read", "bench_summarize"),
        seed_query=None,
        note="CONTROL: no case seeded; both variants must be equal",
    ),
)

_ALL_TOOLS = (
    "bench_resolve", "bench_prices", "bench_series", "bench_fundamentals",
    "bench_calc", "bench_macro", "bench_read", "bench_summarize",
)


def _registry() -> ToolRegistry:
    registry = ToolRegistry()

    async def _noop(_args: dict[str, Any], _ctx: ToolContext) -> tuple[str, Any]:
        return "ok", {"ok": True}

    for name in _ALL_TOOLS:
        registry.register(ToolDefinition(
            name=name,
            description="A deterministic no-op step used only by the benchmark.",
            input_schema={"type": "object", "properties": {}, "additionalProperties": False},
            handler=_noop, permission="read", risk="low", timeout_ms=5_000,
        ))
    return registry


class _CaseModel:
    """A deterministic model: follow the injected shape, else the naive order.

    The model only produces the NEXT tool call in its chosen chain, then a final
    answer. It reads the real message list, so the case block must actually have
    reached the prompt for the `with_case` arm to choose the expected chain.
    """

    def __init__(self, task: CaseTask, *, use_case: bool) -> None:
        self.task = task
        self.use_case = use_case
        self.bound_tools: Any = None
        self.case_visible = False
        self.chain: tuple[str, ...] = task.naive
        self._step = 0

    def bind_tools(self, tools: Any) -> "_CaseModel":
        self.bound_tools = tools
        return self

    async def ainvoke(self, messages: Any) -> Any:
        from langchain_core.messages import AIMessage  # noqa: PLC0415

        if not self._step:
            text = "\n".join(
                str(getattr(m, "content", "") or "")
                for m in (messages if isinstance(messages, list) else [])
            )
            self.case_visible = "Prior worked cases" in text
            if self.use_case and self.case_visible:
                self.chain = self.task.expected
        if self._step < len(self.chain):
            name = self.chain[self._step]
            self._step += 1
            return AIMessage(content="", tool_calls=[{
                "id": f"bench_{self.task.id}_{self._step}",
                "name": name, "args": {},
            }])
        return AIMessage(content=_ANSWER)

    async def astream(self, messages: Any):  # noqa: ANN201
        yield await self.ainvoke(messages)


class _StubMemory:
    """The minimum `_case_context`/`execute_run` need; no real memory service.

    The benchmark asks one question (does the case block change the procedure),
    so the broader memory pillars are deliberately inert here. Any method they
    probe is absent and fails closed in the production code's own try/except.
    """

    class _Policy:
        def get(self, key: str, default: Any = None) -> Any:
            return True if key == "memory_enabled" else default

        def get_all(self) -> dict[str, Any]:
            return {"memory_enabled": True}

    def __init__(self, store: EclipseMemoryStore) -> None:
        self.store = store
        self.policy = self._Policy()


@dataclass
class Variant:
    name: str
    tool_calls: list[str] = field(default_factory=list)
    sequence_accuracy: float = 0.0
    exact: bool = False
    wall_ms: float = 0.0
    status: str = ""
    error: Optional[str] = None
    case_visible: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "variant": self.name,
            "toolCalls": self.tool_calls,
            "sequenceAccuracy": round(self.sequence_accuracy, 4),
            "exact": self.exact,
            "wallMs": round(self.wall_ms, 2),
            "status": self.status,
            "error": self.error,
            "caseVisible": self.case_visible,
        }


def _sequence_accuracy(expected: tuple[str, ...], actual: list[str]) -> float:
    if not expected:
        return 1.0
    matcher = difflib.SequenceMatcher(a=list(expected), b=actual, autojunk=False)
    matched = sum(block.size for block in matcher.get_matching_blocks())
    return matched / len(expected)


def _tmp(path: str) -> str:
    return os.path.join(tempfile.mkdtemp(prefix="be-case-ab-"), path)


def _seed(task: CaseTask) -> Optional[EclipseMemoryStore]:
    """A temp case store seeded with the task's verified trajectory (not control)."""
    if not task.seed_query:
        return None
    store = EclipseMemoryStore(_tmp("eclipse-memory.db"))
    MemoryCaseStore(store).capture(
        query=task.seed_query,
        entity=task.entity,
        tools=[{"name": name, "ok": True} for name in task.expected],
        outcome="verified",
        run_id=f"seed_{task.id}",
    )
    return store


async def _run(task: CaseTask, *, use_case: bool) -> tuple[Variant, Optional[EclipseMemoryStore]]:
    eval_runner.install_model_seam()
    case_store = _seed(task) if use_case else None
    memory = _StubMemory(case_store) if case_store is not None else None

    run_store = AgentMemoryStore(_tmp("agent-memory.db"))
    registry = _registry()
    agent = AgentConfig(
        id="evaluation-agent", name="Evaluation Agent",
        systemPrompt="Benchmark agent. Use the available tools exactly as scripted.",
        tools=list(registry.names()), maxSteps=12, maxToolCalls=50,
    )
    request = RunRequest(
        runId=f"caseab_{task.id}_{'with' if use_case else 'without'}",
        input=RunInput(query=task.prompt, ticker=task.entity or ""),
        agent=agent,
        modelSettings=ModelSettings(
            provider="ollama", model=f"benchmark-{'with' if use_case else 'without'}",
            base_url="http://localhost:11434/v1",
        ),
        callbackBaseUrl="http://localhost:3000", liveSurface=False,
    )
    model = _CaseModel(task, use_case=use_case)
    bus = EventBus()
    events: list[dict[str, Any]] = []
    bus.subscribe(events.append)
    token = eval_runner._MODEL_OVERRIDE.set(model)  # noqa: SLF001 - the eval seam
    started = time.monotonic()
    status, error = "", None
    try:
        result = await eval_runner.graph_module.execute_run(
            request, registry, eval_runner._UnavailableBridge(), run_store,
            bus=bus, memory_service=memory,
        )
        status = str(getattr(result, "status", "") or "")
        raw_error = getattr(result, "error", None)
        error = raw_error.get("message") if isinstance(raw_error, dict) else raw_error
    except Exception as exc:  # noqa: BLE001 - a crashed trial is a real outcome
        status, error = "failed", str(exc)
    finally:
        eval_runner._MODEL_OVERRIDE.reset(token)  # noqa: SLF001
    wall_ms = (time.monotonic() - started) * 1000.0
    calls = [
        str(event.get("data", {}).get("name") or event.get("data", {}).get("tool"))
        for event in events if event.get("type") == "tool.requested"
    ]
    calls = [name for name in calls if name and name != "None"]
    variant = Variant(
        name="with_case" if use_case else "without_case",
        tool_calls=calls,
        sequence_accuracy=_sequence_accuracy(task.expected, calls),
        exact=(tuple(calls) == task.expected),
        wall_ms=wall_ms,
        status=status,
        error=str(error) if error else None,
        case_visible=model.case_visible,
    )
    return variant, case_store


def _measure_cost(case_store: Optional[EclipseMemoryStore], task: CaseTask) -> dict[str, Any]:
    """The REAL retrieval + render cost the injection pays (no model call)."""
    if case_store is None:
        return {"retrievalMs": 0.0, "injectedChars": 0, "cases": 0}
    from ..schemas import ModelSettings  # noqa: PLC0415
    from types import SimpleNamespace  # noqa: PLC0415

    request = SimpleNamespace(
        runId=f"cost_{task.id}",
        command=None,
        input=SimpleNamespace(query=task.prompt, ticker=task.entity or ""),
        modelSettings=ModelSettings(provider="ollama", model="cost"),
    )

    iterations = 20

    async def _go(*, timed: bool) -> tuple[str, float]:
        emitter = _NullEmitter()
        service = _StubMemory(case_store)
        block = ""
        # `perf_counter` (not `monotonic`: ~15.6 ms ticks on Windows) inside the
        # loop excludes `asyncio.run` startup and reports the real retrieval cost.
        started = time.perf_counter() if timed else 0.0
        for _ in range(iterations):
            block = await _case_context(request, service, emitter)
        elapsed_ms = (time.perf_counter() - started) * 1000.0 if timed else 0.0
        return block, elapsed_ms

    # Warm the lazy imports once, then time the steady-state loop.
    asyncio.run(_go(timed=False))
    block, elapsed_ms = asyncio.run(_go(timed=True))
    return {
        "retrievalMs": round(elapsed_ms / iterations, 3),
        "iterations": iterations,
        "injectedChars": len(block),
        "cases": 1 if block else 0,
    }


class _NullEmitter:
    async def emit(self, name: str, data: Any = None) -> None:
        return None


@dataclass
class TaskReport:
    task_id: str
    task: str
    control: bool
    without_case: Variant
    with_case: Variant
    cost: dict[str, Any]
    note: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "taskId": self.task_id, "task": self.task, "control": self.control,
            "withoutCase": self.without_case.to_dict(),
            "withCase": self.with_case.to_dict(),
            "qualityDelta": round(
                self.with_case.sequence_accuracy - self.without_case.sequence_accuracy, 4
            ),
            "cost": self.cost, "note": self.note,
        }


def run_task(task: CaseTask) -> TaskReport:
    # This benchmark IS the case-memory experiment, so it turns the feature on
    # explicitly; production defaults it off until the live tier shows a gain.
    previous = os.environ.get("HARNESS_CASE_MEMORY")
    os.environ["HARNESS_CASE_MEMORY"] = "on"
    try:
        without, _ = asyncio.run(_run(task, use_case=False))
        with_case, case_store = asyncio.run(_run(task, use_case=True))
        return TaskReport(
            task_id=task.id, task=task.prompt, control=task.seed_query is None,
            without_case=without, with_case=with_case,
            cost=_measure_cost(case_store, task), note=task.note,
        )
    finally:
        if previous is None:
            os.environ.pop("HARNESS_CASE_MEMORY", None)
        else:
            os.environ["HARNESS_CASE_MEMORY"] = previous


def adoption_verdict(reports: list[TaskReport]) -> dict[str, Any]:
    """Adopt only on a real quality gain, an unchanged control, and cheap recall."""
    measured = [r for r in reports if r.with_case.status == "completed"
                and r.without_case.status == "completed"]
    if len(measured) != len(reports):
        return {
            "adopted": False,
            "reason": "unmeasured: at least one arm did not complete",
            "liveModelQuality": "unmeasured",
        }
    quality = sum(r.with_case.sequence_accuracy - r.without_case.sequence_accuracy
                  for r in measured) / len(measured)
    controls = [r for r in measured if r.control]
    control_regression = any(
        r.with_case.sequence_accuracy < r.without_case.sequence_accuracy for r in controls
    )
    retrieval_ms = max((r.cost.get("retrievalMs") or 0.0) for r in measured)
    chars = max((r.cost.get("injectedChars") or 0) for r in measured)
    within_budget = retrieval_ms <= RETRIEVAL_BUDGET_MS and chars <= INJECTION_CHAR_BUDGET
    adopted = (
        quality > ADOPTION_QUALITY_MARGIN
        and not control_regression
        and within_budget
    )
    reasons: list[str] = []
    reasons.append(f"quality delta {quality:+.1%} (needs >{ADOPTION_QUALITY_MARGIN:.0%})")
    if control_regression:
        reasons.append("CONTROL regressed: the gain is not attributable to recall")
    reasons.append(
        f"retrieval {retrieval_ms:.1f} ms / {chars} chars "
        f"(budget {RETRIEVAL_BUDGET_MS:.0f} ms / {INJECTION_CHAR_BUDGET})"
    )
    return {
        "adopted": adopted,
        "reason": "; ".join(reasons),
        "qualityDelta": round(quality, 4),
        "controlRegression": control_regression,
        "retrievalMsMax": retrieval_ms,
        "injectedCharsMax": chars,
        "withinBudget": within_budget,
        "liveModelQuality": "unmeasured",
    }


def run_frozen_suite() -> dict[str, Any]:
    reports = [run_task(task) for task in FROZEN_TASKS]
    return {
        "simulated": True,
        "benchmark": "case_memory_v1",
        "note": (
            "Deterministic simulator through the REAL execute_run graph. Measures "
            "whether case recall corrects a known procedure failure; it is not a "
            "provider/model measurement."
        ),
        "tasks": [report.to_dict() for report in reports],
        "verdict": adoption_verdict(reports),
    }


# ── Live tier: the real service + a real model ─────────────────────────────
#
# The deterministic suite proves the MECHANISM. This tier answers the separate
# question the mechanism cannot: does a real model, on real tools, produce a
# better procedure when the case block is present? It is measurement-only — it
# reports the delta and never auto-adopts, because a live run has no frozen
# control and its tool choice is not scripted.

#: Real-tool tasks. `expected` names a canonical tool; `aliases` allows a
#: legitimate equivalent the model may choose, so coverage is not vendor-locked.
LIVE_TASKS: tuple[CaseTask, ...] = (
    CaseTask(
        id="live_vol_aapl",
        prompt="Compute AAPL's 20-day historical volatility over the last 60 trading days and show the value.",
        entity="AAPL",
        expected=("financial_resolve_entity", "get_historical_prices", "finance_series"),
        naive=(),
        seed_query="AAPL 20-day historical volatility over 60 trading days",
        note="real tools; coverage accepts equivalent price-series tools",
    ),
    CaseTask(
        id="live_pe_msft",
        prompt="What is MSFT's trailing P/E right now? Give the value and its as-of date.",
        entity="MSFT",
        expected=("financial_resolve_entity", "get_fundamentals", "finance_metrics"),
        naive=(),
        seed_query="MSFT trailing P/E right now with as-of date",
        note="real tools; coverage accepts equivalent fundamentals tools",
    ),
)

#: Bridge-free live tasks. `finance_calc` / `finance_metrics` are deterministic
#: and local, so the production service can run them WITHOUT the Next data
#: bridge. This measures case-context on a real model and real tools now; the
#: market tasks above need the front-door bridge and are opt-in.
LIVE_LOCAL_TASKS: tuple[CaseTask, ...] = (
    CaseTask(
        id="live_gross_margin",
        prompt=(
            "Compute the gross margin for revenue 1000 and COGS 600 with finance_calc. "
            "Then compute the net margin for net income 120 and revenue 1000 with "
            "finance_metrics. Report both percentages."
        ),
        entity=None,
        expected=("finance_calc", "finance_metrics"),
        naive=(),
        seed_query="gross margin revenue 1000 COGS 600 then net margin net income 120 revenue 1000",
        note="bridge-free; both tools are deterministic and local",
    ),
    CaseTask(
        id="live_roe_eps",
        prompt=(
            "Compute ROE for net income 100 and equity 500 with finance_metrics. "
            "Then compute EPS for net income 100 and shares 50 with finance_calc. "
            "Report both values."
        ),
        entity=None,
        expected=("finance_metrics", "finance_calc"),
        naive=(),
        seed_query="ROE net income 100 equity 500 then EPS net income 100 shares 50",
        note="bridge-free; reverse order of the other task",
    ),
)

#: Harder bridge-free live tasks: a catalogue lookup is required BEFORE a
#: calculation, so a naive "compute first" plan loses sequence accuracy. Still
#: local (no data bridge), real tools, real model.
LIVE_HARD_TASKS: tuple[CaseTask, ...] = (
    CaseTask(
        id="live_margin_bundle",
        prompt=(
            "For revenue 1000, COGS 600 and net income 120: FIRST confirm the gross-margin "
            "and net-margin formulas and their required inputs in the metric catalogue, "
            "THEN compute the gross margin with finance_calc and the net margin with "
            "finance_metrics. Report both percentages."
        ),
        entity=None,
        expected=("finance_metric_catalog", "finance_calc", "finance_metrics"),
        naive=(),
        seed_query="confirm gross and net margin formulas in the catalogue then compute revenue 1000 COGS 600 net income 120",
        note="catalogue-before-calculation; three-step order",
    ),
    CaseTask(
        id="live_cagr_pe",
        prompt=(
            "Revenue was 100 in year 0 and 133.1 in year 3. FIRST look up the CAGR "
            "definition and required inputs in the metric catalogue, THEN compute the "
            "3-year CAGR with finance_calc. Then compute the P/E for a stock priced at "
            "100 with EPS 5, also with finance_calc."
        ),
        entity=None,
        expected=("finance_metric_catalog", "finance_calc"),
        naive=(),
        seed_query="look up CAGR definition and inputs then compute 100 to 133.1 over 3 years and P/E price 100 EPS 5",
        note="catalogue-before-calculation; two calculations after the lookup",
    ),
)

#: Adversarial bridge-free tasks: the tool choice is non-obvious. A naive plan
#: tends to reach for `finance_calc` (closed-form) or `finance_metrics` (ratios)
#: when the metric is a TIME SERIES and only `finance_series` can compute it.
LIVE_ADVERSARIAL_TASKS: tuple[CaseTask, ...] = (
    CaseTask(
        id="live_sortino",
        prompt=(
            "Compute the Sortino ratio for these five monthly returns (decimals): "
            "[0.02, -0.01, 0.03, 0.00, 0.04], with a risk-free rate of 0.005. "
            "Report the value."
        ),
        entity=None,
        expected=("finance_metric_catalog", "finance_series"),
        naive=(),
        seed_query="Sortino ratio monthly returns 0.02 -0.01 0.03 0.00 0.04 risk-free 0.005",
        note="time-series metric; closed-form tools cannot compute it",
        required=("finance_series",),
        # Engine output for input=returns, rf=0.005: monthly 10.3563, daily 50.6349.
        expected_values=(10.356310295626388, 50.634865619199765),
    ),
    CaseTask(
        id="live_max_drawdown",
        prompt=(
            "Compute the maximum drawdown of this price series: "
            "[100, 120, 90, 110, 80, 95]. Report the value."
        ),
        entity=None,
        expected=("finance_metric_catalog", "calculate_drawdown"),
        naive=(),
        seed_query="maximum drawdown price series 100 120 90 110 80 95",
        note="drawdown has its own deterministic tool; catalogue is optional",
        required=("calculate_drawdown",),
        # Engine output on the supplied price path: 120 peak -> 80 trough = -33.33%.
        expected_values=(-33.333333333333336,),
    ),
)

#: Argument keys a real verified run records for these tools (names only). The
#: live fixture seeds them so the with-case arm sees the CONVENTION, exactly as a
#: captured run would after `tool.requested.argumentKeys` landed.
_CASE_ARG_KEYS: dict[str, tuple[str, ...]] = {
    "finance_calc": ("inputs", "metric"),
    "finance_metrics": ("inputs", "metric"),
    "finance_series": ("input", "metric", "observations", "options"),
    "calculate_drawdown": ("prices",),
}

_ALIASES: dict[str, frozenset[str]] = {
    "calculate_drawdown": frozenset({"calculate_drawdown", "finance_series"}),
    "get_historical_prices": frozenset({"get_historical_prices", "market_get_ohlcv", "get_ohlcv"}),
    "get_fundamentals": frozenset({
        "get_fundamentals", "fundamentals_get_financials", "fundamentals_get_company_profile",
    }),
    "finance_metrics": frozenset({"finance_metrics", "finance_calc", "finance_series"}),
}


def _live_coverage(expected: tuple[str, ...], used: list[str]) -> float:
    if not expected:
        return 0.0
    have = set(used)
    hit = 0
    for name in expected:
        accepted = _ALIASES.get(name, frozenset({name}))
        if have & set(accepted):
            hit += 1
    return hit / len(expected)


def _requested_tools(events: list[dict[str, Any]]) -> list[str]:
    """The tools that actually ran, resolving a `tool_invoke` target from its card.

    Progressive disclosure routes the real call through `tool_invoke`; grading the
    dispatcher would score every lazily-bound run as zero. `tool_search` is
    discovery, not procedure, and is excluded.
    """
    used: list[str] = []
    for event in events:
        data = event.get("data") or {}
        if event.get("type") == "tool.requested":
            name = str(data.get("name") or "")
            if name and name not in ("tool_search", "tool_invoke"):
                used.append(name)
        elif event.get("type") == "tool.completed" and data.get("name") == "tool_invoke":
            for field in (data.get("card") or {}).get("fields") or []:
                if field.get("label") == "name" and field.get("value"):
                    used.append(str(field["value"]))
    return used


_NUMBER_RE = re.compile(r"-?\d+(?:\.\d+)?")


def _numeric_correct(
    output: str, expected: tuple[float, ...], tolerance: float = 0.03,
) -> Optional[float]:
    """1.0 when the answer states one of the engine's correct values.

    Accepts the sign flip a prose drawdown sometimes uses ("33.3% drawdown" vs
    "-33.3%") and a relative tolerance for rounding. None when the task declares
    no expected value (unmeasured, never a fabricated 0).
    """
    if not expected:
        return None
    text = str(output or "").replace(",", "")
    numbers = [float(match) for match in _NUMBER_RE.findall(text)]
    for target in expected:
        scale = max(abs(target), 1e-9)
        for number in numbers:
            if (
                abs(number - target) <= tolerance * scale
                or abs(abs(number) - abs(target)) <= tolerance * scale
            ):
                return 1.0
    return 0.0


def _live_task(task: CaseTask):
    from types import SimpleNamespace  # noqa: PLC0415

    return SimpleNamespace(id=task.id, name=task.prompt, input={"prompt": task.prompt})


def run_live_suite(
    service: Any, model_settings: Any = None, *,
    tasks: Optional[tuple[CaseTask, ...]] = None,
) -> dict[str, Any]:
    """Matched live A/B through the production service and a real model.

    Returns `status: "unmeasured"` (with the real reason) when the service or
    provider is unavailable — never a fabricated delta. A configured live model
    runs each task with `HARNESS_CASE_MEMORY` off then on and reports tool
    COVERAGE against the real expected tools (aliases accepted), completion, and
    the per-task delta. Measurement only: no adoption verdict on this tier.
    """
    if service is None or getattr(service, "memory", None) is None:
        return {
            "benchmark": "case_memory_live_v1",
            "status": "unmeasured",
            "reason": "no live service with a memory store was supplied",
            "liveModelQuality": "unmeasured",
        }
    from .runner import ServiceAgentInvoker  # noqa: PLC0415

    selected = tuple(tasks or LIVE_LOCAL_TASKS)
    try:
        cases = MemoryCaseStore(service.memory.store)
        for task in selected:
            if not task.seed_query:
                continue
            tool_entries: list[dict[str, Any]] = []
            for name in task.expected:
                entry: dict[str, Any] = {"name": name, "ok": True}
                keys = _CASE_ARG_KEYS.get(name)
                if keys:
                    entry["argumentKeys"] = list(keys)
                tool_entries.append(entry)
            cases.capture(
                query=task.seed_query, entity=task.entity,
                tools=tool_entries,
                outcome="verified", run_id=f"live_seed_{task.id}",
            )
    except Exception as exc:  # noqa: BLE001 - no case store means no live arm
        return {
            "benchmark": "case_memory_live_v1", "status": "unmeasured",
            "reason": f"case store unavailable: {exc}",
            "liveModelQuality": "unmeasured",
        }

    from .environments import build_environment  # noqa: PLC0415

    environment = build_environment({"type": "none"})
    invoker = ServiceAgentInvoker(service, model_settings)
    previous = os.environ.get("HARNESS_CASE_MEMORY")
    rows: list[dict[str, Any]] = []
    unmeasured: Optional[str] = None
    try:
        for task in selected:
            row: dict[str, Any] = {"taskId": task.id, "task": task.prompt}
            for arm in ("without_case", "with_case"):
                os.environ["HARNESS_CASE_MEMORY"] = "on" if arm == "with_case" else "off"
                # A fresh trial id: the run ledger refuses to reuse a terminal id.
                trial = f"live_{task.id}_{arm}_{uuid.uuid4().hex[:8]}"

                async def _invoke() -> Any:
                    return await invoker.invoke(_live_task(task), trial, environment)

                started = time.perf_counter()
                try:
                    result = asyncio.run(asyncio.wait_for(
                        _invoke(), timeout=LIVE_TASK_TIMEOUT_S,
                    ))
                except (asyncio.TimeoutError, TimeoutError):
                    if not unmeasured:
                        unmeasured = (
                            f"live arm timed out after {LIVE_TASK_TIMEOUT_S:.0f}s "
                            f"({task.id}/{arm})"
                        )
                    row[arm] = {
                        "status": "timeout", "tools": [], "coverage": 0.0,
                        "sequenceAccuracy": 0.0, "numericAccuracy": None,
                        "wallMs": round((time.perf_counter() - started) * 1000.0, 1),
                        "caseInjected": False, "error": None,
                    }
                    continue
                wall_ms = (time.perf_counter() - started) * 1000.0
                if result.unmeasured_reason and not unmeasured:
                    unmeasured = result.unmeasured_reason
                used = _requested_tools(result.events)
                injected = any(event.get("type") == "case.retrieved" for event in result.events)
                target = task.required or task.expected
                numeric = _numeric_correct(
                    result.output, task.expected_values, task.value_tolerance,
                )
                row[arm] = {
                    "status": result.status,
                    "tools": used,
                    "coverage": round(_live_coverage(target, used), 4),
                    "sequenceAccuracy": round(_sequence_accuracy(target, used), 4),
                    "numericAccuracy": numeric,
                    "wallMs": round(wall_ms, 1),
                    "caseInjected": injected,
                    "error": result.error,
                }
            rows.append(row)
    finally:
        if previous is None:
            os.environ.pop("HARNESS_CASE_MEMORY", None)
        else:
            os.environ["HARNESS_CASE_MEMORY"] = previous

    completed = all(
        row[arm]["status"] == "completed" for row in rows for arm in ("without_case", "with_case")
    )
    if unmeasured or not completed:
        return {
            "benchmark": "case_memory_live_v1", "status": "unmeasured",
            "reason": unmeasured or "at least one live arm did not complete",
            "tasks": rows, "liveModelQuality": "unmeasured",
        }
    delta = sum(
        row["with_case"]["coverage"] - row["without_case"]["coverage"] for row in rows
    ) / len(rows)
    sequence_delta = sum(
        row["with_case"]["sequenceAccuracy"] - row["without_case"]["sequenceAccuracy"]
        for row in rows
    ) / len(rows)
    wall_delta = sum(
        row["with_case"].get("wallMs", 0.0) - row["without_case"].get("wallMs", 0.0)
        for row in rows
    ) / len(rows)
    numeric_rows = [
        row for row in rows
        if row["with_case"].get("numericAccuracy") is not None
        and row["without_case"].get("numericAccuracy") is not None
    ]
    numeric_delta = (
        sum(
            row["with_case"]["numericAccuracy"] - row["without_case"]["numericAccuracy"]
            for row in numeric_rows
        ) / len(numeric_rows)
        if numeric_rows else None
    )
    return {
        "benchmark": "case_memory_live_v1",
        "status": "measured",
        "tasks": rows,
        "qualityDelta": round(delta, 4),
        "sequenceDelta": round(sequence_delta, 4),
        "numericDelta": None if numeric_delta is None else round(numeric_delta, 4),
        "wallDeltaMs": round(wall_delta, 1),
        "liveModelQuality": "measured",
        "note": "Measurement only: a live tier has no frozen control, so this does "
                "not auto-adopt the feature.",
    }


def model_settings_from_env() -> Any:
    """Resolve `ECLIPSE_SKILL_EVAL_MODEL` (+ key/base URL) into ModelSettings.

    The front door (`scripts/case-memory-benchmark-live.ts`) resolves the app's
    configured provider and decrypts its vault key, then passes them here; the
    Python service itself never reads the JDdS vault. Returns None when no model
    is named.
    """
    raw = (os.environ.get("ECLIPSE_SKILL_EVAL_MODEL") or "").strip()
    if not raw or ":" not in raw:
        return None
    provider, model = (part.strip() for part in raw.split(":", 1))
    if not provider or not model:
        return None
    from ..schemas import ModelSettings  # noqa: PLC0415

    return ModelSettings(
        provider=provider,
        model=model,
        api_key=os.environ.get("ECLIPSE_SKILL_EVAL_API_KEY") or None,
        base_url=os.environ.get("ECLIPSE_SKILL_EVAL_BASE_URL") or None,
    )


def _main() -> int:
    import json  # noqa: PLC0415
    import sys  # noqa: PLC0415

    if "--live" in sys.argv:
        try:
            from ..service import AgenticService  # noqa: PLC0415

            live_set = os.environ.get("ECLIPSE_CASE_MEMORY_LIVE_SET", "local")
            if "--live-market" in sys.argv or live_set == "market":
                live_tasks = LIVE_TASKS
            elif "--live-hard" in sys.argv or live_set == "hard":
                live_tasks = LIVE_HARD_TASKS
            elif "--live-adversarial" in sys.argv or live_set == "adversarial":
                live_tasks = LIVE_ADVERSARIAL_TASKS
            else:
                live_tasks = LIVE_LOCAL_TASKS
            report = run_live_suite(
                AgenticService(), model_settings_from_env(), tasks=live_tasks,
            )
        except Exception as exc:  # noqa: BLE001 - report the real blocker
            report = {
                "benchmark": "case_memory_live_v1", "status": "unmeasured",
                "reason": f"no live runtime: {exc}", "liveModelQuality": "unmeasured",
            }
        print(json.dumps(report, indent=2))
        return 0 if report.get("status") == "measured" else 2
    report = run_frozen_suite()
    print(json.dumps(report, indent=2))
    return 0 if report["verdict"]["adopted"] else 1


if __name__ == "__main__":
    raise SystemExit(_main())


__all__ = [
    "ADOPTION_QUALITY_MARGIN",
    "CaseTask",
    "FROZEN_TASKS",
    "LIVE_ADVERSARIAL_TASKS",
    "LIVE_HARD_TASKS",
    "LIVE_LOCAL_TASKS",
    "LIVE_TASKS",
    "RETRIEVAL_BUDGET_MS",
    "TaskReport",
    "adoption_verdict",
    "model_settings_from_env",
    "run_frozen_suite",
    "run_live_suite",
    "run_task",
]
