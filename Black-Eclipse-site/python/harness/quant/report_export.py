"""Export a research result as a self-contained HTML report or a notebook.

The export is a *record*, not a new computation. It reads the stored experiment,
its artifact and its run manifest and writes exactly those numbers, with the
assumptions, warnings, data fingerprint and the not-advice note attached.

No template engine, no JS dependency: one HTML file that opens anywhere, and a
notebook that a user can replay against the local runtime.
"""

from __future__ import annotations

import csv
import html
import io
import json
import os
from typing import Any, Optional

from .errors import ExperimentNotFound, QuantError


def _export_root() -> str:
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    return os.path.join(root, ".black-eclipse", "quant", "exports")


def _fmt(value: Any, digits: int = 4) -> str:
    if value is None:
        return "—"
    if isinstance(value, float):
        return f"{value:.{digits}f}"
    return str(value)


def _metric_rows(metrics: dict[str, Any]) -> str:
    rows = []
    for key in sorted(metrics):
        value = metrics[key]
        rows.append(
            f"<tr><th>{html.escape(key)}</th><td>{html.escape(_fmt(value))}</td></tr>"
        )
    return "\n".join(rows)


def _figures_html(artifact: dict[str, Any], *, figures: tuple[str, ...] = ("core", "risk")) -> str:
    """Render the artifact's charts as inline PNGs, best-effort.

    The report is a *record*: each figure is built from the same stored artifact
    the metrics came from, by the same `quant.visuals` builders the app's figure
    panel uses. Nothing is recomputed and no new data is read.

    Failure is never fatal. If matplotlib or the figure builders are unavailable,
    the section says so and the report still renders its numbers — a chart is an
    aid, not a source of truth.
    """
    try:
        import base64  # noqa: PLC0415 - only needed when figures render

        from ..charts.render import render_chart  # noqa: PLC0415
        from ..charts.spec import ChartSpec  # noqa: PLC0415
        from .visuals import build_figures  # noqa: PLC0415

        rendered: list[str] = []
        for figure in build_figures(artifact, figures=figures, theme="eclipse-dark"):
            if not figure.available or not figure.spec:
                continue
            png = render_chart(ChartSpec.model_validate(figure.spec))
            encoded = base64.b64encode(png).decode("ascii")
            rendered.append(
                f'<figure class="chart"><img alt="{html.escape(figure.title)}" '
                f'src="data:image/png;base64,{encoded}">'
                f"<figcaption>{html.escape(figure.title)}</figcaption></figure>"
            )
        if not rendered:
            return '<p class="note">No figures were available for this run.</p>'
        return "\n".join(rendered)
    except Exception as exc:  # noqa: BLE001 - a report must render without charts
        return f'<p class="note">Figures unavailable: {html.escape(str(exc))}</p>'


