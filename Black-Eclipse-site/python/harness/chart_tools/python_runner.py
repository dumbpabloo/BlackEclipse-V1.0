"""Sandboxed Python Quant Model runner with LRU cache and diagnostics.

Reuses the existing isolated Python execution sandbox
(`python/harness/code/execution.py` + `quant_imports.py`) so AI-authored and
built-in quantitative models get numpy, pandas, scipy, statsmodels, arch,
hmmlearn, sklearn, etc. with AST import checks, runtime guard, no network,
and bounded memory/timeout.
"""

from __future__ import annotations

import ast
import hashlib
import json
import re
import threading
import time
from collections import OrderedDict
from typing import Any, Optional

from ..code.execution import AnalysisInput, AnalysisRequest, check_imports, run_analysis
from .eclipse_quant_sdk import ECLIPSE_QUANT_PRELUDE

_MAX_PY_SOURCE = 48_000
_DEFAULT_TIMEOUT_S = 10
_MAX_TIMEOUT_S = 20
_CACHE_MAX = 16

_LOOKAHEAD_RE = re.compile(r"\.shift\(\s*-\s*\d+")

_CACHE_LOCK = threading.Lock()
_RESULT_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()

_DRIVER_SOURCE = """
_eq_ctx = QuantContext(inputs["_eq_payload"])
run(_eq_ctx)
result = _eq_ctx.to_bundle()
"""


def validate_python_model(source: Any) -> tuple[dict[str, str], list[str], list[str]]:
    """Validate Python model source. Returns (normalized_source, errors, warnings)."""
    errors: list[str] = []
    warnings: list[str] = []

    if isinstance(source, dict) and isinstance(source.get("source"), str):
        code = source["source"]
    elif isinstance(source, str):
        code = source
    else:
        return {}, ["python model source must be a string or {source: string}"], []

    if not code.strip():
        return {}, ["python model source is empty"], []
    if len(code) > _MAX_PY_SOURCE:
        errors.append(f"python model source is too large (max {_MAX_PY_SOURCE} bytes)")

    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        return {"source": code}, [f"Python syntax error at line {exc.lineno}: {exc.msg}"], []

    has_run = any(
        isinstance(node, ast.FunctionDef) and node.name == "run"
        for node in tree.body
    )
    if not has_run:
        errors.append("python model must define a top-level `def run(ctx):` function")

    # Reuse the canonical AST import allowlist from code/execution.py.
    import_errs = check_imports(code)
    if import_errs:
        errors.append(f"Disallowed import(s): {', '.join(str(x) for x in import_errs)}")

    if _LOOKAHEAD_RE.search(code):
        warnings.append("Potential lookahead bias detected: `.shift(-N)` peeks into future bars.")

    return {"source": code}, errors, warnings


