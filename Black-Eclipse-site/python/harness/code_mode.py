"""Code Mode: confined code over the READ-ONLY tool catalog (Round 5 / C3).

The model writes a short Python program; a process-isolated child runs it and
calls tools through a JSON-lines bridge. The parent executes each call with the
run's own registry/context, so validation and permission still apply.

Failure of the security gates is always a refusal, never a fallback:

  * enabled by default for the research agent (`eclipse-agent`), off for every
    other agent; `HARNESS_CODE_MODE=0|off` force-disables it and `=1|on` forces
    it on.
  * the child runs through `code/sandbox.py` (process-tree kill, scrubbed env,
    no network, CPU/memory caps); if no isolation primitive exists, it refuses.
  * a READ-ONLY tool crosses the bridge freely; an EFFECTFUL one crosses only
    when the run has an effect authorizer, and `registry.execute` then applies
    that same approval chain, the run's surface, the effect token and the
    widening cap. A run without an authorizer refuses, and `tool_code` cannot
    recurse.
  * `data.fetch(kind, **params)` is a fixed alias over the read-only retrieval
    tools (quote/ohlcv/profile/fundamentals/macro/news/search). It takes no URL
    and no provider credential from the child; the parent resolves the
    request through the run's data bridge and records a `code.data_fetch` event
    with redacted arguments and the result size.
  * the child starts in a fresh temp directory, so a relative `.env` read finds
    nothing.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import tempfile
import textwrap
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .code import sandbox

MAX_CODE_CHARS = 50_000
MAX_RESULT_CHARS = 20_000
#: Data crossing INTO the child is not model context; bulk rows must survive so
#: the program can aggregate them. Bounded by the sandbox memory, not by the
#: answer budget. The result coming back is still MAX_RESULT_CHARS.
MAX_BRIDGE_DATA_CHARS = 8_000_000
MAX_TOOL_CALLS = 200
# Bounded default (90 s) prevents runaway scripts (e.g. recursive filesystem
# walks or unthrottled loops) from stalling a turn for 5 minutes. Callers can
# still pass an explicit `timeout_s` up to `MAX_TIMEOUT_S` for heavy backtests.
DEFAULT_TIMEOUT_S = int((os.environ.get("HARNESS_CODE_MODE_TIMEOUT_S") or "90").strip() or 90)
MAX_TIMEOUT_S = 600
DEFAULT_MEMORY_MB = int((os.environ.get("HARNESS_CODE_MODE_MEMORY_MB") or "4096").strip() or 4096)
#: Per-bridged-call bounds inside a Code Mode program. Without these a single
#: slow data.fetch (e.g. a 12-year OHLCV pull through the TS bridge) ran for
#: 270 s and consumed the whole QA turn. Env-tunable; never above the program
#: budget (the caller still clamps to its remaining time).
DEFAULT_DATA_FETCH_TIMEOUT_S = 20.0
DEFAULT_BRIDGE_TOOL_TIMEOUT_S = 30.0
MAX_BRIDGE_TIMEOUT_S = 120.0


def bridge_timeout_s(kind: str = "tool") -> float:
    """Seconds one bridged tool call may run (data.fetch gets a tighter cap)."""
    env_name = (
        "HARNESS_CODE_DATA_FETCH_TIMEOUT_S"
        if kind == "data_fetch"
        else "HARNESS_CODE_BRIDGE_TOOL_TIMEOUT_S"
    )
    default = DEFAULT_DATA_FETCH_TIMEOUT_S if kind == "data_fetch" else DEFAULT_BRIDGE_TOOL_TIMEOUT_S
    try:
        value = float((os.environ.get(env_name) or "").strip() or default)
    except (TypeError, ValueError):
        value = default
    return max(1.0, min(value, MAX_BRIDGE_TIMEOUT_S))

#: Agents that get read-only Code Mode without an operator flag. A finance
#: research run is the case the feature exists for; code and desktop agents are
#: deliberately excluded (they already have their own confined surfaces).
DEFAULT_ENABLED_AGENTS = frozenset({"eclipse-agent"})

#: The fixed `data.fetch` surface. Each kind maps to one existing read-only
#: retrieval tool; the child cannot name a tool, a provider or a URL outside it.
DATA_FETCH_KINDS: dict[str, dict[str, Any]] = {
    "quote": {
        "tool": "market_get_quote",
        "required": ("symbol",),
        "allowed": ("symbol", "market", "objective", "allow_web"),
    },
    "ohlcv": {
        "tool": "market_get_ohlcv",
        "required": ("symbol",),
        "allowed": ("symbol", "market", "period", "start", "end", "allow_web_fallback", "objective"),
    },
    "profile": {
        "tool": "fundamentals_get_company_profile",
        "required": ("symbol",),
        "allowed": ("symbol", "market", "allow_web", "objective"),
    },
    "fundamentals": {
        "tool": "fundamentals_get_financials",
        "required": ("symbol",),
        "allowed": ("symbol", "market", "allow_web", "objective"),
    },
    "macro": {
        "tool": "macro_get_series",
        "required": ("series",),
        "allowed": ("series", "geography", "source", "allow_web_fallback", "objective"),
    },
    "news": {
        "tool": "research_search_news",
        "required": ("query",),
        "allowed": ("query", "symbol", "objective"),
    },
    "search": {
        "tool": "research_search",
        "required": ("query",),
        "allowed": ("query", "symbol", "objective"),
    },
}

_RUNNER = textwrap.dedent(
    r"""
    import contextlib, io, json, sys, traceback

    PROTO_OUT = sys.stdout
    PROTO_IN = sys.stdin

    def send(obj):
        PROTO_OUT.write(json.dumps(obj, default=str) + "\n")
        PROTO_OUT.flush()

    class Tools:
        def __init__(self):
            self.calls = 0
        # `name` is POSITIONAL-ONLY on purpose. A tool argument may itself be
        # called `name` (ml_build_dataset's dataset name), and a normal
        # parameter would collide with it: "Tools.call() got multiple values
        # for argument 'name'". The `/` keeps both working.
        def _args(self, args, kwargs):
            # Models often write the JS-style `tools.call("tool", {"a": 1})`.
            # Accept one optional positional arguments mapping as well as kwargs.
            if len(args) > 1:
                raise TypeError("tools.call(name, args): pass at most one arguments mapping")
            if args:
                extra = args[0]
                if not isinstance(extra, dict):
                    raise TypeError("tools.call(name, args): args must be a mapping")
                merged = dict(extra)
                merged.update(kwargs)
                return merged
            return kwargs
        def call(self, name, /, *args, **kwargs):
            self.calls += 1
            send({"type": "tool_call", "id": self.calls, "name": str(name), "args": self._args(args, kwargs)})
            line = PROTO_IN.readline()
            if not line:
                raise RuntimeError("the harness closed the tool bridge")
            msg = json.loads(line)
            if not msg.get("ok"):
                raise RuntimeError(str(msg.get("error") or "tool failed"))
            return msg.get("data") if msg.get("data") is not None else msg.get("text", "")
        def text(self, name, /, *args, **kwargs):
            value = self.call(name, *args, **kwargs)
            return value if isinstance(value, str) else json.dumps(value, default=str)

    class Data:
        def __init__(self, tools):
            self.tools = tools
        def fetch(self, kind, /, **params):
            return self.tools.call("__data_fetch__", kind=str(kind), params=params)

    request = json.loads(PROTO_IN.readline() or "{}")
    code = request.get("code") or ""
    tools = Tools()
    namespace = {
        "__name__": "code_mode", "tools": tools, "data": Data(tools), "json": json,
        "attachments": request.get("attachments") or {},
    }
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            exec(compile(code, "<code_mode>", "exec"), namespace)
        send({"type": "result", "ok": True, "stdout": out.getvalue(),
              "result": namespace.get("result")})
    except Exception:
        send({"type": "result", "ok": False, "stdout": out.getvalue(),
              "error": traceback.format_exc(limit=4)})
    """
)


@dataclass
class CodeModeResult:
    ok: bool
    output: str = ""
    error: str = ""
    tool_calls: int = 0
    duration_ms: int = 0
    exhausted: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "output": self.output,
            "error": self.error,
            "toolCalls": self.tool_calls,
            "durationMs": self.duration_ms,
            "exhausted": self.exhausted,
        }


_TRUTHY = ("1", "true", "yes", "on")
_FALSY = ("0", "false", "no", "off")

#: Tools a code-first run keeps in the bound surface even though they are
#: read-only. `tool_code` is the program entry point; the discovery tools let the
#: model find a tool the compact catalog only names. Effectful tools are always
#: kept by the caller and never hidden.
CODE_FIRST_KEEP = frozenset({
    "tool_code",
    "harness_inspect",
    "tool_search",
    "load_tool_schema",
    "tool_invoke",
    "read_tool_output",
})

#: Read-only tools that stay DIRECTLY visible even in a collapsed menu. The
#: strategy chain is the one place where hiding the schema behind a program
#: defeats the request: "find/create a strategy" needs the model to see
#: `create_strategy`/`list_strategies`/`run_backtest` and call them as native
#: tools. A strategy is a data artifact, not a file build, and none of these
#: needs `code.write`.
CODE_FIRST_KEEP_READS = frozenset({
    # Core market, fundamentals, web & compute reads so code_mode never hides
    # everyday research tools while keeping write/effect tools bound.
    "get_quote", "market_get_quote", "get_ohlcv", "get_historical_prices",
    "market_get_ohlcv", "get_market_snapshot", "get_market_data",
    "get_fundamentals", "fundamentals_get_company_profile",
    "fundamentals_get_financials", "get_financial_statements", "get_news",
    "web_search", "web_extract", "finance_calc", "finance_metrics",
    "analysis_run", "portfolio_get",
    # Strategy research & validation reads
    "list_strategies", "load_strategy", "create_strategy", "validate_strategy",
    "update_strategy", "clone_strategy", "version_strategy", "archive_strategy",
    "save_python_strategy", "diagnose_experiment", "grade_strategy_edge",
    "render_quant_figures", "scan_market_structure",
    "register_local_dataset", "list_local_datasets",
    "research_search_papers", "research_extract_method",
    "list_strategy_nodes", "compile_strategy_graph", "validate_strategy_graph",
    "run_backtest", "run_python_strategy", "run_walk_forward",
    "run_robustness_analysis", "list_method_families", "recommend_methods",
    "get_method_card", "synthesize_method_strategy", "combine_methods",
    "mine_methods", "quant_list_methods", "model_catalog",
})

#: The kept tools that can actually REACH a hidden read-only tool: a program
#: bridge (`tool_code`) or the discovery pair (`tool_search` -> `tool_invoke`).
#: `harness_inspect`, `load_tool_schema` and `read_tool_output` only describe or
#: display; they cannot call the hidden tool themselves. If a surface keeps none
#: of these, collapsing it would make every read-only tool unreachable, so
#: `bound_surface` leaves the surface intact instead.
CODE_FIRST_REACHABILITY = frozenset({"tool_code", "tool_search", "tool_invoke"})


def capability_enabled(agent_id: str) -> bool:
    """Whether the Code Mode capability is on for this agent id.

    Separate from `enabled(ctx)` so binding decisions (which happen before a
    ToolContext exists) can ask the same question. Explicit env still wins.
    """
    value = (os.environ.get("HARNESS_CODE_MODE") or "").strip().lower()
    if value in _TRUTHY:
        return True
    if value in _FALSY:
        return False
    return str(agent_id or "").strip() in DEFAULT_ENABLED_AGENTS


def execution_profile(agent: Any) -> str:
    """The agent's execution shape, with an explicit operator override."""
    forced = (os.environ.get("HARNESS_EXECUTION_PROFILE") or "").strip().lower()
    if forced in ("tools", "code_first"):
        return forced
    return str(getattr(agent, "executionProfile", "tools") or "tools").strip().lower()


