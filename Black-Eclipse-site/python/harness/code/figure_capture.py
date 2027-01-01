"""Sandbox figure capture and artifact collection (shared by both runners).

A Python analysis can draw with Matplotlib / Seaborn / mplfinance / Statsmodels /
SHAP / ArviZ or with Plotly. This module owns the two halves of turning that into
chat-visible computed figures:

* the child-side capture helpers appended to the sandbox prelude: they record
  returned/`.show()` Plotly figures and save any open Matplotlib figures as
  transparent-background PNGs into the run's `output/` folder; and
* the host-side helpers: collect artifact files, describe image artifacts as
  `FigurePayload`s (always `label="computed"`, `isEvidence=False`) and build the
  chart-theme payload applied inside the sandbox.

Nothing here can promote a figure to evidence; a picture is always computed.
"""

from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
from typing import Any, Iterable, Optional

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from ..charts.theme import THEMES, resolve_theme

_CAMEL = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")

MAX_ARTIFACT_BYTES = 64_000_000

#: Appended to `ANALYSIS_PRELUDE`; every symbol is available inside the sandbox
#: child (one-shot or persistent kernel) and never leaks into the model prompt.
FIGURE_CAPTURE_PRELUDE = r'''
import io as _figure_io
import time as _figure_time

_ECLIPSE_THEME = {}


def _eclipse_plotly_template(theme):
    """A transparent Plotly template carrying the Eclipse palette/ink."""
    theme = theme or {}
    ink = theme.get("ink") or "#e5e7eb"
    muted = theme.get("muted") or "#a3a3a3"
    grid = theme.get("grid") or "#ffffff1a"
    axis = theme.get("axis") or "#ffffff33"
    palette = list(theme.get("palette") or [])
    layout = {
        "paper_bgcolor": "rgba(0,0,0,0)",
        "plot_bgcolor": "rgba(0,0,0,0)",
        "font": {"color": ink, "size": 12},
        "title": {"font": {"color": ink}},
        "legend": {"font": {"color": ink}, "bgcolor": "rgba(0,0,0,0)"},
        "xaxis": {
            "gridcolor": grid, "linecolor": axis, "zerolinecolor": grid,
            "tickfont": {"color": muted}, "title": {"font": {"color": muted}},
            "automargin": True,
        },
        "yaxis": {
            "gridcolor": grid, "linecolor": axis, "zerolinecolor": grid,
            "tickfont": {"color": muted}, "title": {"font": {"color": muted}},
            "automargin": True,
        },
        "margin": {"l": 56, "r": 24, "t": 54, "b": 46},
    }
    if palette:
        layout["colorway"] = palette
    try:
        import plotly.graph_objects as _go
        return _go.layout.Template(layout=layout)
    except Exception:
        return layout


def _eclipse_mpf_style(theme):
    """Build an mplfinance style matching the active Eclipse theme."""
    import mplfinance as _mpf
    theme = theme or {}
    rc = dict(theme.get("rc") or {})
    marketcolors = _mpf.make_marketcolors(
        up=theme.get("up") or "#6FB89E",
        down=theme.get("down") or "#D98585",
        edge="inherit", wick="inherit", volume="inherit",
    )
    try:
        return _mpf.make_mpf_style(
            base_mpf_style="nightclouds",
            facecolor="none",
            figcolor="none",
            edgecolor=theme.get("axis") or "#ffffff33",
            gridcolor=theme.get("grid") or "#ffffff1a",
            gridstyle="-",
            marketcolors=marketcolors,
            rc=rc,
        )
    except Exception:
        return None


def _normalize_figure_theme(fig):
    """Clear opaque/white figure+axes backgrounds and re-ink text/grids."""
    theme = _ECLIPSE_THEME or {}
    ink = theme.get("ink") or "#e5e7eb"
    muted = theme.get("muted") or "#a3a3a3"
    grid = theme.get("grid") or "#ffffff1a"
    axis = theme.get("axis") or "#ffffff33"
    try:
        fig.patch.set_facecolor("none")
        fig.patch.set_alpha(0.0)
    except Exception:
        pass
    for _ax in list(getattr(fig, "axes", []) or []):
        try:
            _ax.patch.set_facecolor("none")
            _ax.patch.set_alpha(0.0)
        except Exception:
            pass
        try:
            for _spine in _ax.spines.values():
                _spine.set_edgecolor(axis)
        except Exception:
            pass
        try:
            if _ax.title:
                _ax.title.set_color(ink)
            if _ax.xaxis.label:
                _ax.xaxis.label.set_color(muted)
            if _ax.yaxis.label:
                _ax.yaxis.label.set_color(muted)
        except Exception:
            pass
        try:
            for _axis in (_ax.xaxis, _ax.yaxis):
                for _tick in list(_axis.get_major_ticks()) + list(_axis.get_minor_ticks()):
                    for _label in (_tick.label1, _tick.label2):
                        _label.set_color(muted)
                    for _line in (_tick.tick1line, _tick.tick2line):
                        _line.set_color(muted)
                    for _line in (_tick.gridline,):
                        _line.set_color(grid)
        except Exception:
            pass
        try:
            for _gridline in list(_ax.get_xgridlines()) + list(_ax.get_ygridlines()):
                _gridline.set_color(grid)
        except Exception:
            pass
        try:
            for _txt in list(getattr(_ax, "texts", []) or []):
                _txt.set_color(ink)
        except Exception:
            pass
        try:
            _legend = _ax.get_legend()
            if _legend is not None:
                for _txt in _legend.get_texts():
                    _txt.set_color(ink)
        except Exception:
            pass
    try:
        for _txt in list(getattr(fig, "texts", []) or []):
            _txt.set_color(ink)
    except Exception:
        pass


def _apply_chart_theme(theme):
    """Apply an Eclipse chart theme to Matplotlib, Seaborn and mplfinance."""
    global _ECLIPSE_THEME
    try:
        theme = theme or {}
        _ECLIPSE_THEME = theme
        _mpl = sys.modules.get("matplotlib")
        if _mpl is not None:
            rc = dict(theme.get("rc") or {})
            if rc:
                _mpl.rcParams.update(rc)
            palette = list(theme.get("palette") or [])
            if palette:
                try:
                    _mpl.rcParams["axes.prop_cycle"] = _mpl.cycler(color=palette)
                except Exception:
                    pass
        _sns = sys.modules.get("seaborn")
        if _sns is not None and _mpl is not None:
            _style = "darkgrid" if theme.get("scheme") != "light" else "whitegrid"
            try:
                if not getattr(_sns, "_eclipse_theme_patched", False):
                    _orig_theme = _sns.set_theme
                    _orig_style = _sns.set_style

                    def _patched_theme(*args, **kwargs):
                        active = _ECLIPSE_THEME or {}
                        active_rc = dict(active.get("rc") or {})
                        active_palette = list(active.get("palette") or [])
                        merged = dict(kwargs.get("rc") or {})
                        merged.update(active_rc)
                        kwargs["rc"] = merged
                        if not args and "style" not in kwargs and "context" not in kwargs:
                            kwargs["style"] = "darkgrid" if active.get("scheme") != "light" else "whitegrid"
                        result = _orig_theme(*args, **kwargs)
                        try:
                            _mpl.rcParams.update(active_rc)
                            if active_palette:
                                _mpl.rcParams["axes.prop_cycle"] = _mpl.cycler(color=active_palette)
                        except Exception:
                            pass
                        return result

                    def _patched_style(*args, **kwargs):
                        active = _ECLIPSE_THEME or {}
                        active_rc = dict(active.get("rc") or {})
                        active_palette = list(active.get("palette") or [])
                        merged = dict(kwargs.get("rc") or {})
                        merged.update(active_rc)
                        kwargs["rc"] = merged
                        result = _orig_style(*args, **kwargs)
                        try:
                            _mpl.rcParams.update(active_rc)
                            if active_palette:
                                _mpl.rcParams["axes.prop_cycle"] = _mpl.cycler(color=active_palette)
                        except Exception:
                            pass
                        return result

                    _sns.set_theme = _patched_theme
                    _sns.set_style = _patched_style
                    if hasattr(_sns, "set"):
                        try:
                            _sns.set = _patched_theme
                        except Exception:
                            pass
                    _sns._eclipse_theme_patched = True
                _sns.set_theme(style=_style, rc=dict(theme.get("rc") or {}))
            except Exception:
                pass
        _mpf = sys.modules.get("mplfinance")
        if _mpf is not None:
            try:
                if not getattr(_mpf, "_eclipse_theme_patched", False):
                    _orig_plot = _mpf.plot

                    def _patched_plot(*args, **kwargs):
                        if not kwargs.get("style"):
                            _style_obj = _eclipse_mpf_style(_ECLIPSE_THEME or {})
                            if _style_obj is not None:
                                kwargs["style"] = _style_obj
                        return _orig_plot(*args, **kwargs)

                    _mpf.plot = _patched_plot
                    _mpf._eclipse_theme_patched = True
            except Exception:
                pass
    except Exception:
        pass

def _install_plotly_capture(bucket, template=None):
    """Record `fig.show()` / returned Plotly figures as JSON, never a window."""
    try:
        import plotly.io as _pio
        import plotly.basedatatypes as _pbd
    except Exception:
        return
    try:
        if template is None:
            template = _eclipse_plotly_template(_ECLIPSE_THEME or {})
        try:
            _pio.templates["eclipse"] = template
            _pio.templates.default = "eclipse"
        except Exception:
            _pio.templates.default = template
    except Exception:
        pass

    def _capture_fig(fig, *args, **kwargs):
        try:
            raw = fig.to_json() if hasattr(fig, "to_json") else None
            if raw:
                bucket.append(json.loads(raw))
        except Exception:
            pass
        return None

    try:
        _pio.show = _capture_fig
        _pbd.BaseFigure.show = _capture_fig
    except Exception:
        pass


def _capture_matplotlib_figures():
    """Save open Matplotlib figures into `output/` (transparent, theme-matched)."""
    captured = []
    _plt = sys.modules.get("matplotlib.pyplot")
    if _plt is None:
        return captured
    # Re-apply now in case a library (statsmodels/SHAP) was imported after the
    # first theme pass; also patches seaborn/mplfinance if they just appeared.
    _apply_chart_theme(_ECLIPSE_THEME or {})
    try:
        _nums = list(_plt.get_fignums())
    except Exception:
        return captured
    for _idx, _num in enumerate(_nums):
        _fig = None
        try:
            _fig = _plt.figure(_num)
            _normalize_figure_theme(_fig)
            # Unique per capture batch: two analysis calls in one run must not
            # both write figure-1.png (the second overwrote the first and its
            # artifact id could not be resolved).
            _name = "figure-%d-%d.png" % (_figure_time.time_ns(), _idx + 1)
            _buf = _figure_io.BytesIO()
            try:
                _fig.savefig(
                    _buf, format="png", transparent=True,
                    bbox_inches="tight", pad_inches=0.12, dpi=144,
                )
            except TypeError:
                _fig.savefig(_buf, format="png", transparent=True, bbox_inches="tight")
            _data = _buf.getvalue()
            if _data:
                _write_artifact(_name, _data)
                captured.append({
                    "name": _name, "kind": "image", "mediaType": "image/png",
                    "origin": "matplotlib",
                })
        except Exception:
            pass
        finally:
            try:
                if _fig is not None:
                    _plt.close(_fig)
            except Exception:
                pass
    return captured'''


