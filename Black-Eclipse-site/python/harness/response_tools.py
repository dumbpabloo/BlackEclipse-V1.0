"""Response-contract tools — the model's read-back for `eclipse-response` blocks.

The block contract is OWNED by the TS renderer (`src/lib/response/contract.ts`);
these tools expose it to the agent over the ONE read-only data bridge, so the
model can:

  * `response_block_schema` — look up the EXACT field names for any block type,
    derived live from the contract, instead of inferring them; and
  * `response_validate` — validate a drafted answer BEFORE emitting it and get
    per-block errors back (wrong field name, invalid value, malformed JSON).

Read-only, low-risk and bounded. A missing bridge or a transport failure returns
an explicit UNAVAILABLE — never a fabricated verdict.
"""

from __future__ import annotations

from typing import Any

from .tools import ToolContext, ToolDefinition, ToolRegistry

_MAX_VALIDATE_CHARS = 200_000


def _field_label(field: dict[str, Any]) -> str:
    name = str(field.get("name"))
    return name if field.get("required") else f"{name}?"


def _field_kind(field: dict[str, Any]) -> str:
    kind = str(field.get("kind") or "value")
    items = field.get("itemFields")
    return f"{kind}{{{','.join(str(i) for i in items)}}}" if items else kind


def _nested_field_lines(detail: list[dict[str, Any]], prefix: str) -> list[str]:
    """Describe an array element's own fields, one level deeper.

    The chart SCENE lives here: `panels` → `marks` → a mark's primitive enum
    and `z`/`matrix` fields. Without these lines the model can see that a scene
    exists but not what a mark may be, so it guesses (`kind` instead of `type`).
    """
    lines: list[str] = []
    for field in detail or []:
        name = str(field.get("name"))
        path = f"{prefix}.{name}"
        lines.append(f"    {path}: {_field_label(field)} ({_field_kind(field)})")
        if field.get("itemDetail"):
            lines.extend(_nested_field_lines(field["itemDetail"], path))
    return lines


def _fmt_schema(payload: dict[str, Any]) -> str:
    blocks = payload.get("blocks") or []
    if not blocks:
        return (
            "No block matched that block_type. Call again WITHOUT `block_type` for "
            "the full list of registered types and their fields."
        )
    lines = [
        "eclipse-response block fields (exact names; `?` marks an optional field; "
        "one-line `{…}` lists an array item's fields; indented lines are that "
        "item's own fields — do not invent names):",
    ]
    for block in blocks:
        parts: list[str] = []
        for field in block.get("fields") or []:
            parts.append(f"{_field_label(field)} ({_field_kind(field)})")
        lines.append(f"- {block.get('type')}: " + ", ".join(parts))
        for field in block.get("fields") or []:
            if field.get("itemDetail"):
                lines.extend(
                    _nested_field_lines(field["itemDetail"], f"{block.get('type')}.{field.get('name')}")
                )
    icon_keys = [str(k) for k in payload.get("iconKeys") or []]
    if icon_keys:
        lines.append(
            "`icon` fields (kind `icon-key`, including inside array items) accept "
            "exactly one of: " + ", ".join(icon_keys) + ". Use one of these exact "
            "keys — never an emoji, component name, import path or made-up name."
        )
    return "\n".join(lines)


def _fmt_schema_prompt(payload: dict[str, Any]) -> str:
    """A compact, prompt-ready digest of the block contract.

    Unlike `_fmt_schema` (a tool reply the model reads on demand), this is
    injected into the system prompt so the model is given the EXACT field names
    and enum values up front and never has to guess. It is generated LIVE from
    the TS contract over the bridge (`op: "schema"`), so it cannot drift from the
    renderer. Field names are canonical; a trailing `?` marks an optional field;
    `enum(a|b|c)` lists the ONLY accepted values.
    """
    blocks = payload.get("blocks") or []
    if not blocks:
        return ""
    lines = [
        "## eclipse-response block schema (authoritative — use these EXACT field "
        "names and enum values; never invent a synonym)",
    ]
    # The block-type menu, GENERATED from the same live contract (not a hand copy),
    # so a producer still sees every registered type even though the static system
    # prompt no longer enumerates them.
    type_names = [str(block.get("type")) for block in blocks if block.get("type")]
    if type_names:
        lines.append("Registered block types: " + ", ".join(type_names) + ".")
    for block in blocks:
        parts: list[str] = []
        for field in block.get("fields") or []:
            parts.append(f"{_field_label(field)}:{_field_kind(field)}")
        lines.append(f"- {block.get('type')}: " + "; ".join(parts))
        for field in block.get("fields") or []:
            if field.get("itemDetail"):
                lines.extend(
                    _nested_field_lines(field["itemDetail"], f"{block.get('type')}.{field.get('name')}")
                )
    icon_keys = [str(k) for k in payload.get("iconKeys") or []]
    if icon_keys:
        lines.append(
            "`icon` (kind `icon-key`, including inside array items) accepts only: "
            + ", ".join(icon_keys) + ". Never an emoji or made-up name."
        )
    return "\n".join(lines)