def collapsed_tool_menu_enabled() -> bool:
    """`HARNESS_CODE_MODE_TOOLS=full` restores the one-schema-per-tool menu."""
    return (os.environ.get("HARNESS_CODE_MODE_TOOLS") or "collapsed").strip().lower() != "full"


def bound_surface(agent: Any, allowed: list[str], registry: Any) -> list[str]:
    """The tool names the MODEL sees for this run.

    A code-first run hides the read-only schemas (the program calls them through
    the bridge) but keeps `CODE_FIRST_KEEP` and every effectful tool, so an
    approval still happens in the normal tool turn. Dispatch keeps the full
    allowlist; this only narrows what is advertised.

    If the surface keeps no REACHABILITY bridge (`tool_code`, `tool_search`,
    `tool_invoke`), nothing could call a hidden tool: the surface is returned
    intact. This is what keeps an intent-narrowed trade turn (effect tools +
    broker reads, no discovery pair) fully visible.
    """
    names = list(allowed or [])
    if execution_profile(agent) != "code_first":
        return names
    if not capability_enabled(str(getattr(agent, "id", "") or "")):
        return names
    if not collapsed_tool_menu_enabled():
        return names
    # Collapsing is only reversible when the run can still REACH what it hides.
    # An intent-narrowed surface (the trade surface is the live example) may
    # contain effectful tools and read-only tools but none of the bridges, so
    # hiding the reads would leave e.g. `broker_quote`/`order_preview` with no
    # schema and no way to invoke one. Advertise that surface in full instead.
    if not (CODE_FIRST_REACHABILITY & set(names)):
        return names
    readonly = registry.readonly_names(set(names))
    return [
        name for name in names
        if name not in readonly or name in CODE_FIRST_KEEP or name in CODE_FIRST_KEEP_READS
    ]


