"""Headless chat: `eclipse chat -z "..."` and interactive `eclipse chat -i`.

The scripting surface the CLI was missing: run ONE question through the ONE
runtime and print the answer. It runs in-process (like `eclipse eval`), so it
needs no front door; model settings come from the `HARNESS_JOB_*` environment —
the SAME source a scheduled job uses — and a real provider/key env wins.

With no question on a TTY (or with `-i`), a small terminal loop issues one-shot
turns through the same path and adds local slash commands (`/model`, `/status`,
`/history`, `/new`, `/help`, `/quit`). It deliberately adds no second agent
loop, session store or tool registry.

No new agent loop, no second registry: `deps.service.run` is the very path the
web chat uses, so a headless answer carries the same honesty rules (UNAVAILABLE
instead of fabricated data, the same tool surface and approvals).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import uuid
from typing import Any


def _model_settings() -> Any:
    from .schemas import ModelSettings  # noqa: PLC0415

    return ModelSettings(
        provider=os.environ.get("HARNESS_JOB_PROVIDER", "ollama"),
        model=os.environ.get("HARNESS_JOB_MODEL", "llama3.1"),
        base_url=os.environ.get("HARNESS_JOB_BASE_URL") or None,
        api_key=os.environ.get("HARNESS_JOB_API_KEY") or None,
    )


def _run_once(question: str, *, agent_id: str) -> dict[str, Any]:
    """Run ONE question through the shared runtime; return a plain result dict."""
    from .deps import service  # noqa: PLC0415 - constructing the ONE runtime is intended
    from .schemas import RunInput, RunRequest  # noqa: PLC0415

    request = RunRequest(
        runId=uuid.uuid4().hex,
        input=RunInput(query=question),
        agentId=agent_id or None,
        modelSettings=_model_settings(),
        callbackBaseUrl=os.environ.get("HARNESS_CALLBACK_URL", "http://127.0.0.1:3000"),
        callbackToken=os.environ.get("CRON_SECRET") or None,
    )
    result = asyncio.run(service.run(request))
    payload = result.model_dump()
    return {
        "success": payload.get("status") == "completed",
        "runId": payload.get("runId"),
        "status": payload.get("status"),
        "output": payload.get("output") or "",
        "error": payload.get("error"),
    }


def _paper_command(tail: str) -> tuple[str, dict[str, Any]]:
    """Read-only forward-paper query over the ONE ledger (simulation only)."""
    from .paper import PaperLedger

    ledger = PaperLedger()
    parts = tail.split()
    action = parts[0].lower() if parts else "accounts"
    if action in ("accounts", "list"):
        rows = ledger.list_accounts()
        return (f"{len(rows)} paper account(s) (simulation only).",
                {"accounts": rows, "mode": "paper", "simulation": True})
    if action == "show" and len(parts) > 1:
        account = ledger.get_account(parts[1])
        return (f"Paper account {account['accountId']}: cash {account['cash']}, "
                f"realized PnL {account['realizedPnl']}.",
                {"account": account, "mode": "paper", "simulation": True})
    if action == "orders" and len(parts) > 1:
        rows = ledger.list_orders(parts[1])
        return (f"{len(rows)} paper order(s).",
                {"orders": rows, "accountId": parts[1], "mode": "paper", "simulation": True})
    raise ValueError("usage: /paper [accounts | show <accountId> | orders <accountId>]")


def _options_command(tail: str) -> tuple[str, dict[str, Any]]:
    """Read-only Options Lab query (saved strategies and capabilities)."""
    from .options_lab import OptionsLabStore

    store = OptionsLabStore()
    parts = tail.split()
    action = parts[0].lower() if parts else "strategies"
    if action == "strategies":
        rows = store.list_strategies()
        return (f"{len(rows)} saved option strategy(ies).",
                {"strategies": rows})
    if action == "show" and len(parts) > 1:
        strategy = store.get_strategy(parts[1])
        return (f"Option strategy {strategy['name']} ({len(strategy['legs'])} legs).",
                {"strategy": strategy})
    raise ValueError("usage: /options [strategies | show <strategyId>]")


def _sessions_command(tail: str = "") -> tuple[str, dict[str, Any]]:
    """List recent chat sessions from the ONE agent-memory store."""
    from .persistence import AgentMemoryStore

    limit = 20
    parts = tail.split()
    if parts:
        try:
            limit = max(1, min(int(parts[0]), 100))
        except ValueError:
            raise ValueError("usage: /sessions [limit]") from None
    rows = AgentMemoryStore().list_chat_sessions(limit=limit)
    return f"{len(rows)} chat session(s).", {"sessions": rows}


def _run_subcommand(group: str, argv: list[str]) -> int:
    """Headless parity subcommands (`chat paper|options|sessions`)."""
    as_json = "--json" in argv
    tail = " ".join(arg for arg in argv if arg != "--json")
    handlers = {
        "paper": _paper_command,
        "options": _options_command,
        "sessions": _sessions_command,
    }
    try:
        text, payload = handlers[group](tail)
    except Exception as exc:  # noqa: BLE001 - clean CLI error, no secrets
        if as_json:
            print(json.dumps({"success": False, "code": "CLI_ERROR",
                              "error": str(exc)[:300]}, default=str))
        else:
            print(f"eclipse chat {group}: {exc}", file=sys.stderr)
        return 1
    payload = {**payload, "success": True, "group": group}
    if as_json:
        print(json.dumps(payload, default=str))
    else:
        print(text)
    return 0


_HELP = """\
Eclipse chat commands:
  /help                      show this help
  /model                     show the current provider/model
  /model <provider> [model]  switch provider/model for this session
  /status                    show provider, model and turns in this session
  /history                   show answers from this session
  /new                       clear this session's history
  /paper [accounts|show <id>|orders <id>]  forward paper ledger (simulation only)
  /options [strategies|show <id>]          saved Options Lab strategies
  /sessions [limit]          recent chat sessions
  /quit  (/exit)             leave interactive mode