def _cache_key(
    slug: str,
    version: str,
    symbol: str,
    timeframe: str,
    params: dict[str, Any],
    bars: list[dict[str, Any]],
) -> str:
    last_bar = bars[-1] if bars else {}
    last_ts = last_bar.get("time") or last_bar.get("date") or ""
    last_close = last_bar.get("close") if isinstance(last_bar, dict) else ""
    raw = json.dumps(
        {
            "slug": slug,
            "version": version,
            "symbol": symbol,
            "timeframe": timeframe,
            "params": params,
            "count": len(bars),
            "lastTs": last_ts,
            "lastClose": last_close,
        },
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def clear_model_cache() -> None:
    with _CACHE_LOCK:
        _RESULT_CACHE.clear()


def _resolve_params(manifest: dict[str, Any], raw_params: Optional[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    specs = manifest.get("params") if isinstance(manifest.get("params"), dict) else {}
    given = raw_params if isinstance(raw_params, dict) else {}
    for key, spec in specs.items():
        if not isinstance(spec, dict):
            continue
        val = given.get(key, spec.get("default"))
        ptype = spec.get("type", "float")
        if val is None:
            out[key] = spec.get("default")
            continue
        try:
            if ptype == "int":
                num = int(round(float(val)))
                if isinstance(spec.get("min"), (int, float)):
                    num = max(int(spec["min"]), num)
                if isinstance(spec.get("max"), (int, float)):
                    num = min(int(spec["max"]), num)
                out[key] = num
            elif ptype == "float":
                num_f = float(val)
                if isinstance(spec.get("min"), (int, float)):
                    num_f = max(float(spec["min"]), num_f)
                if isinstance(spec.get("max"), (int, float)):
                    num_f = min(float(spec["max"]), num_f)
                out[key] = num_f
            elif ptype == "bool":
                out[key] = bool(val) if not isinstance(val, str) else val.lower() in ("true", "1", "yes")
            else:
                out[key] = str(val)[:128]
        except (TypeError, ValueError):
            out[key] = spec.get("default")
    return out


def run_python_model(
    *,
    slug: str,
    version: str,
    manifest: dict[str, Any],
    source: Any,
    symbol: str,
    market: str,
    timeframe: str,
    bars: list[dict[str, Any]],
    orderflow: Optional[dict[str, Any]] = None,
    params: Optional[dict[str, Any]] = None,
    instance_id: Optional[str] = None,
    timeout_s: Optional[int] = None,
    use_cache: bool = True,
    freshness: str = "live",
    data_source: str = "chart",
) -> dict[str, Any]:
    """Execute a Python quantitative model in the isolated sandbox."""
    normalized, errors, static_warnings = validate_python_model(source)
    if errors:
        return {
            "ok": False,
            "error": "INVALID_PYTHON_MODEL",
            "message": "; ".join(errors[:5]),
            "issues": errors,
        }

    resolved_params = _resolve_params(manifest, params)
    key = _cache_key(slug, version, symbol, timeframe, resolved_params, bars)
    if use_cache:
        with _CACHE_LOCK:
            cached = _RESULT_CACHE.get(key)
            if cached is not None:
                _RESULT_CACHE.move_to_end(key)
                copy = dict(cached)
                if instance_id:
                    copy["instanceId"] = instance_id
                copy["cached"] = True
                return copy

    code = normalized["source"]
    full_source = f"{ECLIPSE_QUANT_PRELUDE}\n\n{code}\n\n{_DRIVER_SOURCE}"
    limits = manifest.get("limits") if isinstance(manifest.get("limits"), dict) else {}
    max_points = int(limits.get("maxPoints") or 5000)
    eff_timeout = max(2, min(_MAX_TIMEOUT_S, int(timeout_s or _DEFAULT_TIMEOUT_S)))

    payload = {
        "symbol": symbol,
        "market": market,
        "timeframe": timeframe,
        "bars": bars[-max_points:],
        "orderflow": orderflow or {},
        "params": resolved_params,
        "title": manifest.get("name") or slug,
        "toolId": slug,
        "instanceId": instance_id or slug,
        "maxPoints": max_points,
    }

    t0 = time.monotonic()
    req = AnalysisRequest(
        source=full_source,
        inputs=[AnalysisInput(name="_eq_payload", kind="json", value=payload)],
        purpose=f"Chart Quant Model {slug}@{version} on {symbol} {timeframe}",
        timeout_s=eff_timeout,
    )
    res = run_analysis(req)
    compute_ms = round((time.monotonic() - t0) * 1000.0, 1)

    if res.status != "ok":
        detail = res.stderr or getattr(res, "reason", None) or getattr(res, "code", None) or f"Model execution ended with status '{res.status}'"
        return {
            "ok": False,
            "error": res.status.upper(),
            "message": str(detail)[:800],
            "computeMs": compute_ms,
        }

    bundle = res.outputs.get("result") if isinstance(res.outputs, dict) else None
    if not isinstance(bundle, dict):
        # Fallback if runner returned top-level dict directly
        bundle = res.outputs if isinstance(res.outputs, dict) and ("overlay" in res.outputs or "panes" in res.outputs or "monitor" in res.outputs) else None
    if not isinstance(bundle, dict):
        return {
            "ok": False,
            "error": "EMPTY_MODEL_OUTPUT",
            "message": "Model ran cleanly but produced no overlay, pane, or monitor output.",
            "computeMs": compute_ms,
        }

    warnings = list(static_warnings)
    for w in (bundle.get("warnings") or []):
        if isinstance(w, str) and w not in warnings:
            warnings.append(w)

    if len(bars) < 30:
        warnings.append(f"Small sample size ({len(bars)} bars); statistical estimates may be noisy.")

    out = {
        "ok": True,
        "instanceId": instance_id or bundle.get("instanceId") or slug,
        "toolId": slug,
        "title": bundle.get("title") or manifest.get("name") or slug,
        "version": version,
        "params": resolved_params,
        "metrics": bundle.get("metrics") or {},
        "diagnostics": {
            "computeMs": compute_ms,
            "barCount": len(bars),
            "warnings": warnings,
            "provenance": {
                "symbol": symbol,
                "market": market,
                "timeframe": timeframe,
                "source": data_source,
                "freshness": freshness,
                "isEvidence": False,
            },
        },
        "cached": False,
    }
    if bundle.get("overlay"):
        out["overlay"] = bundle["overlay"]
    if bundle.get("panes"):
        out["panes"] = bundle["panes"]
    if bundle.get("monitor"):
        out["monitor"] = bundle["monitor"]

    if use_cache:
        with _CACHE_LOCK:
            _RESULT_CACHE[key] = out
            _RESULT_CACHE.move_to_end(key)
            while len(_RESULT_CACHE) > _CACHE_MAX:
                _RESULT_CACHE.popitem(last=False)

    return out