def should_nudge(messages: list[Any], *, nudged: bool, tool_calls: int) -> bool:
    """Whether to remind a code-first run that a program may be cheaper.

    Fires once, only after repeated tool calls, and never after the turn already
    used `tool_code`. The reminder is advisory: the model can ignore it.
    """
    if nudged or tool_calls < 3:
        return False
    for message in messages:
        if getattr(message, "name", None) == "tool_code":
            return False
        if getattr(message, "type", "") == "tool":
            for call in getattr(message, "tool_calls", None) or []:
                if getattr(call, "name", None) == "tool_code":
                    return False
    return True


def enabled(ctx: Any = None) -> bool:
    """Whether Code Mode runs for this context.

    Explicit environment wins in both directions. With no setting, the research
    agent is on and every other agent is off, so enabling the feature does not
    quietly widen a code, desktop or bookkeeping run.
    """
    agent = getattr(ctx, "agent", None) if ctx is not None else None
    return capability_enabled(str(getattr(agent, "id", "") or ""))


def _bounded_json(value: Any, limit: int = MAX_RESULT_CHARS) -> Any:
    try:
        text = json.dumps(value, default=str, ensure_ascii=False)
    except Exception:  # noqa: BLE001 - a foreign object is stringified
        text = str(value)
    if len(text) <= limit:
        return value
    return {"truncated": True, "chars": len(text), "preview": text[:limit]}


