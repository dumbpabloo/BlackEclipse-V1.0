"""Headless one-shot chat (`eclipse chat -z`) — wiring, not a live model."""

from __future__ import annotations

import json

import pytest


class _Result:
    def model_dump(self) -> dict:
        return {"runId": "r-1", "status": "completed", "output": "Forty-two.", "error": None}


class _Failing:
    def model_dump(self) -> dict:
        return {"runId": "r-2", "status": "failed", "output": "", "error": "provider unreachable"}


class _Service:
    def __init__(self, result) -> None:
        self._result = result
        self.seen: list[dict] = []

    async def run(self, request):
        self.seen.append({"query": request.input.query, "agent": request.agentId})
        return self._result


def _patch(monkeypatch, service):
    monkeypatch.setattr("harness.deps.service", service, raising=False)


def test_run_once_uses_the_shared_runtime(monkeypatch):
    from harness import chat_cli

    service = _Service(_Result())
    _patch(monkeypatch, service)
    result = chat_cli._run_once("what is six times seven?", agent_id="eclipse-agent")
    assert result["success"] is True
    assert result["output"] == "Forty-two."
    assert service.seen == [{"query": "what is six times seven?", "agent": "eclipse-agent"}]


def test_run_cli_z_flag_prints_the_answer(monkeypatch, capsys):
    from harness import chat_cli

    _patch(monkeypatch, _Service(_Result()))
    assert chat_cli.run_cli(["-z", "hi"]) == 0
    assert "Forty-two." in capsys.readouterr().out


def test_run_cli_positional_and_json(monkeypatch, capsys):
    from harness import chat_cli

    _patch(monkeypatch, _Service(_Result()))
    assert chat_cli.run_cli(["hi", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["success"] is True
    assert payload["output"] == "Forty-two."


def test_run_cli_missing_question_and_failed_run(monkeypatch, capsys):
    from harness import chat_cli

    assert chat_cli.run_cli([]) == 2

    _patch(monkeypatch, _Service(_Failing()))
    assert chat_cli.run_cli(["-z", "hi"]) == 1
    assert "provider unreachable" in capsys.readouterr().err


def test_interactive_loop_runs_questions_and_slash_commands(monkeypatch, capsys):
    from harness import chat_cli

    _patch(monkeypatch, _Service(_Result()))
    monkeypatch.delenv("HARNESS_JOB_PROVIDER", raising=False)
    monkeypatch.delenv("HARNESS_JOB_MODEL", raising=False)
    lines = iter([
        "/help",
        "/model openai gpt-test",
        "/status",
        "what is six times seven?",
        "/history",
        "/new",
        "/history",
        "/quit",
    ])
    monkeypatch.setattr("builtins.input", lambda _prompt: next(lines))
    assert chat_cli.run_cli(["-i"]) == 0
    out = capsys.readouterr().out
    assert "Eclipse chat commands" in out
    assert "provider=openai model=gpt-test" in out
    assert "Forty-two." in out
    assert "1. Q: what is six times seven?" in out
    assert "(no questions yet)" in out
    # /model only changes this process's session env, which _model_settings reads.
    assert chat_cli._model_settings().provider == "openai"
    assert chat_cli._model_settings().model == "gpt-test"
    # The REPL mutates os.environ directly; restore it for other tests.
    import os
    os.environ.pop("HARNESS_JOB_PROVIDER", None)
    os.environ.pop("HARNESS_JOB_MODEL", None)


def test_interactive_loop_survives_a_failed_turn_and_eof(monkeypatch, capsys):
    from harness import chat_cli

    _patch(monkeypatch, _Service(_Failing()))
    lines = iter(["hi", "/history"])
    monkeypatch.setattr("builtins.input", lambda _prompt: next(lines))
    with pytest.raises(StopIteration):
        # The loop ends only on /quit or EOF; StopIteration here proves it kept
        # going after the failed turn and processed /history.
        chat_cli.run_cli(["-i"])
    out = capsys.readouterr()
    assert "provider unreachable" in out.err
    assert "1. Q: hi" in out.out and "[failed]" in out.out

def test_chat_subcommands_paper_options_sessions_work_headlessly(
    monkeypatch, capsys, tmp_path,
):
    from harness import chat_cli

    monkeypatch.setenv("PAPER_DB_PATH", str(tmp_path / "paper.db"))
    monkeypatch.setenv("OPTIONS_LAB_DB_PATH", str(tmp_path / "paper.db"))
    monkeypatch.setenv("AGENT_MEMORY_DB_PATH", str(tmp_path / "paper.db"))

    assert chat_cli.run_cli(["paper", "accounts", "--json"]) == 0
    paper_payload = json.loads(capsys.readouterr().out)
    assert paper_payload["success"] is True
    assert paper_payload["simulation"] is True
    assert paper_payload["mode"] == "paper"
    assert paper_payload["accounts"] == []

    assert chat_cli.run_cli(["options", "strategies", "--json"]) == 0
    options_payload = json.loads(capsys.readouterr().out)
    assert options_payload["success"] is True
    assert options_payload["strategies"] == []

    assert chat_cli.run_cli(["sessions", "--json"]) == 0
    sessions_payload = json.loads(capsys.readouterr().out)
    assert sessions_payload["success"] is True
    assert isinstance(sessions_payload["sessions"], list)

    assert chat_cli.run_cli(["paper", "show"]) == 1
    assert "usage: /paper" in capsys.readouterr().err


def test_interactive_paper_and_options_slash_commands(monkeypatch, capsys, tmp_path):
    from harness import chat_cli

    monkeypatch.setenv("PAPER_DB_PATH", str(tmp_path / "paper.db"))
    monkeypatch.setenv("OPTIONS_LAB_DB_PATH", str(tmp_path / "paper.db"))
    monkeypatch.setenv("AGENT_MEMORY_DB_PATH", str(tmp_path / "paper.db"))
    lines = iter(["/paper accounts", "/options strategies", "/sessions", "/quit"])
    monkeypatch.setattr("builtins.input", lambda _prompt: next(lines))
    assert chat_cli.run_cli(["-i"]) == 0
    out = capsys.readouterr().out
    assert "paper account(s) (simulation only)" in out
    assert "saved option strategy(ies)" in out
    assert "chat session(s)" in out