class FigurePayload(BaseModel):
    """Metadata for one computed figure that crossed the sandbox boundary.

    `is_evidence` is always False: a picture is the easiest way to break the
    retrieved-vs-computed rule, so the label is part of the contract.
    """

    model_config = _CAMEL

    kind: str = "image"
    label: str = "computed"
    artifact: Optional[str] = None
    artifact_id: Optional[str] = None
    media_type: Optional[str] = None
    sha256: Optional[str] = None
    bytes: Optional[int] = None
    series: list[dict[str, Any]] = Field(default_factory=list)
    seed: Optional[int] = None
    origin: Optional[str] = None
    format: Optional[str] = None
    width: Optional[int] = None
    height: Optional[int] = None

    @property
    def is_evidence(self) -> bool:
        return False

    def to_dict(self) -> dict[str, Any]:
        out = {
            "kind": self.kind, "label": self.label, "artifact": self.artifact,
            "series": list(self.series), "seed": self.seed, "isEvidence": False,
        }
        for key in (
            "artifact_id", "media_type", "sha256", "bytes", "origin", "format",
            "width", "height",
        ):
            value = getattr(self, key)
            if value is not None:
                # camelCase on the wire, matching every other payload here.
                camel = "".join(
                    part if i == 0 else part.title()
                    for i, part in enumerate(key.split("_"))
                )
                out[camel] = value
        return out