def _drive(
    code: str,
    *,
    ctx: Any,
    loop: asyncio.AbstractEventLoop,
    timeout_s: float,
    holder: dict[str, Any],
) -> CodeModeResult:
    """Run the child and answer its tool calls. Executed in a worker thread."""
    started = time.monotonic()
    workdir = tempfile.mkdtemp(prefix="be-code-mode-")
    spec = sandbox.RunSpec(
        argv=[os.sys.executable, "-I", "-c", _RUNNER],
        cwd=workdir,
        env=sandbox.build_env(),
        timeout_s=max(1, int(timeout_s + 0.999)),
        output_cap_bytes=400_000,
        network=False,
        # CPU budget follows the wall-clock budget (up to MAX_TIMEOUT_S=600s),
        # instead of the old hard 60s cap that killed long backtests.
        cpu_seconds=max(1, int(timeout_s)),
        memory_mb=DEFAULT_MEMORY_MB,
        process_limit=16,
    )
    proc = None
    calls = 0
    try:
        proc = sandbox.spawn(spec)
        holder["proc"] = proc
        # Conversation attachments are exposed read-only as name -> absolute
        # path, so a Code Mode program can read the FULL file (e.g. pandas over
        # a large attached CSV) instead of failing on a missing name or being
        # limited to the prompt preview.
        from .attached_files import list_context_files  # noqa: PLC0415

        attachments_map = {
            item["name"]: item["path"]
            for item in list_context_files(getattr(ctx, "session_id", None))
        }
        proc.write_line(json.dumps({"code": code, "attachments": attachments_map}))
        deadline = started + timeout_s
        while True:
            remaining = max(0.1, deadline - time.monotonic())
            try:
                line = proc.read_line(min(remaining, 10.0))
            except TimeoutError:
                if time.monotonic() >= deadline:
                    return CodeModeResult(
                        ok=False, error="code mode timed out", tool_calls=calls,
                        duration_ms=int((time.monotonic() - started) * 1000),
                        exhausted=True,
                    )
                continue
            try:
                message = json.loads(line)
            except ValueError:
                return CodeModeResult(
                    ok=False, error="the child broke the protocol",
                    tool_calls=calls,
                    duration_ms=int((time.monotonic() - started) * 1000),
                )
            kind = str(message.get("type") or "")
            if kind == "result":
                output = str(message.get("stdout") or "")
                result = message.get("result")
                if result is not None:
                    output = (
                        f"{output}\nresult: "
                        f"{json.dumps(result, default=str, ensure_ascii=False)}"
                    )
                return CodeModeResult(
                    ok=bool(message.get("ok")),
                    output=output[:MAX_RESULT_CHARS],
                    error=str(message.get("error") or "")[:4_000],
                    tool_calls=calls,
                    duration_ms=int((time.monotonic() - started) * 1000),
                )
            if kind != "tool_call":
                continue
            calls += 1
            name = str(message.get("name") or "")
            args = message.get("args") if isinstance(message.get("args"), dict) else {}
            reply = _answer_tool_call(ctx, loop, name, args, remaining, calls)
            proc.write_line(json.dumps(reply, default=str))
    except sandbox.SandboxUnavailable as exc:
        return CodeModeResult(
            ok=False, error=f"SANDBOX_UNAVAILABLE: {exc}", tool_calls=calls,
            duration_ms=int((time.monotonic() - started) * 1000),
        )
    except (EOFError, sandbox.SandboxStreamError) as exc:
        return CodeModeResult(
            ok=False, error=f"the child exited: {exc}", tool_calls=calls,
            duration_ms=int((time.monotonic() - started) * 1000),
        )
    finally:
        if proc is not None:
            try:
                proc.close()
            except Exception:  # noqa: BLE001 - cleanup is best-effort
                pass
        shutil.rmtree(workdir, ignore_errors=True)


