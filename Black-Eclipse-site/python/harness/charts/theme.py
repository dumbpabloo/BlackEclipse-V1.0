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

The palette below is the app's default CATEGORICAL fallback: six distinct,
low-chroma hues that read on both the dark and the light surface. Chart colors
normally FOLLOW the active app theme — the browser passes the theme's curated
ramp (or a manual Settings › Charts override) via `ChartSpec.seriesColors` /
`upColor` / `downColor`, and `resolve_theme()` applies it. Market direction
keeps the conventional green / red pair, softened to sit on the frosted card.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Any, Optional, Sequence

#: The categorical fallback palette — "Soft Plotly": the app's default when no
#: theme palette is supplied. It mirrors the browser's theme-derived defaults
#: (Eclipse lime) closely enough that a direct engine call (agent `python_chart`
#: tool, export without a palette) never falls back to stock high-chroma Plotly.
SERIES_COLORS: tuple[str, ...] = (
    "#A9D95C",  # soft lime (Eclipse brand)
    "#5FB09A",  # sea teal
    "#6DA4CC",  # steel sky
    "#D9B25E",  # muted amber
    "#D68370",  # soft coral
    "#8E8FD6",  # periwinkle
    "#C97F9B",  # dusty rose
    "#86A86F",  # moss
    "#C4A98A",  # sand
    "#7E93A8",  # slate
)

#: Market direction: softened green / red pair (readable on the frosted card).
UP_COLOR = "#6FB89E"
DOWN_COLOR = "#D98585"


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
        "font.family": "sans-serif",
        "font.sans-serif": ["DejaVu Sans", "Bitstream Vera Sans", "Computer Modern Sans Serif"],
        "axes.titlesize": 13,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "xtick.labelsize": 9,
        "ytick.labelsize": 9,
        "legend.frameon": False,
        "legend.fontsize": 9,
        "figure.figsize": [9.0, 5.6],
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
        "font.family": "sans-serif",
        "font.sans-serif": ["DejaVu Sans", "Bitstream Vera Sans", "Computer Modern Sans Serif"],
        "axes.titlesize": 13,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "xtick.labelsize": 9,
        "ytick.labelsize": 9,
        "legend.frameon": False,
        "legend.fontsize": 9,
        "figure.figsize": [9.0, 5.6],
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


def apply_matplotlib_theme(name: Optional[str] = "eclipse-dark", *, path=None) -> ChartTheme:
    """Apply the named Eclipse theme to Matplotlib (and Seaborn when loaded).

    Used by the sandbox prelude and available to scripts/tests as the single
    preset definition; a missing Matplotlib is a no-op on the rcParams side.
    """
    theme = get_theme(name)
    try:
        import matplotlib as mpl  # noqa: PLC0415
    except ImportError:
        mpl = None
    if mpl is not None:
        mpl.rcParams.update(theme.rc)
        mpl.rcParams["axes.prop_cycle"] = mpl.cycler(color=list(theme.palette))
    try:
        import seaborn as sns  # noqa: PLC0415
    except ImportError:
        sns = None
    if sns is not None:
        style = "darkgrid" if "light" not in theme.name else "whitegrid"
        sns.set_theme(style=style, rc=theme.rc)
    return theme


def resolve_theme(
    name: Optional[str],
    *,
    series_colors: Optional[Sequence[str]] = None,
    up_color: Optional[str] = None,
    down_color: Optional[str] = None,
) -> ChartTheme:
    """The named base theme with the spec's palette overrides applied.

    A chart spec may carry the active app theme's chart palette (`seriesColors`)
    and direction colors (`upColor` / `downColor`). Missing/empty values keep
    the base theme, so direct engine callers behave exactly as before.
    """
    theme = get_theme(name)
    palette = tuple(series_colors) if series_colors else theme.palette
    up = up_color or theme.up
    down = down_color or theme.down
    if palette == theme.palette and up == theme.up and down == theme.down:
        return theme
    return replace(theme, palette=palette, up=up, down=down)


__all__ = [
    "ChartTheme",
    "DARK_THEME",
    "DOWN_COLOR",
    "LIGHT_THEME",
    "SERIES_COLORS",
    "THEMES",
    "UP_COLOR",
    "apply_matplotlib_theme",
    "get_theme",
    "resolve_theme",
]
