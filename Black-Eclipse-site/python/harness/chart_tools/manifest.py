"""Validation for Chart Tool manifests and sources.

A Chart Tool is a versioned package: a manifest plus either a declarative
specification (compute expressions + display-list draw commands) or a
sandboxed JavaScript module. Validation happens before anything reaches the
browser; the browser mirrors the same closed vocabulary in
`src/lib/chart/tools/manifest.ts`.
"""

from __future__ import annotations

import json
import re
from typing import Any

KINDS = ("overlay", "pane", "dock", "study", "model")
PLACEMENTS = ("overlay", "pane", "dock")
DATA_NEEDS = (
    "bars", "quote", "trades", "footprint", "profile",
    "depthSnapshot", "depthHistory", "liquidations", "rollup",
)
CAPABILITIES = ("trades", "depth", "depthHistory", "liquidations")
DRAW_PRIMITIVES = (
    "line", "histogram", "bars", "candles", "cells", "heatmap", "markers",
    "band", "regime", "rule", "zone", "text", "table", "gauge", "legend",
    "readout", "unavailable",
)
EXPR_FUNCTIONS = {
    "abs", "add", "clip", "cumsum", "diff", "div", "ema", "log", "max", "min",
    "mul", "ratio", "rolling_max", "rolling_mean", "rolling_min", "rolling_std",
    "rolling_sum", "shift", "sqrt", "sub", "sum",
}
_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
_SEMVER = re.compile(r"^\d+\.\d+\.\d+$")
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
_OP = re.compile(r"[+\-*/(),<>=!?:]+")
_MAX_EXPR = 600
_MAX_SOURCE = 64_000
_MAX_DRAW = 80

BANNED_JS = (
    "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts",
    "eval", "Function", "document", "window", "parent", "top", "globalThis",
    "self", "localStorage", "sessionStorage", "indexedDB", "require", "import ",
    "process", "Deno", "Bun", "postMessage", "Worker", "SharedWorker",
    "navigator", "crypto", "open(", "location", "cookie", "sendBeacon",
)


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", str(value or "").strip().lower()).strip("-")
    if len(slug) < 2:
        slug = f"tool-{slug}" if slug else "chart-tool"
    return slug[:48]


def validate_manifest(raw: Any) -> tuple[dict[str, Any], list[str]]:
    """Return (normalized manifest, issues)."""
    issues: list[str] = []
    if not isinstance(raw, dict):
        return {}, ["manifest must be an object"]
    m = dict(raw)
    sid = m.get("id")
    if not isinstance(sid, str) or not sid.strip():
        issues.append("id is required")
        sid = ""
    slug = slugify(sid) if sid else ""
    if sid and not _SLUG.match(slug):
        issues.append("id must be a short lowercase slug")
    m["id"] = slug
    name = m.get("name")
    if not isinstance(name, str) or not name.strip():
        issues.append("name is required")
    else:
        m["name"] = name.strip()[:80]
    version = str(m.get("version") or "1.0.0").strip()
    if not _SEMVER.match(version):
        issues.append("version must be semver (e.g. 1.0.0)")
    m["version"] = version if _SEMVER.match(version) else "1.0.0"
    kind = m.get("kind")
    if kind not in KINDS:
        issues.append(f"kind must be one of {', '.join(KINDS)}")
        kind = "pane"
    m["kind"] = kind
    m["description"] = str(m.get("description") or "").strip()[:400]

    params = m.get("params") if isinstance(m.get("params"), dict) else {}
    clean_params: dict[str, Any] = {}
    for key, spec in list(params.items())[:24]:
        if not isinstance(key, str) or not _IDENT.fullmatch(key):
            issues.append(f"invalid param name: {key!r}")
            continue
        if not isinstance(spec, dict):
            issues.append(f"param {key} must be an object")
            continue
        ptype = spec.get("type", "float")
        if ptype not in ("int", "float", "bool", "string", "select"):
            issues.append(f"param {key} has unsupported type")
            continue
        clean_params[key] = {
            "type": ptype,
            "default": spec.get("default"),
            **({"min": spec["min"]} if isinstance(spec.get("min"), (int, float)) else {}),
            **({"max": spec["max"]} if isinstance(spec.get("max"), (int, float)) else {}),
            **({"options": spec["options"][:40]} if isinstance(spec.get("options"), list) else {}),
            **({"label": str(spec["label"])[:60]} if isinstance(spec.get("label"), str) else {}),
        }
    m["params"] = clean_params

    needs = m.get("dataNeeds") if isinstance(m.get("dataNeeds"), list) else ["bars"]
    clean_needs = []
    for item in needs[:12]:
        if item not in DATA_NEEDS:
            issues.append(f"unknown dataNeed: {item!r}")
        elif item not in clean_needs:
            clean_needs.append(item)
    if not clean_needs:
        clean_needs = ["bars"]
    m["dataNeeds"] = clean_needs

    caps = m.get("capabilities") if isinstance(m.get("capabilities"), list) else []
    clean_caps = []
    for item in caps[:8]:
        if item not in CAPABILITIES:
            issues.append(f"unknown capability: {item!r}")
        elif item not in clean_caps:
            clean_caps.append(item)
    m["capabilities"] = clean_caps

    render = m.get("render") if isinstance(m.get("render"), dict) else {}
    mode = render.get("mode", "declarative")
    if mode not in ("declarative", "sandbox", "python"):
        issues.append("render.mode must be declarative, sandbox or python")
        mode = "declarative"
    m["render"] = {"mode": mode, **{k: v for k, v in render.items() if k not in ("mode", "source")}}
    limits = m.get("limits") if isinstance(m.get("limits"), dict) else {}
    m["limits"] = {
        "timeoutMs": max(50, min(5000, int(limits.get("timeoutMs") or 2000))),
        "maxPoints": max(10, min(50000, int(limits.get("maxPoints") or 5000))),
        "maxCells": max(10, min(50000, int(limits.get("maxCells") or 20000))),
    }
    settings = m.get("settingsSchema") if isinstance(m.get("settingsSchema"), dict) else {}
    m["settingsSchema"] = {str(k)[:40]: v for k, v in list(settings.items())[:24]}
    return m, issues