def _row_count(data: Any) -> Optional[int]:
    if isinstance(data, list):
        return len(data)
    if isinstance(data, dict):
        for key in ("rows", "data", "series", "items", "records", "results"):
            value = data.get(key)
            if isinstance(value, list):
                return len(value)
    return None


def _record_data_fetch(
    ctx: Any,
    loop: asyncio.AbstractEventLoop,
    kind: str,
    params: dict[str, Any],
    reply: dict[str, Any],
) -> None:
    """Record one `data.fetch` on the run trace. Best-effort, never breaks code."""
    emitter = getattr(ctx, "emitter", None)
    if emitter is None or not hasattr(emitter, "emit"):
        return
    spec = DATA_FETCH_KINDS.get(kind) or {}
    redacted = {
        key: (str(value)[:200] if not isinstance(value, (int, float, bool)) else value)
        for key, value in params.items()
    }
    payload = {
        "kind": kind,
        "tool": spec.get("tool"),
        "params": redacted,
        "ok": bool(reply.get("ok")),
        "textChars": len(str(reply.get("text") or "")),
        "rows": _row_count(reply.get("data")),
    }
    try:
        # The bridge runs in a worker thread; the emitter's sequence/store are
        # owned by the run loop. Schedule the event on that loop instead of
        # calling emit_sync here.
        future = asyncio.run_coroutine_threadsafe(
            emitter.emit("code.data_fetch", payload), loop,
        )
        future.result(timeout=1.0)
    except Exception:  # noqa: BLE001 - provenance is additive
        return


def _fetch_data(
    ctx: Any,
    loop: asyncio.AbstractEventLoop,
    args: dict[str, Any],
    remaining: float,
    call_number: int,
) -> dict[str, Any]:
    kind = str(args.get("kind") or "").strip().lower()
    spec = DATA_FETCH_KINDS.get(kind)
    if spec is None:
        allowed = ", ".join(sorted(DATA_FETCH_KINDS))
        return {"ok": False, "error": f"unknown data.fetch kind {kind!r}; use one of: {allowed}"}
    params = args.get("params") if isinstance(args.get("params"), dict) else {}
    missing = [key for key in spec["required"] if not params.get(key)]
    if missing:
        return {"ok": False, "error": f"data.fetch {kind!r} requires: {', '.join(missing)}"}
    call_args = {
        key: params[key]
        for key in spec["allowed"]
        if key in params and params[key] is not None
    }
    reply = _answer_tool_call(
        ctx, loop, str(spec["tool"]), call_args, remaining, call_number,
        max_timeout_s=bridge_timeout_s("data_fetch"),
    )
    _record_data_fetch(ctx, loop, kind, call_args, reply)
    return reply