_SCHEMA_CACHE: dict[str, tuple[float, str]] = {}
_SCHEMA_CACHE_MAX = 32
_SCHEMA_HIT_TTL_S = 300.0
_SCHEMA_MISS_TTL_S = 60.0


def _cache_schema(cache_key: str, value: tuple[float, str]) -> None:
    """Insert with a hard cap; the schema digest is keyed by base URL."""
    if len(_SCHEMA_CACHE) >= _SCHEMA_CACHE_MAX and cache_key not in _SCHEMA_CACHE:
        now = _time.monotonic()
        for key in [k for k, (exp, _) in _SCHEMA_CACHE.items() if exp <= now]:
            _SCHEMA_CACHE.pop(key, None)
        if len(_SCHEMA_CACHE) >= _SCHEMA_CACHE_MAX:
            _SCHEMA_CACHE.pop(next(iter(_SCHEMA_CACHE)), None)
    _SCHEMA_CACHE[cache_key] = value


async def response_schema_prompt_block(data_bridge: Any) -> str:
    """Fetch the live block contract and format it for prompt injection.

    Best-effort and read-only: a missing bridge, a transport failure or an
    unexpected payload returns an empty string (the on-demand
    `response_block_schema` tool remains the fallback) — it never raises into the
    run and never fabricates a schema. Results (and transport misses) are cached
    briefly per bridge URL so repeated turns do not block on unreachable bridges.
    """
    if data_bridge is None:
        return ""
    import time as _time  # noqa: PLC0415

    base_url = getattr(data_bridge, "base_url", None)
    cache_key = str(base_url) if base_url else ""
    now = _time.monotonic()
    cached = _SCHEMA_CACHE.get(cache_key) if cache_key else None
    if cached is not None and cached[0] > now:
        return cached[1]
    try:
        payload = await data_bridge.fetch("response_contract", {"op": "schema"})
    except Exception:  # noqa: BLE001 - a digest must never break the run
        if cache_key:
            _cache_schema(cache_key, (now + _SCHEMA_MISS_TTL_S, ""))
        return ""
    if not isinstance(payload, dict) or payload.get("status") != "OK":
        if cache_key:
            _cache_schema(cache_key, (now + _SCHEMA_MISS_TTL_S, ""))
        return ""
    rendered = _fmt_schema_prompt(payload)
    if cache_key:
        _cache_schema(cache_key, (now + _SCHEMA_HIT_TTL_S, rendered))
    return rendered


def _fmt_warnings(warnings: list[str]) -> list[str]:
    if not warnings:
        return []
    return ["Advisory (does not fail validation, but fix before sending):"] + [
        f"- {warning}" for warning in warnings
    ]