def render_experiment_html(experiment: dict[str, Any], artifact: dict[str, Any],
                           manifest: Optional[dict[str, Any]] = None) -> str:
    exp_id = experiment.get("id", "experiment")
    metrics = experiment.get("metrics") or artifact.get("metrics") or {}
    warnings = experiment.get("warnings") or artifact.get("warnings") or []
    cfg = artifact.get("configuration") or experiment.get("configuration") or {}
    data = (manifest or {}).get("data") or {}
    digest = (manifest or {}).get("digest") or "unavailable"
    symbols = ", ".join(data.get("symbols") or experiment.get("symbols") or [])
    strategies = ", ".join(
        f"{s.get('id')}@{s.get('version')}" for s in (manifest or {}).get("strategies") or []
    ) or f"{experiment.get('strategyId')}@{experiment.get('strategyVersion')}"
    warning_html = "".join(
        f"<li><code>{html.escape(str(w.get('code')))}</code> — {html.escape(str(w.get('message')))}</li>"
        for w in warnings
    ) or "<li>None reported.</li>"
    carry = (cfg.get("carry") or {})
    execution = cfg.get("execution") or {}
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Eclipse research report — {html.escape(exp_id)}</title>
<style>
  :root {{ color-scheme: dark; }}
  body {{ margin:0; background:#0a0a0b; color:#e8e8ea;
         font:14px/1.55 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }}
  .wrap {{ max-width:900px; margin:0 auto; padding:40px 24px 80px; }}
  h1 {{ font-size:26px; margin:0 0 4px; }} h2 {{ font-size:16px; margin:28px 0 10px;
       color:#c9c9cf; letter-spacing:.01em; }}
  .sub {{ color:#8b8b93; font-size:12px; }}
  .card {{ border:1px solid rgba(255,255,255,.08); border-radius:14px;
           background:rgba(255,255,255,.025); padding:16px 18px; margin:14px 0; }}
  table {{ width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }}
  th,td {{ text-align:left; padding:6px 8px; border-bottom:1px solid rgba(255,255,255,.06); }}
  th {{ color:#9a9aa3; font-weight:500; }}
  code {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }}
  ul {{ margin:6px 0 0 18px; padding:0; }}
  .note {{ color:#9a9aa3; font-size:12px; }}
  figure.chart {{ margin:18px 0 0; }}
  figure.chart img {{ width:100%; height:auto; border-radius:10px;
                     border:1px solid rgba(255,255,255,.06); display:block; }}
  figcaption {{ color:#9a9aa3; font-size:12px; margin-top:6px; }}
</style></head><body><div class="wrap">
  <h1>Eclipse research report</h1>
  <p class="sub">Experiment <code>{html.escape(exp_id)}</code> · {html.escape(str(experiment.get('kind')))} ·
     {html.escape(str(experiment.get('createdAt') or ''))}</p>

  <div class="card">
    <h2>Identity</h2>
    <p>Strategy: <strong>{html.escape(strategies)}</strong><br>
       Symbols: {html.escape(symbols or '—')} · Interval:
       {html.escape(str(experiment.get('interval') or cfg.get('interval') or '—'))}<br>
       Window: {html.escape(str(experiment.get('start') or cfg.get('start') or '—'))} →
       {html.escape(str(experiment.get('end') or cfg.get('end') or '—'))}</p>
  </div>

  <div class="card">
    <h2>Metrics</h2>
    <table>{_metric_rows(metrics)}</table>
    <p class="note">Every value was computed by the deterministic Eclipse engine and
       read from the stored artifact.</p>
  </div>

  <div class="card">
    <h2>Figures</h2>
    <p class="note">Built from the same stored artifact as the metrics above; the
       report does not recompute anything.</p>
    {_figures_html(artifact)}
  </div>

  <div class="card">
    <h2>Assumptions</h2>
    <p>Execution: <code>{html.escape(json.dumps(execution, sort_keys=True))}</code></p>
    <p>Carry: financing {html.escape(_fmt(carry.get('financing')))}, borrow
       {html.escape(_fmt(carry.get('borrow')))}, locate fees
       {html.escape(_fmt(carry.get('locateFees')))}, dividends
       {html.escape(_fmt(carry.get('dividends')))}.</p>
  </div>

  <div class="card">
    <h2>Warnings ({len(warnings)})</h2>
    <ul>{warning_html}</ul>
  </div>

  <div class="card">
    <h2>Reproducibility</h2>
    <p>Manifest digest: <code>{html.escape(str(digest))}</code><br>
       Engine: {html.escape(str((manifest or {}).get('engineVersion') or '—'))}<br>
       Data fingerprint: <code>{html.escape(json.dumps(data.get('series') or {}, sort_keys=True))}</code></p>
  </div>

  <p class="note">Research output, not investment advice. A backtest is evidence about
     the past under stated assumptions; it is not a forecast or a guarantee. Paper
     deployments place no orders. Verify any data or method against its source.</p>
</div></body></html>
"""


def render_notebook(experiment: dict[str, Any], artifact: dict[str, Any],
                    manifest: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    exp_id = experiment.get("id", "experiment")
    metrics = experiment.get("metrics") or artifact.get("metrics") or {}
    cells = [
        _md(f"# Eclipse research notebook — `{exp_id}`\n\n"
            f"Strategy `{experiment.get('strategyId')}@{experiment.get('strategyVersion')}`, "
            f"kind `{experiment.get('kind')}`.\n\n"
            "This notebook is a record of a stored experiment. It does not re-run "
            "or invent values by itself."),
        _code("import json\n"
              f"experiment_id = {exp_id!r}\n"
              "# Load the artifact from the local runtime (adjust the path if needed)\n"
              "artifact = json.load(open('artifact.json', encoding='utf-8'))\n"
              "metrics = artifact.get('metrics', {})\n"
              "metrics"),
        _md("## Metrics\n" + "\n".join(
            f"- **{k}**: {_fmt(v)}" for k, v in sorted(metrics.items())
        )),
        _md("## Warnings\n" + ("\n".join(
            f"- `{w.get('code')}` — {w.get('message')}" for w in
            (experiment.get('warnings') or [])) or "None reported.")),
        _md("## Reproducibility\n"
            f"- Manifest digest: `{(manifest or {}).get('digest')}`\n"
            f"- Engine: `{(manifest or {}).get('engineVersion')}`\n"
            "- Re-run with `reproduce_experiment` and compare metrics."),
        _md("## Disclaimer\nResearch output, not investment advice. Backtests are "
            "evidence about the past under stated assumptions."),
    ]
    return {
        "nbformat": 4, "nbformat_minor": 5,
        "metadata": {"kernelspec": {"name": "python3", "display_name": "Python 3"},
                     "language_info": {"name": "python"}},
        "cells": cells,
    }


def _md(source: str) -> dict[str, Any]:
    return {"cell_type": "markdown", "metadata": {}, "source": source.splitlines(True)}


def _code(source: str) -> dict[str, Any]:
    return {"cell_type": "code", "execution_count": None, "metadata": {},
            "outputs": [], "source": source.splitlines(True)}


def render_walkforward_folds_csv(artifact: dict[str, Any]) -> str:
    """Export walk-forward train/test folds and IS vs OOS metrics as CSV."""
    payload = artifact.get("payload") or {}
    windows = payload.get("windows") or artifact.get("windows") or []
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "fold", "train_start", "train_end", "test_start", "test_end",
        "is_total_return", "is_sharpe", "is_max_drawdown", "is_trade_count",
        "oos_available", "oos_total_return", "oos_sharpe", "oos_max_drawdown",
        "oos_trade_count", "best_params_json",
    ])
    for idx, seg in enumerate(windows, start=1):
        tr = seg.get("train") or {}
        te = seg.get("test") or {}
        ins = seg.get("inSample") or {}
        oos = seg.get("outOfSample") or {}
        writer.writerow([
            idx,
            tr.get("start"), tr.get("end"),
            te.get("start"), te.get("end"),
            ins.get("total_return"), ins.get("sharpe"),
            ins.get("max_drawdown"), ins.get("trade_count"),
            bool(seg.get("oosAvailable", False)),
            oos.get("total_return"), oos.get("sharpe"),
            oos.get("max_drawdown"), oos.get("trade_count"),
            json.dumps(seg.get("bestParams") or {}, sort_keys=True),
        ])
    return buf.getvalue()


def render_equity_curve_csv(artifact: dict[str, Any]) -> str:
    """Export equity curve (or walk-forward combined OOS equity) as CSV."""
    payload = artifact.get("payload") or {}
    points = (
        payload.get("combinedEquity")
        or artifact.get("equityCurve")
        or []
    )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["index", "ts", "equity"])
    for idx, pt in enumerate(points):
        if isinstance(pt, dict):
            writer.writerow([pt.get("index", idx), pt.get("ts"), pt.get("equity")])
    return buf.getvalue()


def render_trades_csv(artifact: dict[str, Any]) -> str:
    """Export trade log rows as CSV (accepts dicts or objects with `to_dict()`)."""
    raw_trades = artifact.get("trades") or (artifact.get("payload") or {}).get("trades") or []
    trades = [
        row.to_dict() if hasattr(row, "to_dict") and callable(row.to_dict) else row
        for row in raw_trades
    ]
    trades = [row for row in trades if isinstance(row, dict)]
    buf = io.StringIO()
    if not trades:
        writer = csv.writer(buf)
        writer.writerow(["symbol", "side", "qty", "entry_ts", "exit_ts", "entry_price", "exit_price", "pnl"])
        return buf.getvalue()
    columns = sorted({k for row in trades for k in row.keys()})
    writer = csv.DictWriter(buf, fieldnames=columns, extrasaction="ignore")
    writer.writeheader()
    for row in trades:
        writer.writerow({k: row.get(k) for k in columns})
    return buf.getvalue()


_EXPORT_FORMATS = ("html", "notebook", "ipynb", "csv_folds", "csv_equity", "csv_trades")


def export_experiment(store: Any, experiment_id: str, *,
                      fmt: str = "html") -> dict[str, Any]:
    """Write an export and return its path, content type and body."""
    if not experiment_id or "/" in experiment_id or "\\" in experiment_id or ".." in experiment_id:
        raise QuantError(f"invalid experiment id {experiment_id!r}")
    if fmt not in _EXPORT_FORMATS:
        raise QuantError(f"unsupported export format {fmt!r}",
                         detail={"formats": list(_EXPORT_FORMATS)})
    try:
        experiment = store.get_experiment(experiment_id)
        artifact = store.read_artifact(experiment_id)
    except ExperimentNotFound:
        raise
    try:
        manifest = store.get_run_manifest(experiment_id)
    except Exception:  # noqa: BLE001 - an old experiment may predate manifests
        manifest = None
    os.makedirs(_export_root(), exist_ok=True)
    if fmt == "html":
        body = render_experiment_html(experiment, artifact, manifest)
        path = os.path.join(_export_root(), f"{experiment_id}.html")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(body)
        return {"format": "html", "path": path, "mimeType": "text/html", "content": body}
    if fmt == "csv_folds":
        body = render_walkforward_folds_csv(artifact)
        path = os.path.join(_export_root(), f"{experiment_id}_folds.csv")
        with open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write(body)
        return {"format": "csv_folds", "path": path, "mimeType": "text/csv", "content": body}
    if fmt == "csv_equity":
        body = render_equity_curve_csv(artifact)
        path = os.path.join(_export_root(), f"{experiment_id}_equity.csv")
        with open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write(body)
        return {"format": "csv_equity", "path": path, "mimeType": "text/csv", "content": body}
    if fmt == "csv_trades":
        body = render_trades_csv(artifact)
        path = os.path.join(_export_root(), f"{experiment_id}_trades.csv")
        with open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write(body)
        return {"format": "csv_trades", "path": path, "mimeType": "text/csv", "content": body}
    notebook = render_notebook(experiment, artifact, manifest)
    body = json.dumps(notebook, indent=2)
    path = os.path.join(_export_root(), f"{experiment_id}.ipynb")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(body)
    return {"format": "notebook", "path": path,
            "mimeType": "application/x-ipynb+json", "content": body}


__all__ = [
    "export_experiment",
    "render_equity_curve_csv",
    "render_experiment_html",
    "render_notebook",
    "render_trades_csv",
    "render_walkforward_folds_csv",
]
