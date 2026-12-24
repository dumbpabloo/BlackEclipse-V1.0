---
title: CLI - headless agent runs
status: Current
last-verified: 2026-12-23
---

# CLI - headless agent runs

**Who this is for:** anyone running Eclipse from a script, CI job, cron entry
or terminal, and anyone changing `black run`.

`black run` sends one turn through the **same front door the desktop app uses**
(`POST /api/harness/chat/stream`) and prints the answer. It does not resolve
models, tools, permissions or memory itself; the runtime does. A CLI run and a UI
run therefore cannot drift.

Eclipse has two headless paths, and they are deliberately different:

| Path | Needs a server | Model settings | Streaming / exit codes |
|---|---|---|---|
| `black run` (this doc) | Yes, the app's front door | The settings vault (same as the UI) | SSE, JSONL, documented exit codes |
| `eclipse chat -z` (`scripts/eclipse.js chat`) | No; in-process `service.run` | `HARNESS_JOB_*` env (same as a scheduled job) | One final result, exit 0/1 |
| `eclipse chat -i` (interactive) | No; in-process `service.run` | `HARNESS_JOB_*` env; `/model` changes it for the session | Same runtime result per turn |

Use `black run` when you want the app's configured model, streaming and a CI
contract. Use `eclipse chat` when you want a zero-server one-shot with explicit
env settings, or `eclipse chat -i` for a small terminal REPL over the same
one-shot path. With no question on a TTY it opens the REPL automatically.

Interactive commands: `/help`, `/model [provider [model]]`, `/status`,
`/history`, `/new`, `/paper`, `/options`, `/sessions`, `/quit` (`/exit`). Each
question still runs as its own turn through `service.run` — no second agent
loop, session store or tool registry is added; answers keep the same tool
surface, approvals and `UNAVAILABLE` rules.

Headless parity subcommands (no server, read the local ledgers/stores):

```bash
eclipse chat paper accounts --json      # forward paper ledger (simulation only)
eclipse chat paper show <accountId> --json
eclipse chat options strategies --json  # Options Lab saved strategies
eclipse chat sessions --json            # recent chat sessions
```

They exit `0` on success, `1` on a bad query/error, and `--json` always prints
one JSON object with `success`.

---

## Before you run

The app's local server must be running:

```bash
black status          # Stable should say UP on http://127.0.0.1:3100
```

Open the app once, or start the server without a window with
`npm run desktop:server` from `Black-Eclipse-site/` (it needs a completed build;
`npm run desktop:refresh` creates one).

A model provider must be configured in **Settings - AI** (or Ollama). A missing
provider exits `4` and names the setting.

---

## Run a turn

```bash
black run "Value AAPL for Q3 and cite the filings"
```

```bash
# Prompt from stdin
echo "Summarise my portfolio risk" | black run

# Machine-readable: one JSON object per SSE frame, plus cli.result
black run "Screen for 20%+ revenue growth" --json > events.jsonl

# Save the answer and terminal record
black run "Write a morning brief" --out ./brief

# Attach to a different front door / channel
black run "..." --server http://127.0.0.1:3101
```

`--out <dir>` writes:

- `answer.md` - the final answer, when the run produced one
- `run.json` - the terminal record, including the CLI exit code

---

## List and download artifacts

A run writes its deliverables to the Artifact Center. With the app running:

```bash
black artifacts list
black artifacts list --json --limit 50
black artifacts get art_123 --out ./deliverables
black artifacts get memo.pdf --out ./deliverables
```

`get` resolves an id (`art_...`) or an exact filename, refuses an ambiguous
match, verifies the artifact's SHA-256 before writing, and prints the absolute
path. Exit codes: `0` ok, `1` failed (including checksum mismatch), `2`
refused/not found/ambiguous, `3` runtime unavailable.

---

## Options

| Option | Meaning |
|---|---|
| `<prompt>` | Positional prompt. Joined with spaces. |
| `--input <text\|->` | Prompt text, or `-` to read stdin. |
| `--server <url>` | Front door base URL. Default `http://127.0.0.1:3100`; `BE_CLI_SERVER` overrides. |
| `--timeout <seconds>` | Hard timeout. Default 600. |
| `--agent <id>` | Agent id. Default: the runtime's `eclipse-agent`. |
| `--model <id>` | Model override. |
| `--provider <id>` | Provider override. |
| `--chat-id <id>` | Continue an existing chat's context. |
| `--history <file>` | A JSON array of `{role, content}` turns to send as history. |
| `--out <dir>` | Write `answer.md` and `run.json`. |
| `--stream` | Print model deltas as they arrive. |
| `--json` | Emit every SSE frame as one JSON object per line, then `cli.result`. |
| `--quiet` | Print only the final answer (the default for non-stream). |
| `-h`, `--help` | Usage and exit codes. |

---

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Run completed. |
| `1` | Run failed (generic runtime failure). |
| `2` | Refused: invalid input or policy/approval refusal. |
| `3` | Runtime unavailable: server down, starting, or unreachable. |
| `4` | Provider/config: no key, auth failure, rate limit, model error. |
| `124` | CLI timeout. The run may still finish in the runtime; use `--chat-id`. |
| `130` | Run cancelled. |

A failed run never exits `0`. If the server is down, the message names
`black status`; if the provider is missing, it names the Settings path.

---

## JSONL shape

Each line is `{"event": "<sse event>", "data": <payload>}`. The terminal frame
is `client.final` (the runtime's output/status/error); the CLI adds:

```json
{"event":"cli.result","data":{"runId":"run_...","status":"completed","exitCode":0,"error":null}}
```

```bash
black run "..." --json | jq -r 'select(.event=="cli.result") | .data.exitCode'
```

---

## Scripting

PowerShell:

```powershell
$answer = black run "Summarise today's movers" --quiet
if ($LASTEXITCODE -ne 0) { throw "eclipse run failed: $LASTEXITCODE" }
$answer | Out-File -Encoding utf8 movers.md
```

Bash:

```bash
set -o pipefail
black run "Rebalance check" --json | tee run.jsonl
code=$?
[ "$code" -eq 0 ] || echo "failed with $code" >&2
```

---

## Limits and honest behaviour

- **Approval-required runs are not auto-approved.** A run that pauses on a
  broker order or a destructive tool waits for a decision the CLI cannot give.
  Use the app, a configured mandate, or a tool that does not require approval.
- **The CLI attaches; it does not start the server yet.** A future `--ensure`
  can own the lifecycle; today `black status` tells you whether the front door
  is up.
- **No silent fallback.** A stream that ends without `client.final` exits `1`
  with "the stream ended without a final result"; it does not print a partial
  answer as success.
- **No secrets on the command line.** Provider keys stay in the settings vault;
  the CLI never accepts a key flag.

---

## Code map

| Concern | File |
|---|---|
| CLI logic, SSE parser, exit mapping | `scripts/lib/cli-run.js` |
| Artifact list/download | `scripts/lib/cli-artifacts.js` |
| Dispatch and help | `bin/black.js` (`run` / `ask` / `artifacts`) |
| Tests | `src/lib/cli-run.test.ts`, `src/lib/cli-artifacts.test.ts` |
| Front door contract | `src/app/api/harness/chat/stream/route.ts` |
