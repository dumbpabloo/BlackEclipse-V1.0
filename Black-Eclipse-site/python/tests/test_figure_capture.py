"""Multi-library plotting in the sandbox: capture, theming, optional packs.

Phase 1/2/3 contract tests: Matplotlib figures are auto-captured as computed
artifacts (never evidence), Seaborn theme application keeps the Eclipse
palette/transparency, Plotly figures are captured on both runners, and an
allowlisted-but-uninstalled optional library refuses honestly.
"""

from __future__ import annotations

import pytest

from harness.code import sandbox as sandbox_mod
from harness.code.execution import (
    AnalysisRequest,
    check_imports,
    interpreter_path,
    run_analysis,
)
from harness.code.figure_capture import (
    OPTIONAL_LIBRARY_HINTS,
    build_figures,
    chart_theme_payload,
    missing_library_message,
)
from harness.code.kernel import KernelPool
from harness.code.quant_imports import SANDBOX_QUANT_ALLOWLIST


def _has_runner() -> bool:
    try:
        sandbox_mod.select_backend()
    except sandbox_mod.SandboxUnavailable:
        return False
    return bool(interpreter_path())


requires_runner = pytest.mark.skipif(not _has_runner(), reason="sandbox/interpreter unavailable")


def test_plotting_stack_is_allowlisted_and_core():
    for name in ("matplotlib", "seaborn", "mplfinance", "linearmodels", "pymc", "arviz"):
        assert name in SANDBOX_QUANT_ALLOWLIST
    assert check_imports("import matplotlib\n") == []
    assert check_imports("import seaborn as sns\nimport mplfinance as mpf\n") == []


def test_build_figures_preserves_multiple_plotly_captures():
    figs = build_figures(
        {"__plotly_figures__": [{"data": [{"x": [1]}]}, {"data": [{"x": [2]}]}]},
        [],
    )
    assert len(figs) == 2
    assert all(f.format == "plotly" and f.label == "computed" and not f.is_evidence for f in figs)


@requires_runner
def test_matplotlib_figure_is_auto_captured_as_computed_artifact(tmp_path):
    source = (
        "import matplotlib\n"
        "matplotlib.use('Agg')\n"
        "import matplotlib.pyplot as plt\n"
        "fig, ax = plt.subplots(figsize=(5, 2.5))\n"
        "ax.plot([1, 2, 3], [2, 1, 4])\n"
        "ax.set_title('Captured')\n"
        "result = {'ok': True}\n"
    )
    res = run_analysis(
        AnalysisRequest(source=source, purpose="auto capture", timeout_s=90),
        output_dir=tmp_path,
    )
    assert res.status == "ok", res.stderr
    assert res.artifacts and res.artifacts[0].media_type == "image/png"
    assert res.figures and res.figures[0].artifact == res.artifacts[0].name
    assert res.figures[0].label == "computed"
    assert res.figures[0].to_dict()["isEvidence"] is False
    assert res.figure is not None and res.source == source
    assert (tmp_path / res.artifacts[0].name).is_file()


@requires_runner
def test_seaborn_theme_preset_keeps_transparent_background_and_captures(tmp_path):
    source = (
        "import matplotlib\n"
        "import seaborn as sns\n"
        "sns.set_theme()\n"
        "import matplotlib.pyplot as plt\n"
        "fig, ax = plt.subplots(figsize=(5, 2.5))\n"
        "ax.plot([1, 2, 3], [3, 2, 4])\n"
        "face = matplotlib.rcParams['figure.facecolor']\n"
        "backend = matplotlib.get_backend()\n"
        "result = {'face': face, 'backend': backend}\n"
    )
    res = run_analysis(
        AnalysisRequest(
            source=source, purpose="seaborn theme", timeout_s=90,
            chart_theme="eclipse-light",
            chart_palette={"series": ["#112233", "#abcdef"], "up": "#00ff00", "down": "#ff0000"},
        ),
        output_dir=tmp_path,
    )
    assert res.status == "ok", res.stderr
    assert res.outputs["face"] == "none"
    assert str(res.outputs["backend"]).lower() == "agg"
    assert res.figures and res.figures[0].label == "computed"
    try:
        from PIL import Image
    except Exception:  # noqa: BLE001
        Image = None
    if Image is not None:
        im = Image.open(tmp_path / res.figures[0].artifact).convert("RGBA")
        for corner in (
            im.getpixel((0, 0)), im.getpixel((im.width - 1, 0)),
            im.getpixel((0, im.height - 1)), im.getpixel((im.width - 1, im.height - 1)),
        ):
            assert corner[3] == 0, f"figure background is not transparent: {corner}"