#: Optional plotting/quant libraries: when a program imports one that is not
#: installed, the honest answer is LIBRARY_UNAVAILABLE naming the requirements
#: file, not a generic traceback that sends the model hunting.
OPTIONAL_LIBRARY_HINTS: dict[str, tuple[str, str]] = {
    "seaborn": ("seaborn", "python/analysis-requirements.txt"),
    "mplfinance": ("mplfinance", "python/analysis-requirements.txt"),
    "linearmodels": ("linearmodels", "python/requirements-quant.txt"),
    "pymc": ("pymc", "python/requirements-quant-bayesian.txt (Bayesian feature pack)"),
    "arviz": ("arviz", "python/requirements-quant-bayesian.txt (Bayesian feature pack)"),
}


def _module_present(module: str) -> bool:
    """Whether the SANDBOX interpreter's site-packages has this module."""
    try:
        from .execution import interpreter_path  # noqa: PLC0415
        from ..python_env.paths import installed_modules  # noqa: PLC0415
        from ..python_env.paths import site_packages  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        try:
            return importlib.util.find_spec(module) is not None
        except Exception:  # noqa: BLE001
            return False
    try:
        managed = site_packages()
        if managed is not None:
            target = Path(managed)
            if (target / module).exists() or (target / f"{module}.py").exists():
                return True
        if module in tuple(installed_modules() or ()):
            return True
        exe = interpreter_path()
        if exe:
            root = Path(exe).parent
            candidates = [root / "Lib" / "site-packages", root / "lib" / "site-packages"]
            lib_dir = root.parent / "lib" if root.name == "bin" else root / "lib"
            if lib_dir.is_dir():
                candidates.extend(sorted(lib_dir.glob("python*/site-packages")))
            for candidate in candidates:
                if (candidate / module).exists() or (candidate / f"{module}.py").exists():
                    return True
            return False
        return importlib.util.find_spec(module) is not None
    except Exception:  # noqa: BLE001
        return False