def _fmt_validation(payload: dict[str, Any]) -> str:
    warnings = [str(w) for w in payload.get("warnings") or []]
    if payload.get("error") and not payload.get("blocks"):
        lines = [f"Response check could not run: {payload.get('error')}"]
        if "malformed JSON" in str(payload.get("error")):
            lines.append(
                "That is a SYNTAX error: repair the JSON itself (a missing quote, comma "
                "or closing bracket) — do NOT rename fields or rewrite blocks. A syntax "
                "error costs the WHOLE fence; one invalid block only costs that block."
            )
        lines.extend(_fmt_warnings(warnings))
        return "\n".join(lines)
    blocks = payload.get("blocks") or []
    if payload.get("ok"):
        names = ", ".join(str(b.get("type")) for b in blocks)
        lines = [f"OK — {len(blocks)} block(s) validated and will render: {names}."]
        lines.extend(_fmt_warnings(warnings))
        return "\n".join(lines)
    failed = [b for b in blocks if not b.get("ok")]
    lines = [
        f"NOT OK — {len(failed)} of {len(blocks)} block(s) would fail to render "
        "(everything else is fine):"
    ]
    for block in failed:
        lines.append(
            f"- block #{block.get('index')} `{block.get('type')}`: "
            f"{block.get('error') or 'invalid block'}"
        )
    for diag in payload.get("diagnostics") or []:
        if diag.get("blockIndex") is None:
            lines.append(f"- envelope: {diag.get('code')}: {diag.get('message')}")
    lines.extend(_fmt_warnings(warnings))
    lines.append(
        "Fix ONLY the listed blocks (keep every other block and the JSON valid), "
        "then call response_validate again on the FULL fenced payload before "
        "sending the answer."
    )
    return "\n".join(lines)


async def response_block_schema(args: dict[str, Any], ctx: ToolContext) -> str:
    block_type = str(args.get("block_type") or "").strip()
    if ctx.data_bridge is None:
        return "UNAVAILABLE — the response-format schema is not reachable this run (no data bridge)."
    payload = await ctx.data_bridge.fetch(
        "response_contract", {"op": "schema", "block_type": block_type}
    )
    if payload.get("status") != "OK":
        return f"UNAVAILABLE — schema lookup failed: {payload.get('error', 'unknown error')}"
    if block_type and not payload.get("blocks"):
        # A misspelled/retired type must not read as "the contract is unreachable".
        # Re-read the unfiltered contract so the reply names the registered types.
        everything = await ctx.data_bridge.fetch("response_contract", {"op": "schema"})
        known = ", ".join(
            str(block.get("type")) for block in everything.get("blocks") or []
            if block.get("type")
        )
        return (
            f"Unknown block type {block_type!r} — it is not registered in the renderer. "
            f"Registered types: {known}. Retry with one of these exact names."
        )
    return _fmt_schema(payload)


async def response_style_guide(args: dict[str, Any], ctx: ToolContext) -> str:
    """Load one design module: nuance, exact fields and worked examples.

    The guide is useful even without the bridge (guidance + examples are static);
    the exact field lines are simply omitted and the reply names the fallback.
    """
    from .response_style import format_style_guide, get_module, module_names  # noqa: PLC0415

    key = str(args.get("module") or "").strip()
    if not key:
        return "Choose a design module: " + ", ".join(module_names()) + "."
    module = get_module(key)
    if module is None:
        return (
            f"Unknown design module {key!r}. Choose one of: "
            + ", ".join(module_names())
            + ". Field names still come from `response_block_schema`."
        )
    payload: dict[str, Any] = {}
    if ctx.data_bridge is not None:
        try:
            fetched = await ctx.data_bridge.fetch("response_contract", {"op": "schema"})
            if isinstance(fetched, dict) and fetched.get("status") == "OK":
                payload = fetched
        except Exception:  # noqa: BLE001 - examples must still load without the bridge
            payload = {}
    return format_style_guide(module, payload)


async def response_validate(args: dict[str, Any], ctx: ToolContext) -> str:
    markdown = str(args.get("markdown") or "")
    if not markdown.strip():
        return "Nothing to validate — pass the draft text that contains your ```eclipse-response fence (or the bare JSON payload)."
    if len(markdown) > _MAX_VALIDATE_CHARS:
        return "NOT CHECKED — payload is too large to validate; trim it and re-send."
    if ctx.data_bridge is None:
        return "UNAVAILABLE — the response-format check is not reachable this run (no data bridge)."
    payload = await ctx.data_bridge.fetch(
        "response_contract", {"op": "validate", "markdown": markdown}
    )
    if payload.get("status") != "OK":
        return f"UNAVAILABLE — validation failed: {payload.get('error', 'unknown error')}"
    return _fmt_validation(payload)