Type a question and press Enter. Ctrl+C interrupts the current line;
Ctrl+D (EOF) exits.
"""


def _interactive_loop(*, agent_id: str) -> int:
    """Small terminal REPL over the SAME one-shot runtime (`service.run`).

    No second agent loop or registry: each question calls `_run_once`, which is
    the exact path the Web chat uses. Slash commands only manage local session
    state (provider/model env and printed history); financial answers, tools,
    approvals and honesty rules are unchanged.
    """
    history: list[tuple[str, str, bool]] = []

    def _prompt() -> str:
        return f"eclipse ({os.environ.get('HARNESS_JOB_MODEL', 'llama3.1')})> "

    while True:
        try:
            line = input(_prompt())
        except EOFError:
            print()
            return 0
        except KeyboardInterrupt:
            print()
            continue
        text = (line or "").strip()
        if not text:
            continue
        if text.startswith("/"):
            command, _, rest = text.partition(" ")
            command = command.lower()
            rest = rest.strip()
            if command in ("/quit", "/exit"):
                return 0
            if command == "/help":
                print(_HELP)
                continue
            if command == "/status":
                print(
                    f"provider={os.environ.get('HARNESS_JOB_PROVIDER', 'ollama')} "
                    f"model={os.environ.get('HARNESS_JOB_MODEL', 'llama3.1')} "
                    f"turns={len(history)}"
                )
                continue
            if command == "/new":
                history.clear()
                print("Session history cleared (each question still runs as its own turn).")
                continue
            if command == "/history":
                if not history:
                    print("(no questions yet)")
                for index, (question, answer, ok) in enumerate(history, 1):
                    label = "" if ok else " [failed]"
                    print(f"{index}. Q: {question}\n   A{label}: {answer}")
                continue
            if command in ("/paper", "/options", "/sessions"):
                try:
                    if command == "/paper":
                        text, _ = _paper_command(rest)
                    elif command == "/options":
                        text, _ = _options_command(rest)
                    else:
                        text, _ = _sessions_command(rest)
                    print(text)
                except Exception as exc:  # noqa: BLE001 - keep the REPL alive
                    print(f"{command}: {exc}", file=sys.stderr)
                continue
            if command == "/model":
                if not rest:
                    print(
                        f"provider={os.environ.get('HARNESS_JOB_PROVIDER', 'ollama')} "
                        f"model={os.environ.get('HARNESS_JOB_MODEL', 'llama3.1')}"
                    )
                    continue
                parts = rest.split(None, 1)
                os.environ["HARNESS_JOB_PROVIDER"] = parts[0]
                if len(parts) > 1:
                    os.environ["HARNESS_JOB_MODEL"] = parts[1]
                print(
                    f"model set for this session: provider={parts[0]} "
                    f"model={os.environ.get('HARNESS_JOB_MODEL', 'llama3.1')}"
                )
                continue
            print(f"unknown command {command}; type /help", file=sys.stderr)
            continue

        try:
            result = _run_once(text, agent_id=agent_id)
        except Exception as exc:  # noqa: BLE001 - keep the REPL alive on a bad turn
            print(f"eclipse chat: the run could not start: {exc}", file=sys.stderr)
            history.append((text, str(exc), False))
            continue
        answer = str(result.get("output") or "").strip()
        ok = bool(result.get("success"))
        if answer:
            print(answer)
        if not ok and result.get("error"):
            print(f"eclipse chat: {result['error']}", file=sys.stderr)
        history.append((text, answer or str(result.get("error") or ""), ok))


def run_cli(argv: list[str]) -> int:
    if argv and argv[0] in ("paper", "options", "sessions"):
        return _run_subcommand(argv[0], list(argv[1:]))
    parser = argparse.ArgumentParser(
        prog="eclipse chat",
        description="Ask Eclipse one question and print the answer (headless or interactive).",
    )
    parser.add_argument("question", nargs="?", default=None,
                        help="the question (one-shot; same as -z)")
    parser.add_argument("-z", "--message", dest="question_flag", default=None,
                        help="the question (one-shot; same as the positional)")
    parser.add_argument("-i", "--interactive", action="store_true",
                        help="open the terminal REPL (default when no question on a TTY)")
    parser.add_argument("--agent", default="eclipse-agent", help="agent preset id")
    parser.add_argument("--json", action="store_true", help="print machine-readable JSON")
    args = parser.parse_args(argv)

    question = (args.question_flag or args.question or "").strip()
    agent_id = str(args.agent or "eclipse-agent")
    if not question:
        if args.interactive or (not args.json and sys.stdin.isatty()):
            return _interactive_loop(agent_id=agent_id)
        print("eclipse chat: a question is required (eclipse chat -z \"...\")", file=sys.stderr)
        return 2

    try:
        result = _run_once(question, agent_id=agent_id)
    except Exception as exc:  # noqa: BLE001 - a runtime failure is a clean CLI error
        if args.json:
            print(json.dumps({"success": False, "code": "RUN_FAILED", "error": str(exc)[:500]}))
        else:
            print(f"eclipse chat: the run could not start: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(result, default=str))
    else:
        output = str(result.get("output") or "").strip()
        if output:
            print(output)
        elif result.get("error"):
            print(f"eclipse chat: {result['error']}", file=sys.stderr)
    return 0 if result.get("success") else 1


__all__ = ["run_cli", "_interactive_loop"]


if __name__ == "__main__":  # pragma: no cover
    sys.exit(run_cli(sys.argv[1:]))