@requires_runner
def test_plotly_figure_capture_works_in_one_shot_and_kernel(tmp_path):
    source = (
        "import plotly.graph_objects as go\n"
        "fig = go.Figure(data=[go.Scatter(x=[1, 2], y=[3, 4])])\n"
        "fig.show()\n"
        "result = {'ok': True}\n"
    )
    res = run_analysis(
        AnalysisRequest(source=source, purpose="plotly one-shot", timeout_s=90),
        output_dir=tmp_path,
    )
    assert res.status == "ok", res.stderr
    assert len(res.outputs.get("__plotly_figures__") or []) == 1
    assert any(f.format == "plotly" and f.label == "computed" for f in res.figures)

    pool = KernelPool(max_kernels=1, idle_s=30.0)
    try:
        kernel = pool.acquire("session:figure-kernel")
        assert kernel is not None
        out = kernel.execute(
            AnalysisRequest(source=source, purpose="plotly kernel", timeout_s=90),
            output_dir=tmp_path / "kernel",
        )
        assert out.status == "ok", out.stderr
        assert len(out.outputs.get("__plotly_figures__") or []) == 1
        assert any(f.format == "plotly" for f in out.figures)
    finally:
        pool.close_all()


def test_chart_theme_payload_matches_dark_and_light_presets():
    dark = chart_theme_payload("eclipse-dark")
    light = chart_theme_payload("eclipse-light")
    assert dark["name"] == "eclipse-dark" and light["name"] == "eclipse-light"
    assert dark["rc"]["figure.facecolor"] == "none"
    assert light["rc"]["text.color"] == "#111827"
    assert dark["palette"][0] == "#A9D95C"
    assert dark["rc"]["figure.figsize"] == [9.0, 5.6]
    assert "grid" in light and "axis" in light
    custom = chart_theme_payload(
        "eclipse-light",
        {"series": ["#112233", "#ABCDEF"], "up": "#00ff00", "down": "#ff0000"},
    )
    assert custom["palette"] == ["#112233", "#abcdef"]
    assert custom["up"] == "#00ff00" and custom["down"] == "#ff0000"
    assert custom["rc"]["text.color"] == "#111827"


def test_plotting_theme_request_preloads_matplotlib_for_seaborn():
    from harness.code.quant_imports import preload_modules

    seaborn_preload = preload_modules("import seaborn as sns\nresult = {}\n")
    assert "seaborn" in seaborn_preload and "matplotlib" in seaborn_preload
    mpl_preload = preload_modules("import mplfinance as mpf\nresult = {}\n")
    assert "mplfinance" in mpl_preload and "matplotlib" in mpl_preload


def test_analysis_env_puts_managed_site_packages_on_pythonpath(monkeypatch, tmp_path):
    """Preload runs before extra_paths is inserted, so env must carry it."""
    import os
    import harness.python_env.paths as paths
    from harness.code.quant_imports import analysis_env

    monkeypatch.setattr(paths, "site_packages", lambda: tmp_path)
    env = analysis_env(tmp_path / "stage", source="import matplotlib\n")
    parts = env.get("PYTHONPATH", "").split(os.pathsep)
    assert str(tmp_path) in parts


def test_optional_bayesian_library_refuses_honestly_when_absent():
    msg = missing_library_message(["pymc"])
    if msg is None:
        pytest.skip("pymc is installed in this interpreter")
    code, reason = msg
    assert code == "LIBRARY_UNAVAILABLE"
    assert "requirements-quant-bayesian.txt" in reason
    assert set(("seaborn", "mplfinance", "linearmodels", "pymc", "arviz")) <= set(OPTIONAL_LIBRARY_HINTS)


