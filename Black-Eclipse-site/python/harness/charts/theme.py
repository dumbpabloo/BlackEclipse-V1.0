"""The Eclipse chart THEME — the design system's palette, in matplotlib terms.

The app's look is a dark frosted surface with light ink. A matplotlib figure
painted with its defaults (white background, black text, tab colours) looks
like a screenshot from another product, so every figure is painted with THIS
theme instead.

Two rules shape it:

* **The background is transparent.** The figure is dropped onto a frosted glass
  card, and an opaque white rectangle would destroy the frost. Text is light
  because the surface behind it is dark.
* **The light theme is a real theme, not an inversion.** It exists because the
  app has a light mode, and a chart that is unreadable in light mode is a
  broken chart — not a cosmetic detail.

The palette below is the app's default CATEGORICAL set: six distinct hues that
read on both the dark and the light surface. Market direction keeps the
conventional green / red pair. A greyscale ("Black & white") palette is still
available in Settings › General › Charts.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

#: The categorical series palette — the app's default chart colours. It matches
#: the browser's DEFAULT_CHART_PALETTE so a static export (the PNG fallback and
#: the Artifact Center copy) is drawn with the same colours the live figure
#: shows. A greyscale palette is still one click away in Settings › General ›
#: Charts ("Black & white"); the browser recolours the live figure from that
#: saved palette, and this default is what a fresh install draws with.
SERIES_COLORS: tuple[str, ...] = (
    "#636EFA",  # Plotly blue
    "#EF553B",  # Plotly coral red
    "#00CC96",  # Plotly emerald
    "#AB63FA",  # Plotly purple
    "#FFA15A",  # Plotly orange
    "#19D3F3",  # Plotly cyan
    "#FF6692",  # Plotly pink
    "#B6E880",  # Plotly lime
    "#FF97FF",  # Plotly magenta
    "#FECB52",  # Plotly gold
)

#: Market direction: clean institutional green / red pair.
UP_COLOR = "#26a69a"
DOWN_COLOR = "#ef5350"


@dataclass(frozen=True)
class ChartTheme:
    """One palette + rcParams set."""

    name: str
    ink: str
    muted: str
    grid: str
    axis: str
    surface: Optional[str] = None          # None = transparent
    up: str = UP_COLOR
    down: str = DOWN_COLOR
    palette: tuple[str, ...] = SERIES_COLORS
    #: The colour a heatmap's extremes take — scientific diverging RdBu endpoints.
    heat_low: str = "#2166ac"
    heat_high: str = "#b2182b"
    rc: dict[str, Any] = field(default_factory=dict)

    def series_color(self, index: int) -> str:
        return self.palette[index % len(self.palette)]

    def direction_color(self, value: float) -> str:
        return self.up if value >= 0 else self.down


DARK_THEME = ChartTheme(
    name="eclipse-dark",
    ink="#e5e7eb",
    muted="#a3a3a3",
    grid="#ffffff14",
    axis="#ffffff33",
    surface=None,
    rc={
        "figure.facecolor": "none",
        "axes.facecolor": "none",
        "savefig.facecolor": "none",
        "text.color": "#e5e7eb",
        "axes.labelcolor": "#a3a3a3",
        "axes.edgecolor": "#ffffff33",
        "axes.titlecolor": "#e5e7eb",
        "xtick.color": "#a3a3a3",
        "ytick.color": "#a3a3a3",
        "grid.color": "#ffffff1a",
        "grid.linestyle": "-",
        "grid.linewidth": 0.6,
        "axes.grid": True,
        "axes.axisbelow": True,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "font.size": 10,
        "axes.titlesize": 13,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "xtick.labelsize": 9,
        "ytick.labelsize": 9,
        "legend.frameon": False,
        "legend.fontsize": 9,
        "figure.autolayout": False,
    },
)

LIGHT_THEME = ChartTheme(
    name="eclipse-light",
    ink="#111827",
    muted="#6b7280",
    grid="#0f172a14",
    axis="#0f172a33",
    surface=None,
    up=UP_COLOR,
    down=DOWN_COLOR,
    rc={
        "figure.facecolor": "none",
        "axes.facecolor": "none",
        "savefig.facecolor": "none",
        "text.color": "#111827",
        "axes.labelcolor": "#6b7280",
        "axes.edgecolor": "#0f172a33",
        "axes.titlecolor": "#111827",
        "xtick.color": "#6b7280",
        "ytick.color": "#6b7280",
        "grid.color": "#0f172a14",
        "grid.linestyle": "-",
        "grid.linewidth": 0.6,
        "axes.grid": True,
        "axes.axisbelow": True,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "font.size": 10,
        "axes.titlesize": 13,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "xtick.labelsize": 9,
        "ytick.labelsize": 9,
        "legend.frameon": False,
        "legend.fontsize": 9,
        "figure.autolayout": False,
    },
)

THEMES: dict[str, ChartTheme] = {
    DARK_THEME.name: DARK_THEME,
    LIGHT_THEME.name: LIGHT_THEME,
}


def get_theme(name: Optional[str]) -> ChartTheme:
    """The named theme, or the dark one. An unknown name is not a crash."""
    if not name:
        return DARK_THEME
    return THEMES.get(str(name), DARK_THEME)


__all__ = [
    "ChartTheme",
    "DARK_THEME",
    "DOWN_COLOR",
    "LIGHT_THEME",
    "SERIES_COLORS",
    "THEMES",
    "UP_COLOR",
    "get_theme",
]