def _answer_tool_call(
    ctx: Any,
    loop: asyncio.AbstractEventLoop,
    name: str,
    args: dict[str, Any],
    remaining: float,
    call_number: int,
    *,
    max_timeout_s: Optional[float] = None,
) -> dict[str, Any]:
    if name == "__data_fetch__":
        return _fetch_data(ctx, loop, args, remaining, call_number)
    registry = getattr(ctx, "tool_registry", None)
    if registry is None:
        return {"ok": False, "error": "no tool registry is bound"}
    if call_number > MAX_TOOL_CALLS:
        return {"ok": False, "error": f"the {MAX_TOOL_CALLS}-call budget is spent"}
    tool = registry.get(name) if hasattr(registry, "get") else None
    if tool is None:
        return {"ok": False, "error": f"unknown tool {name!r}"}
    if name in ("tool_code",):
        return {"ok": False, "error": "tool_code cannot call itself"}
    if bool(getattr(tool, "long_running", False)):
        hint = (
            " call it directly with background=true and report the job id; do not poll"
            if name.startswith("ml_")
            else " call it directly outside tool_code"
        )
        return {
            "ok": False,
            "error": (
                f"{name!r} is a long-running tool and cannot run inside tool_code;"
                f"{hint}."
            ),
        }
    surface = getattr(ctx, "allowed", None)
    if surface is not None and name not in surface:
        return {"ok": False, "error": f"{name!r} is outside this run's surface"}
    effectful = getattr(tool, "permission", "read") != "read"
    if effectful and getattr(ctx, "authorize_effect", None) is None:
        return {
            "ok": False,
            "error": (
                f"{name!r} is effectful and this run has no approval chain; call it "
                "directly so the graph's authorizer applies"
            ),
        }
    try:
        future = asyncio.run_coroutine_threadsafe(
            registry.execute(
                name, f"cm_{call_number}", args, ctx, allowed=surface,
            ),
            loop,
        )
        call_timeout = bridge_timeout_s("tool")
        if max_timeout_s is not None:
            call_timeout = min(call_timeout, max(1.0, float(max_timeout_s)))
        limit = max(1.0, min(float(remaining), call_timeout))
        try:
            result = future.result(timeout=limit)
        except TimeoutError:
            future.cancel()
            return {
                "ok": False,
                "error": f"tool {name!r} timed out after {limit:g}s in code mode",
            }
    except Exception as exc:  # noqa: BLE001 - a tool failure is data
        return {"ok": False, "error": str(exc)[:2_000]}
    return {
        "ok": bool(getattr(result, "ok", False)),
        "error": getattr(getattr(result, "error", None), "message", "") or "",
        "text": str(getattr(result, "text", ""))[:MAX_RESULT_CHARS],
        "data": _bounded_json(getattr(result, "data", None), limit=MAX_BRIDGE_DATA_CHARS),
    }


async def run_code_mode(
    code: str, *, ctx: Any, timeout_s: float = DEFAULT_TIMEOUT_S,
) -> CodeModeResult:
    """Execute `code` in the sandbox; returns the bounded result."""
    if not enabled(ctx):
        return CodeModeResult(
            ok=False,
            error=(
                "Code Mode is disabled for this agent. Set HARNESS_CODE_MODE=1 "
                "to enable it, or use the eclipse-agent research surface."
            ),
        )
    if not code.strip():
        return CodeModeResult(ok=False, error="empty code")
    if len(code) > MAX_CODE_CHARS:
        return CodeModeResult(ok=False, error=f"code exceeds {MAX_CODE_CHARS} chars")
    if not sandbox.isolation_satisfied():
        return CodeModeResult(
            ok=False,
            error="SANDBOX_UNAVAILABLE: no process-isolation primitive is available",
        )
    loop = asyncio.get_running_loop()
    holder: dict[str, Any] = {}
    budget = max(0.5, min(float(timeout_s), MAX_TIMEOUT_S))
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_drive, code, ctx=ctx, loop=loop, timeout_s=budget, holder=holder),
            timeout=budget + 1.0,
        )
    except asyncio.TimeoutError:
        proc = holder.get("proc")
        if proc is not None:
            try:
                proc.close()
            except Exception:  # noqa: BLE001
                pass
        return CodeModeResult(ok=False, error="code mode timed out", exhausted=True)
    except asyncio.CancelledError:
        proc = holder.get("proc")
        if proc is not None:
            try:
                proc.close()
            except Exception:  # noqa: BLE001
                pass
        raise