@requires_runner
def test_missing_optional_library_refusal_from_analysis_run():
    if missing_library_message(["pymc"]) is None:
        pytest.skip("pymc is installed in this interpreter")
    res = run_analysis(AnalysisRequest(source="import pymc\nresult = {}\n", purpose="bayes", timeout_s=30))
    assert res.status == "refused"
    assert res.code == "LIBRARY_UNAVAILABLE"
    assert "requirements-quant-bayesian.txt" in res.stderr


def test_build_figures_includes_explicit_image_artifact_without_capture():
    class _Ref:
        name = "custom.svg"
        media_type = "image/svg+xml"
        sha256 = "a" * 64
        bytes = 42

    figs = build_figures({}, [_Ref()])
    assert len(figs) == 1
    assert figs[0].artifact == "custom.svg"
    assert figs[0].format == "svg"
    assert figs[0].to_dict()["isEvidence"] is False


@requires_runner
def test_analysis_run_result_carries_figures_source_and_event_payload(tmp_path):
    import asyncio
    from harness.analysis_tools import analysis_run
    from harness.schemas import ModelSettings
    from harness.tools import ToolContext, ToolRegistry

    events = []

    async def fake_emit(_ctx, name, data):
        events.append((name, data))

    import harness.code.tools as code_tools
    original = code_tools.emit_code_event
    code_tools.emit_code_event = fake_emit
    try:
        ctx = ToolContext(
            run_id="run_fig_capture",
            log=lambda *_: None,
            user_id="local",
            model_settings=ModelSettings(provider="ollama", model="llama3.1"),
            tool_registry=ToolRegistry(),
            memory_store=None,
            analysis_enabled=True,
        )
        source = (
            "import matplotlib\n"
            "import matplotlib.pyplot as plt\n"
            "fig, ax = plt.subplots()\n"
            "ax.plot([1, 2], [2, 4])\n"
            "result = {'slope': 2}\n"
        )
        _text, data = asyncio.run(analysis_run({
            "source": source, "purpose": "capture event payload", "timeout_s": 90,
        }, ctx))
        assert data["status"] == "ok"
        assert data["source"] == source
        assert data["figures"] and data["figures"][0]["label"] == "computed"
        completed = [payload for name, payload in events if name == "analysis.completed"]
        assert completed
        blob = completed[-1]["result"]
        assert blob["figures"] and blob["figures"][0]["isEvidence"] is False
        assert blob["source"] == source
    finally:
        code_tools.emit_code_event = original


@requires_runner
def test_analysis_run_uses_ctx_theme_and_palette_in_sandbox(tmp_path):
    import asyncio
    from harness.analysis_tools import analysis_run
    from harness.schemas import ModelSettings
    from harness.tools import ToolContext, ToolRegistry

    import harness.code.tools as code_tools
    original = code_tools.emit_code_event

    async def fake_emit(_ctx, _name, _data):
        return None

    code_tools.emit_code_event = fake_emit
    try:
        ctx = ToolContext(
            run_id="run_theme_ctx",
            log=lambda *_: None,
            user_id="local",
            model_settings=ModelSettings(provider="ollama", model="llama3.1"),
            tool_registry=ToolRegistry(),
            memory_store=None,
            analysis_enabled=True,
            chart_theme="eclipse-light",
            chart_palette={"series": ["#112233", "#abcdef"], "up": "#00ff00", "down": "#ff0000"},
        )
        source = (
            "import matplotlib\n"
            "import matplotlib.pyplot as plt\n"
            "fig, ax = plt.subplots()\n"
            "ax.plot([1, 2], [2, 4])\n"
            "result = {\n"
            "  'ink': matplotlib.rcParams['text.color'],\n"
            "  'face': matplotlib.rcParams['figure.facecolor'],\n"
            "  'figsize': list(matplotlib.rcParams['figure.figsize']),\n"
            "}\n"
        )
        _text, data = asyncio.run(analysis_run({
            "source": source, "purpose": "theme ctx propagation", "timeout_s": 90,
        }, ctx))
        assert data["status"] == "ok", data
        assert data["outputs"]["ink"] == "#111827"
        assert data["outputs"]["face"] == "none"
        assert data["outputs"]["figsize"] == [9.0, 5.6]
    finally:
        code_tools.emit_code_event = original


