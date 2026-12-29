"""Task-driven multi-library Charting Policy (single source of truth).

Overrides any single-library default. Prompts, sandbox recipes, and tests all
read this policy so library selection is consistent across chat, Research Mode,
and Python analysis runs.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

CHARTING_POLICY_PROMPT = """Charting policy — override any previous default.
Do not use one chart library by default. Choose the library per task, based on what the chart has to convey and what the user needs to see or do, and use whichever renders that best.

Selection rules:
- Interactive exploration, dashboards, hover/zoom, multi-panel market views, mixed mark types (candles, heatmaps, waterfalls, 3D, sankey) -> Plotly.
- Statistical diagnostics and model validation (residual plots, QQ plots, ACF/PACF, distributions, regression fits) -> Matplotlib / Seaborn / Statsmodels.
- OHLCV candles, indicator panels, backtest tearsheets and equity curves meant for reading or printing -> mplfinance / quantstats (or Matplotlib for static output).
- If the user asks for a specific library, format or static-vs-interactive output, that wins over all of the above.

When more than one library would work, pick the one that best suits the data and the decision, not the one that is easiest to emit. If the choice materially affects what the user can do with the chart (static image vs interactive figure), say which library you used and why in one line.
Never draw a figure for data you do not have, and never force a chart type or library that misrepresents the data. Never claim you are attaching a figure unless a real chart block or captured figure artifact is attached."""


@dataclass(frozen=True)
class ChartRecommendation:
    library: str  # "plotly" | "matplotlib_seaborn_statsmodels" | "mplfinance_quantstats" | user override
    mode: str     # "interactive" | "static"
    rationale: str


_INTERACTIVE_KINDS = frozenset({
    "interactive", "dashboard", "explore", "exploration", "multi_panel",
    "heatmap", "waterfall", "3d", "surface", "scatter3d", "sankey",
    "mixed", "comparison", "leaderboard",
})
_STAT_DIAGNOSTIC_KINDS = frozenset({
    "residuals", "residual", "qq", "qq_plot", "acf", "pacf", "acf_pacf",
    "distribution", "histogram", "kde", "regression", "regression_fit",
    "diagnostics", "model_validation", "pairplot", "clustermap",
})
_TEARSHEET_KINDS = frozenset({
    "ohlcv", "candles", "candlestick_static", "indicator_panel", "tearsheet",
    "backtest_tearsheet", "equity_curve", "drawdown", "print", "reading",
})

_LIBRARY_MODE: dict[str, str] = {
    "plotly": "interactive",
    "echarts": "interactive",
    "matplotlib": "static",
    "seaborn": "static",
    "statsmodels": "static",
    "mplfinance": "static",
    "quantstats": "static",
}


def recommend_chart_library(
    task_kind: str,
    *,
    interactive: Optional[bool] = None,
    user_override: Optional[str] = None,
) -> ChartRecommendation:
    """Choose the best chart library for `task_kind` under the Charting Policy."""
    if user_override and str(user_override).strip():
        lib = str(user_override).strip().lower()
        mode = (
            "interactive"
            if interactive is True
            else ("static" if interactive is False else _LIBRARY_MODE.get(lib, "static"))
        )
        return ChartRecommendation(
            library=lib,
            mode=mode,
            rationale=f"Using {lib} ({mode}) as explicitly requested by the user.",
        )

    norm = str(task_kind or "").strip().lower().replace("-", "_").replace(" ", "_")

    if interactive is True or norm in _INTERACTIVE_KINDS:
        return ChartRecommendation(
            library="plotly",
            mode="interactive",
            rationale="Using Plotly (interactive) for hover/zoom exploration and multi-panel comparison.",
        )

    if norm in _STAT_DIAGNOSTIC_KINDS:
        return ChartRecommendation(
            library="matplotlib_seaborn_statsmodels",
            mode="static",
            rationale="Using Matplotlib/Seaborn/Statsmodels (static) for clear statistical diagnostics and validation.",
        )

    if norm in _TEARSHEET_KINDS or interactive is False:
        return ChartRecommendation(
            library="mplfinance_quantstats",
            mode="static",
            rationale="Using mplfinance/quantstats/Matplotlib (static) for clean reading/printing of equity curves, candles, and tearsheets.",
        )

    return ChartRecommendation(
        library="plotly",
        mode="interactive",
        rationale="Using Plotly (interactive) so you can hover, zoom, and inspect series values.",
    )


__all__ = ["CHARTING_POLICY_PROMPT", "ChartRecommendation", "recommend_chart_library"]