def register_response_contract_tools(registry: ToolRegistry) -> None:
    """Register the response-contract read-back tools on the ONE registry."""
    registry.register(
        ToolDefinition(
            name="response_block_schema",
            description=(
                "Look up the EXACT field names the eclipse-response renderer accepts, "
                "before emitting structured/visual blocks — never guess a field name. "
                "Also returns the live `icon` key vocabulary: an `icon` field (including "
                "inside array items) must use one of those semantic keys. "
                "Pass `block_type` for one type, or omit it for every registered type."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "block_type": {
                        "type": "string",
                        "description": "Block type, e.g. data_table, key_value, mermaid, gauge.",
                    },
                },
            },
            handler=response_block_schema,
            permission="read",
            risk="low",
            timeout_ms=10_000,
            parallel_safe=True,
        )
    )
    registry.register(
        ToolDefinition(
            name="response_style_guide",
            description=(
                "Load a just-in-time design guide for ONE family of eclipse-response "
                "blocks BEFORE authoring it: when to use which block, the exact fields "
                "(live contract) and 1-2 worked examples. Call it once per family you "
                "are about to use; do not load every module. Modules: "
                "data, chart, diagram, workflow, interactive, explanation, mechanical."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "module": {
                        "type": "string",
                        "description": "One module key, e.g. chart, data, mechanical.",
                    },
                },
                "required": ["module"],
            },
            handler=response_style_guide,
            permission="read",
            risk="low",
            timeout_ms=10_000,
            parallel_safe=True,
        )
    )
    registry.register(
        ToolDefinition(
            name="response_validate",
            description=(
                "Validate a drafted eclipse-response payload BEFORE sending it: pass the "
                "FULL text containing your ```eclipse-response fence (or the bare JSON), "
                "not one block. Returns per-block errors (wrong field names, invalid "
                "values, malformed JSON) plus compaction warnings, so a drifted block is "
                "fixed in-turn instead of silently failing to render. A malformed-JSON "
                "result means repair the JSON syntax, not the field names. Runs the "
                "renderer's own parser."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "markdown": {
                        "type": "string",
                        "description": "The drafted answer text (with the fence) or the bare JSON payload.",
                    },
                },
                "required": ["markdown"],
            },
            handler=response_validate,
            permission="read",
            risk="low",
            parallel_safe=True,
            timeout_ms=15_000,
        )
    )


async def emit_response_telemetry(data_bridge: Any, markdown: str) -> None:
    """Best-effort: measure the FINAL structured answer through the SAME render
    chokepoint the client uses and record the outcome as an observability hook.

    Calls the bridge `op: "finalize"` (which runs `finalizeFenceSource` — the
    exact client path) and emits `onResponseBlocks` with counts + the block types
    that were repaired/degraded. This is the closed-loop signal: a recurring
    offender (a block type drifting in the same way) is visible and can be turned
    into a repair/normalization rule. A bridge miss, a non-structured answer, or
    any error is a silent no-op — telemetry never breaks a run, never fabricates.
    """
    if data_bridge is None or not markdown or "eclipse-response" not in markdown:
        return
    try:
        payload = await data_bridge.fetch("response_contract", {"op": "finalize", "markdown": markdown})
    except Exception:  # noqa: BLE001 - a telemetry read must never break the run
        return
    if not isinstance(payload, dict) or payload.get("status") != "OK":
        return
    blocks = int(payload.get("blocks") or 0)
    if blocks == 0:
        return
    repaired = sorted(str(t) for t in (payload.get("repairedTypes") or []))
    degraded = sorted(str(t) for t in (payload.get("degradedTypes") or []))
    try:
        from .observability import get_hub  # noqa: PLC0415

        block_types = payload.get("blockTypes")
        attributes: dict[str, Any] = {
            "blocks": blocks,
            "repaired": repaired,
            "degraded": degraded,
            # Phase 6: a block-type histogram + figure-binding counts, so the
            # rendered answer is measurable (which blocks ship, how many figures
            # come from a source vs. computed locally).
            "blockTypes": dict(block_types) if isinstance(block_types, dict) else {},
            "refs": int(payload.get("refs") or 0),
            "computedRefs": int(payload.get("computedRefs") or 0),
            "stateVars": int(payload.get("stateVars") or 0),
            "computedVars": int(payload.get("computedVars") or 0),
        }
        get_hub().emit("onResponseBlocks", attributes=attributes)
    except Exception:  # noqa: BLE001 - telemetry must never break the run
        pass


__all__ = [
    "register_response_contract_tools",
    "response_schema_prompt_block",
    "emit_response_telemetry",
]