@requires_runner
def test_plotly_capture_uses_transparent_eclipse_template():
    source = (
        "import plotly.graph_objects as go\n"
        "fig = go.Figure(data=[go.Scatter(x=[1, 2], y=[3, 4])])\n"
        "fig.show()\n"
        "result = {'ok': True}\n"
    )
    res = run_analysis(
        AnalysisRequest(source=source, purpose="plotly theme", timeout_s=60,
                        chart_theme="eclipse-light"),
    )
    assert res.status == "ok", res.stderr
    layout = res.outputs["__plotly_figures__"][0]["layout"]
    template_layout = layout.get("template", {}).get("layout", layout)
    assert template_layout.get("paper_bgcolor") == "rgba(0,0,0,0)"
    assert template_layout.get("plot_bgcolor") == "rgba(0,0,0,0)"
    assert template_layout.get("xaxis", {}).get("gridcolor") == "#0f172a14"


@requires_runner
@pytest.mark.parametrize("tail", ["result = 42", "result = [1, 2, 3]", "result = 'done'"])
def test_matplotlib_capture_survives_non_dict_result(tmp_path, tail):
    """A scalar/list/str `result` must not crash the host or drop the figure."""
    source = (
        "import matplotlib\n"
        "import matplotlib.pyplot as plt\n"
        "fig, ax = plt.subplots(figsize=(5, 2.5))\n"
        "ax.plot([1, 2, 3], [2, 1, 4])\n"
        f"{tail}\n"
    )
    res = run_analysis(
        AnalysisRequest(source=source, purpose="scalar result capture", timeout_s=90),
        output_dir=tmp_path,
    )
    assert res.status == "ok", res.stderr
    assert res.figures and res.figures[0].label == "computed"
    assert res.outputs.get("result") is not None
    assert "__matplotlib_figures__" in res.outputs


@requires_runner
def test_two_analysis_runs_in_one_dir_get_distinct_figure_names(tmp_path):
    """Two captures in one run must not collide on figure-1.png."""
    source = (
        "import matplotlib\n"
        "import matplotlib.pyplot as plt\n"
        "fig, ax = plt.subplots(figsize=(4, 2))\n"
        "ax.plot([1, 2, 3], [1, 2, 3])\n"
        "result = 1\n"
    )
    first = run_analysis(
        AnalysisRequest(source=source, purpose="first capture", timeout_s=90),
        output_dir=tmp_path,
    )
    second = run_analysis(
        AnalysisRequest(source=source, purpose="second capture", timeout_s=90),
        output_dir=tmp_path,
    )
    assert first.status == "ok" and second.status == "ok"
    name_a = first.figures[0].artifact
    name_b = second.figures[0].artifact
    assert name_a and name_b and name_a != name_b
    assert (tmp_path / name_a).is_file() and (tmp_path / name_b).is_file()


@requires_runner
def test_kernel_matplotlib_capture_survives_non_dict_result(tmp_path):
    """The persistent notebook kernel keeps the figure when `result` is scalar."""
    source = (
        "import matplotlib\n"
        "import matplotlib.pyplot as plt\n"
        "fig, ax = plt.subplots(figsize=(4, 2))\n"
        "ax.plot([1, 2], [2, 1])\n"
        "result = 7\n"
    )
    pool = KernelPool(max_kernels=1, idle_s=30.0)
    try:
        kernel = pool.acquire("session:figure-scalar")
        assert kernel is not None
        out = kernel.execute(
            AnalysisRequest(source=source, purpose="kernel scalar", timeout_s=90),
            output_dir=tmp_path / "kernel",
        )
        assert out.status == "ok", out.stderr
        assert out.figures and out.figures[0].label == "computed"
        assert out.outputs.get("result") == 7
    finally:
        pool.close_all()
