"""Six crisp, non-overlapping native UI tools for Black Eclipse Intelligent Chat UI v2.

Replaces the 30+ overlapping `eclipse-response` JSON-fence blocks with 6 typed
tool schemas emitted out-of-band via `tool.call.*` events:
  1. `show_chart`      — instant client-side interactive chart (line/area/bar/candlestick/scatter/pie)
  2. `show_table`      — sortable, filterable data table
  3. `show_metrics`    — responsive KPI strip with explicit `unavailable` support
  4. `show_diagram`    — process flow / DAG / timeline
  5. `show_calculator` — local reactive what-if calculator (0 model calls)
  6. `show_media`      — images, 3D/isometric figures, or artifact references
"""

from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, Field

from .tools import ToolDefinition, ToolRegistry


class ChartSeriesInput(BaseModel):
    name: str
    data: list[Any]
    color: Optional[str] = None


class ChartControlInput(BaseModel):
    id: str
    label: str
    kind: Literal["slider", "toggle"] = "slider"
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None
    defaultValue: float | bool
    unit: Optional[str] = None
    effect: Literal[
        "scale", "shift", "sma_window", "threshold", "log_scale", "top_k", "normalize", "min_abs_r"
    ]


class ShowChartInput(BaseModel):
    title: Optional[str] = None
    subtitle: Optional[str] = None
    chartType: Literal[
        "line", "area", "bar", "stacked_bar", "candlestick", "scatter", "pie", "heatmap",
        "roc_curve", "pr_curve", "confusion_matrix", "calibration", "lift_gain", "threshold_sweep",
        "feature_importance", "learning_curve", "residuals", "distribution", "box_plot", "qq_plot",
        "equity_drawdown", "rolling_metric", "efficient_frontier", "correlation_matrix",
        "factor_exposure", "monte_carlo_fan", "options_payoff", "vol_surface",
        "orderbook_depth", "impact_curve",
    ] = "line"
    categories: list[str] = Field(default_factory=list)
    yCategories: list[str] = Field(default_factory=list)
    series: list[ChartSeriesInput]
    controls: list[ChartControlInput] = Field(default_factory=list)
    unit: Optional[str] = None
    source: Optional[str] = None
    asOf: Optional[str] = None


class TableColumnInput(BaseModel):
    key: str
    label: str
    align: Optional[Literal["left", "right", "center"]] = None


class ShowTableInput(BaseModel):
    title: Optional[str] = None
    columns: list[TableColumnInput]
    rows: list[dict[str, Any]]
    source: Optional[str] = None
    asOf: Optional[str] = None


class MetricItemInput(BaseModel):
    label: str
    value: Optional[Any] = None
    unit: Optional[str] = None
    delta: Optional[float] = None
    unavailable: bool = False
    icon: Optional[str] = None
    hint: Optional[str] = None


class ShowMetricsInput(BaseModel):
    title: Optional[str] = None
    metrics: list[MetricItemInput]
    source: Optional[str] = None
    asOf: Optional[str] = None


class DiagramStepInput(BaseModel):
    id: str
    label: str
    detail: Optional[str] = None
    status: Optional[Literal["pending", "active", "done", "error"]] = None
    icon: Optional[str] = None


class ShowDiagramInput(BaseModel):
    title: Optional[str] = None
    direction: Literal["LR", "TB"] = "LR"
    steps: list[DiagramStepInput]


class CalculatorFieldInput(BaseModel):
    key: str
    label: str
    defaultValue: float
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None
    unit: Optional[str] = None


class CalculatorOutputInput(BaseModel):
    label: str
    expression: str
    unit: Optional[str] = None


class ShowCalculatorInput(BaseModel):
    title: str
    inputs: list[CalculatorFieldInput]
    outputs: list[CalculatorOutputInput]
    disclaimer: str = "Illustrative calculation only — not financial advice."


class ShowMediaInput(BaseModel):
    title: Optional[str] = None
    kind: Literal["image", "artifact", "model3d", "anatomy"] = "image"
    url: Optional[str] = None
    caption: Optional[str] = None
    payload: Optional[dict[str, Any]] = None