def missing_library_message(requested: Iterable[str]) -> Optional[tuple[str, str]]:
    """Return (code, message) for an allowlisted-but-uninstalled optional lib."""
    missing = [
        name for name in dict.fromkeys(str(n) for n in requested or ())
        if name in OPTIONAL_LIBRARY_HINTS and not _module_present(name)
    ]
    if not missing:
        return None
    hints = []
    for name in missing:
        package, where = OPTIONAL_LIBRARY_HINTS[name]
        hints.append(f"{package} ({where})")
    message = (
        f"LIBRARY_UNAVAILABLE: {', '.join(missing)} is not installed in the analysis "
        f"runtime. Install it from {', '.join(hints)} and run the analysis again."
    )
    return "LIBRARY_UNAVAILABLE", message


_HEX_COLOR = __import__("re").compile(r"^#[0-9a-fA-F]{6}$")


def clean_chart_palette(palette: Any) -> dict[str, Any]:
    """Sanitize the browser's active chart palette for the sandbox payload."""
    if not isinstance(palette, dict):
        return {}
    raw_series = palette.get("series")
    if not isinstance(raw_series, (list, tuple)):
        raw_series = []
    series = [
        color.lower() for color in raw_series
        if isinstance(color, str) and _HEX_COLOR.match(color)
    ][:12]
    cleaned: dict[str, Any] = {}
    if series:
        cleaned["series"] = series
    for key in ("up", "down"):
        value = palette.get(key)
        if isinstance(value, str) and _HEX_COLOR.match(value):
            cleaned[key] = value.lower()
    return cleaned


def chart_theme_payload(name: Optional[str] = "eclipse-dark", palette: Any = None) -> dict[str, Any]:
    """The active Eclipse chart theme in a sandbox-safe JSON shape."""
    base_name = "eclipse-light" if str(name) == "eclipse-light" else "eclipse-dark"
    cleaned = clean_chart_palette(palette)
    theme = resolve_theme(
        base_name,
        series_colors=cleaned.get("series") or None,
        up_color=cleaned.get("up"),
        down_color=cleaned.get("down"),
    )
    scheme = "light" if base_name == "eclipse-light" else "dark"
    return {
        "name": base_name,
        "scheme": scheme,
        "rc": dict(theme.rc),
        "palette": list(theme.palette),
        "up": theme.up,
        "down": theme.down,
        "ink": theme.ink,
        "muted": theme.muted,
        "grid": theme.grid,
        "axis": theme.axis,
    }


def chart_themes_payload() -> dict[str, dict[str, Any]]:
    return {name: chart_theme_payload(name) for name in THEMES}


def media_type(name: str) -> str:
    lowered = name.lower()
    if lowered.endswith(".csv"):
        return "text/csv"
    if lowered.endswith(".json"):
        return "application/json"
    if lowered.endswith(".png"):
        return "image/png"
    if lowered.endswith(".svg"):
        return "image/svg+xml"
    if lowered.endswith(".jpg") or lowered.endswith(".jpeg"):
        return "image/jpeg"
    if lowered.endswith(".txt") or lowered.endswith(".md"):
        return "text/plain"
    return "application/octet-stream"