def _expr_identifiers(expr: str) -> list[str]:
    stripped = _OP.sub(" ", expr)
    stripped = _NUMBER.sub(" ", stripped)
    return _IDENT.findall(stripped)


def validate_expression(expr: Any) -> list[str]:
    issues: list[str] = []
    if not isinstance(expr, str) or not expr.strip():
        return ["expression must be a non-empty string"]
    if len(expr) > _MAX_EXPR:
        return ["expression is too long"]
    # Reject anything outside the closed character set.
    cleaned = _OP.sub(" ", _NUMBER.sub(" ", _IDENT.sub(" ", expr)))
    if cleaned.strip():
        issues.append(f"expression uses unsupported characters: {cleaned.strip()[:20]!r}")
    # Calls look like `name(`; verify every function name is allow-listed.
    for match in re.finditer(r"([A-Za-z_][A-Za-z0-9_]*)\s*\(", expr):
        if match.group(1) not in EXPR_FUNCTIONS:
            issues.append(f"function {match.group(1)!r} is not allowed")
    return issues


def validate_declarative(source: Any) -> tuple[dict[str, Any], list[str]]:
    issues: list[str] = []
    spec = source
    if isinstance(source, str):
        try:
            spec = json.loads(source)
        except ValueError as exc:
            return {}, [f"tool.json is not valid JSON: {exc}"]
    if not isinstance(spec, dict):
        return {}, ["declarative source must be an object"]
    compute = spec.get("compute") if isinstance(spec.get("compute"), dict) else {}
    if len(compute) > 40:
        issues.append("too many computed values (max 40)")
    for name, expr in list(compute.items())[:40]:
        if not isinstance(name, str) or not _IDENT.fullmatch(name):
            issues.append(f"invalid computed value name: {name!r}")
            continue
        for problem in validate_expression(expr):
            issues.append(f"compute.{name}: {problem}")
    draw = spec.get("draw")
    if not isinstance(draw, list):
        issues.append("draw must be an array of display-list commands")
        draw = []
    if len(draw) > _MAX_DRAW:
        issues.append(f"too many draw commands (max {_MAX_DRAW})")
    for i, cmd in enumerate(draw[: _MAX_DRAW + 1]):
        if not isinstance(cmd, dict):
            issues.append(f"draw[{i}] must be an object")
            continue
        t = cmd.get("t")
        if t not in DRAW_PRIMITIVES:
            issues.append(f"draw[{i}].t must be one of {', '.join(DRAW_PRIMITIVES)}")
    normalized = {"compute": compute, "draw": draw}
    if isinstance(spec.get("domain"), dict):
        normalized["domain"] = spec["domain"]
    return normalized, issues


def validate_sandbox(source: Any) -> tuple[dict[str, str], list[str]]:
    issues: list[str] = []
    if isinstance(source, str):
        try:
            parsed = json.loads(source)
            if isinstance(parsed, dict) and isinstance(parsed.get("source"), str):
                code = parsed["source"]
            else:
                code = source
        except ValueError:
            code = source
    elif isinstance(source, dict) and isinstance(source.get("source"), str):
        code = source["source"]
    else:
        return {}, ["sandbox source must be JavaScript text"]
    if not code.strip():
        return {}, ["sandbox source is empty"]
    if len(code) > _MAX_SOURCE:
        issues.append(f"source is too large (max {_MAX_SOURCE} bytes)")
    for token in BANNED_JS:
        pattern = re.escape(token) if not token.endswith("(") else re.escape(token)
        # Word-ish boundary for identifiers; plain substring for APIs with call parens.
        if token.endswith("("):
            hit = token in code
        else:
            hit = re.search(rf"(?<![A-Za-z0-9_$]){pattern}(?![A-Za-z0-9_$])", code) is not None
        if hit:
            issues.append(f"forbidden token in sandboxed tool: {token}")
    if "function" not in code and "=>" not in code:
        issues.append("sandboxed tool must export render/compute functions")
    return {"source": code}, issues


def validate_tool(payload: Any) -> tuple[dict[str, Any], list[str]]:
    """Validate a create/update payload: {manifest, source}."""
    if not isinstance(payload, dict):
        return {}, ["payload must be an object"]
    manifest, issues = validate_manifest(payload.get("manifest"))
    source = payload.get("source")
    mode = manifest.get("render", {}).get("mode", "declarative")
    if mode == "sandbox":
        clean_source, src_issues = validate_sandbox(source)
    elif mode == "python":
        from .python_runner import validate_python_model  # noqa: PLC0415

        clean_source, src_issues, _warnings = validate_python_model(source)
    else:
        clean_source, src_issues = validate_declarative(source)
    issues.extend(src_issues)
    return {"manifest": manifest, "source": clean_source, "mode": mode}, issues