class ShowOptionsPayoffInput(BaseModel):
    title: str = "Options Payoff & Greeks"
    spot: float
    strike: float
    iv: float = Field(description="Implied volatility as decimal (e.g. 0.25)")
    daysToExpiry: int = 30
    optionType: Literal["call", "put"] = "call"
    side: Literal["long", "short"] = "long"
    premium: Optional[float] = None


class ShowImpactCurveInput(BaseModel):
    title: str = "Market Impact & Slippage Sensitivity"
    symbol: str
    advShares: float
    dailyVolatility: float
    orderShares: float
    spreadBps: float = 2.0


UI_TOOL_SPECS: list[tuple[str, str, type[BaseModel]]] = [
    ("show_chart", "Render an instant interactive chart with optional live sliders (line, area, bar, candlestick, scatter, pie, heatmap).", ShowChartInput),
    ("show_table", "Render a sortable, filterable data table.", ShowTableInput),
    ("show_metrics", "Render a KPI metric strip with optional deltas and explicit unavailable chips.", ShowMetricsInput),
    ("show_diagram", "Render a clean process flow or step diagram.", ShowDiagramInput),
    ("show_calculator", "Render an interactive local what-if calculator.", ShowCalculatorInput),
    ("show_media", "Render media, 3D/isometric figures, or an artifact link.", ShowMediaInput),
    ("show_options_payoff", "Render an interactive options payoff and Greeks explorer with Spot/IV/DTE sliders.", ShowOptionsPayoffInput),
    ("show_impact_curve", "Render a market impact and implementation shortfall sensitivity curve.", ShowImpactCurveInput),
]


#: The six live-rendered native UI tools. These are real tools on the ONE
#: registry: the model calls them like any read tool, the client streams their
#: arguments into `ToolCallRenderer`, and the resulting card follows the app's
#: active theme. The two extra schemas below are reserved for later renderers.
NATIVE_UI_TOOL_NAMES: tuple[str, ...] = (
    "show_chart",
    "show_table",
    "show_metrics",
    "show_diagram",
    "show_calculator",
    "show_media",
)


def list_ui_tool_schemas() -> list[dict[str, Any]]:
    """Return JSON-schema tool definitions ready for LLM tool binding."""
    return [
        {
            "name": name,
            "description": description,
            "parameters": model.model_json_schema(),
        }
        for name, description, model in UI_TOOL_SPECS
    ]


def register_native_ui_tools(registry: ToolRegistry) -> list[str]:
    """Register the six live UI tools on the shared registry.

    They are read-only display declarations: the handler validates the payload
    and returns a short acknowledgement plus the validated payload in `data`
    (which the tool loop forwards as the out-of-band `tool.call.result`).
    """
    models = {name: model for name, _, model in UI_TOOL_SPECS}
    descriptions = {name: description for name, description, _ in UI_TOOL_SPECS}
    registered: list[str] = []

    for name in NATIVE_UI_TOOL_NAMES:
        if registry.get(name) is not None:
            continue
        model = models[name]

        async def _handler(args: dict[str, Any], _ctx: Any, _model: type[BaseModel] = model, _name: str = name):
            # The registry's generated args model fills omitted optional fields
            # with None; drop those so Pydantic's own list/dict defaults apply.
            clean = {key: value for key, value in args.items() if value is not None}
            payload = _model.model_validate(clean).model_dump(exclude_none=True)
            title = str(payload.get("title") or _name.replace("_", " "))
            return (f"Displayed {title}.", {"uiTool": _name, "ui": payload})

        registry.register(
            ToolDefinition(
                name=name,
                description=(
                    descriptions[name]
                    + " Renders automatically as a live, theme-matched card in the chat; "
                    "call it whenever the answer has data, steps, metrics or controls instead "
                    "of describing or tabulating them in prose."
                ),
                input_schema=model.model_json_schema(),
                handler=_handler,
                permission="read",
                risk="low",
                timeout_ms=10_000,
            )
        )
        registered.append(name)
    return registered


__all__ = [
    "NATIVE_UI_TOOL_NAMES",
    "ShowCalculatorInput",
    "ShowChartInput",
    "ShowDiagramInput",
    "ShowMediaInput",
    "ShowMetricsInput",
    "ShowTableInput",
    "UI_TOOL_SPECS",
    "list_ui_tool_schemas",
    "register_native_ui_tools",
]