def collect_artifacts(output_dir: Path, stage: Path) -> list[Any]:
    """Collect only the files the run wrote into its declared `output/` folder.

    Kept here so `execution.py` stays under its size ratchet; re-exported from
    that module for callers/tests that imported `_collect_artifacts`.
    """
    from .execution import ArtifactRef  # noqa: PLC0415 - avoid import cycle

    refs: list[Any] = []
    source_dir = stage / "output"
    if not source_dir.is_dir():
        return refs
    output_dir.mkdir(parents=True, exist_ok=True)
    for path in sorted(source_dir.iterdir()):
        if not path.is_file():
            continue
        try:
            if path.stat().st_size > MAX_ARTIFACT_BYTES:
                continue
        except OSError:
            continue
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        name = path.name
        dest = output_dir / name
        try:
            dest.write_bytes(data)
        except OSError:
            continue
        refs.append(ArtifactRef(
            name=name, path=str(dest), sha256=digest, bytes=len(data),
            media_type=media_type(name),
        ))
    return refs


def _artifact_figure(
    ref: Any, *, origin: str, kind: str = "image",
) -> FigurePayload:
    name = getattr(ref, "name", None) or (ref.get("name") if isinstance(ref, dict) else None)
    media = (
        getattr(ref, "media_type", None)
        or (ref.get("mediaType") if isinstance(ref, dict) else None)
        or media_type(str(name or ""))
    )
    fmt = "svg" if str(media).startswith("image/svg") else (
        "png" if str(media).startswith("image/") else None
    )
    return FigurePayload(
        kind=kind,
        label="computed",
        artifact=str(name) if name else None,
        media_type=str(media) if media else None,
        sha256=getattr(ref, "sha256", None) or (ref.get("sha256") if isinstance(ref, dict) else None),
        bytes=getattr(ref, "bytes", None) or (ref.get("bytes") if isinstance(ref, dict) else None),
        origin=origin,
        format=fmt,
    )


def build_figures(
    outputs: dict[str, Any],
    artifacts: Iterable[Any],
    *,
    recipe_figure: Optional[FigurePayload] = None,
) -> list[FigurePayload]:
    """Every computed figure on one run: recipe + auto-captured + image files."""
    refs = list(artifacts or ())
    by_name = {
        str(getattr(ref, "name", "") or (ref.get("name") if isinstance(ref, dict) else "")): ref
        for ref in refs
    }
    figures: list[FigurePayload] = []
    seen: set[tuple[str, str]] = set()

    def _add(fig: FigurePayload) -> None:
        key = (str(fig.artifact or ""), str(fig.format or fig.kind))
        if key in seen:
            return
        seen.add(key)
        figures.append(fig)

    if recipe_figure is not None:
        _add(recipe_figure)

    raw_matplotlib = outputs.get("__matplotlib_figures__") if isinstance(outputs, dict) else None
    if isinstance(raw_matplotlib, list):
        for entry in raw_matplotlib:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get("name") or "")
            ref = by_name.get(name)
            if ref is not None:
                _add(_artifact_figure(ref, origin=str(entry.get("origin") or "matplotlib")))

    plotly = outputs.get("__plotly_figures__") if isinstance(outputs, dict) else None
    if isinstance(plotly, list):
        for _ in plotly:
            # Each captured Plotly figure has no artifact filename, so append
            # directly rather than deduplicating on ("", "plotly").
            figures.append(FigurePayload(
                kind="plotly", label="computed", origin="plotly", format="plotly",
            ))

    # An explicit image artifact (SVG/PNG) the program wrote itself is a figure
    # too, even when it closed the Matplotlib figure before capture.
    for ref in refs:
        name = str(getattr(ref, "name", None) or (ref.get("name") if isinstance(ref, dict) else "") or "")
        media = str(
            getattr(ref, "media_type", None)
            or (ref.get("mediaType") if isinstance(ref, dict) else None)
            or media_type(name)
        ).lower()
        if media.startswith("image/") and not name.lower().endswith((".jpg", ".jpeg")):
            _add(_artifact_figure(ref, origin="artifact"))
    return figures


__all__ = [
    "FIGURE_CAPTURE_PRELUDE",
    "FigurePayload",
    "MAX_ARTIFACT_BYTES",
    "build_figures",
    "chart_theme_payload",
    "chart_themes_payload",
    "clean_chart_palette",
    "collect_artifacts",
    "media_type",
    "missing_library_message",
    "OPTIONAL_LIBRARY_HINTS",
]