def register_code_mode_tool(registry: Any) -> None:
    from .tools import ToolDefinition  # noqa: PLC0415 - avoid a module cycle

    async def _handler(args: dict[str, Any], ctx: Any) -> tuple[str, dict[str, Any]]:
        code = str(args.get("code") or "")
        timeout_s = int(args.get("timeout_s") or DEFAULT_TIMEOUT_S)
        deadline = getattr(ctx, "deadline", None)
        if deadline is not None and hasattr(deadline, "work_budget"):
            reserve = float(getattr(ctx, "final_answer_reserve_s", 0.0) or 0.0)
            work = float(deadline.work_budget(reserve))
            if work <= 0.05:
                return (
                    "CODE MODE FAILED (reserve reached): the run's final-answer "
                    "reserve is exhausted; stop calling tools and answer now.",
                    {"ok": False, "error": "deadline_reserve", "codeMode": {
                        "codeCalls": 0, "bridgedToolCalls": 0, "durationMs": 0,
                        "resultChars": 0, "sandboxed": True, "refused": True,
                    }},
                )
            timeout_s = max(1, int(min(float(timeout_s), max(1.0, work))))
        result = await run_code_mode(code, ctx=ctx, timeout_s=timeout_s)
        text = (
            f"CODE MODE {'OK' if result.ok else 'FAILED'} "
            f"(calls={result.tool_calls}, {result.duration_ms}ms)\n"
        )
        if result.output:
            text += result.output
        if result.error:
            text += f"\n{result.error}"
        data = result.to_dict()
        # W24: one explicit telemetry record per program. The run row and the
        # trace can read this instead of inferring it from the transcript.
        data["codeMode"] = {
            "codeCalls": 1,
            "bridgedToolCalls": int(result.tool_calls or 0),
            "durationMs": int(result.duration_ms or 0),
            "resultChars": len(result.output or ""),
            "sandboxed": True,
            "refused": bool(getattr(result, "exhausted", False)),
        }
        return text, data

    registry.register(ToolDefinition(
        name="tool_code",
        description=(
            "Run a short Python program that calls tools through "
            "`tools.call(name, **args)` / `tools.text(name, **args)`, fetches "
            "market/reference data through `data.fetch(kind, **params)` (quote, "
            "ohlcv, profile, fundamentals, macro, news, search), reads attached "
            "conversation files via `attachments[\"<filename>\"]` (a dict mapping "
            "name to an absolute read-only path, e.g. `pd.read_csv(attachments"
            "[\"data.csv\"])`), and sets "
            "`result`. Process-isolated, no network, 200 tool calls / 50k code "
            "chars / 90s default, 600s max / up to 4 GB memory. Long-running "
            "tools are refused here; call them directly. Use it to loop, filter or join work across several "
            "tool results and keep bulk rows out of the answer. Read-only tools run "
            "directly; an EFFECTFUL tool runs only through this run's approval chain "
            "(and is refused without one). `data.fetch` is a fixed alias over the "
            "read-only retrieval tools and records a provenance event; it cannot "
            "open a socket, name a provider or take a credential."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "code": {"type": "string", "description": "Python source to execute."},
                "timeout_s": {"type": "integer", "description": "Seconds (default 90, max 600; CPU budget tracks the timeout and the run's final-answer reserve always wins)."},
            },
            "required": ["code"],
        },
        handler=_handler,
        permission="read",
        risk="low",
        timeout_ms=MAX_TIMEOUT_S * 1000 + 10_000,
        long_running=True,
    ))


__all__ = [
    "CodeModeResult",
    "CODE_FIRST_KEEP",
    "CODE_FIRST_KEEP_READS",
    "CODE_FIRST_REACHABILITY",
    "DATA_FETCH_KINDS",
    "DEFAULT_ENABLED_AGENTS",
    "DEFAULT_MEMORY_MB",
    "DEFAULT_TIMEOUT_S",
    "MAX_CODE_CHARS",
    "MAX_RESULT_CHARS",
    "MAX_TIMEOUT_S",
    "MAX_TOOL_CALLS",
    "enabled",
    "register_code_mode_tool",
    "run_code_mode",
]
