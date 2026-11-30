---
title: Headless host (optional, Windows)
status: Current
last-verified: 2026-11-29
---

# Headless host

**Who this is for:** an operator who wants the SAME Eclipse runtime running on a
small always-on Windows machine (a mini-PC/NAS) without the desktop window.

This is **opt-in** and reuses the existing runtime: FastAPI `harness.main:app`,
the automation scheduler, the artifact/skill layers and the channel gateway. It is
not a second runtime, and the local-first default is unchanged: nothing starts
unless you enable it, and the default bind is loopback.

## Run

```bat
set HARNESS_HEADLESS=1
npm run host:headless
```

or:

```bat
set HARNESS_HEADLESS=1
scripts\vendor\python\python.exe -m harness.host.headless
```

`npm run host:headless -- --print-config` prints the effective plan and exits
without starting anything.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `HARNESS_HEADLESS` | unset | `1`/`on` enables the profile; anything else refuses to start (`HEADLESS_NOT_ENABLED`). |
| `HARNESS_HEADLESS_BIND` | `127.0.0.1` | Bind address. A non-loopback value needs the two settings below. |
| `HARNESS_HEADLESS_PORT` | `8790` | 1?65535. |
| `HARNESS_HEADLESS_ALLOW_REMOTE` | unset | Required explicit opt-in for a non-loopback bind. |
| `HARNESS_AUTH_SECRET` | unset | Required for a remote bind. |
| `HARNESS_AUTH` | auto | `off` is refused for a remote bind (`HEADLESS_AUTH_REQUIRED`). |

Refusals are named and happen before uvicorn starts:
`HEADLESS_NOT_ENABLED`, `HEADLESS_REMOTE_NOT_ALLOWED`, `HEADLESS_AUTH_REQUIRED`,
`HEADLESS_PORT_INVALID`. The runtime's normal deployment guard still runs at boot.
The share-link public routes keep their own C12 gate (allowlisted Host + identity
beyond loopback; see `docs/harness/artifact-center.md`).

## What it does not do

- No cloud host, no silent exposure: remote bind is an explicit two-key opt-in.
- No Linux/macOS packaging (out of scope here).
- No second scheduler/channel stack: the desktop and the headless host share the
  same modules and database paths.

Tests: `python/tests/test_headless_host_w18.py` (opt-in refusal, loopback plan,
remote refusals/acceptance, env parsing, `--print-config`, non-start refusal).


## Always-on service (W27)

The host is a **self-hosted, single-user** profile. It is not a public web app
and the desktop stays the only front door. The host process is the same
`harness.main:app`; only how it starts changes.

Windows (Task Scheduler, starts at boot):

```
npm run host:service -- --print
npm run host:service -- --install
npm run host:service -- --status
npm run host:service -- --uninstall
```

Linux: print a hardened unit instead of installing one (no root assumption):

```
npm run host:service -- --print-systemd > eclipse-host.service
```

The unit sets `NoNewPrivileges`, `ProtectSystem=strict`, `PrivateTmp`,
`Restart=on-failure` and a `StateDirectory`. The plan, the refusal rules and the
unit text live in `python/harness/host/service.py`; the Windows install refuses
on a non-Windows host with `SERVICE_PLATFORM_UNSUPPORTED`.

If the app tree moves, pass `BLACK_ECLIPSE_ROOT` and `BLACK_ECLIPSE_NODE`.

## Backup and restore

Copying a live SQLite file is not a backup. `python/harness/host/backup.py` uses
SQLite's online backup API and writes a SHA-256 manifest:

```
npm run host:backup -- create --out D:\eclipse-backups\2026-11-30
npm run host:backup -- verify --from D:\eclipse-backups\2026-11-30
npm run host:backup -- restore --from ... --to D:\restore-here --force
```

`restore` never writes over a live database in place: it restores into the
directory you name, so a bad archive cannot silently replace the vault. Restore
into a staging directory, verify the row counts, then stop the service, move the
files and start it again.

## Desktop -> remote runtime

The desktop window can use the host instead of a local runtime. Set
`HARNESS_PY_URL` (and `HARNESS_AUTH_SECRET` on the host, with
`HARNESS_HEADLESS_ALLOW_REMOTE=1` only on a private network):

```
HARNESS_PY_URL=http://host.tailnet-name.ts.net:8790
```

Precedence is one-directional: an explicit URL wins, and a configured remote is
**never** replaced by a local fallback. A split brain (a local runtime writing a
different database while the host also runs) is worse than an honest failure.
`src/lib/harness/runtime-target.ts` owns that rule and the "remote runtime
unreachable" wording.

## End-to-end smoke test

`npm run host:smoke` starts the real headless runtime on an isolated temp
database at `127.0.0.1:8791`, proves the operator gate, stops the host and proves
the failure state. It prints one JSON line per step:

```
{"event":"healthy","port":8791,...}
{"event":"operator-gate","withoutToken":403,"wrongToken":403,"hostToken":200,"authFallback":200}
{"event":"stopped","unreachable":true,"message":"the remote runtime did not respond."}
{"event":"passed","port":8791}
```

The gated call uses a non-loopback `Host` header (via `node:http`, because
`fetch` forbids overriding `Host`), which is what forces the token path instead
of the runtime's loopback trust. The script exits non-zero if any status is
wrong or if the host still answers after it is stopped.

## Front-door smoke test

`npm run host:smoke:front-door` proves the path the desktop actually uses:

1. copies `jdds.db` into a scratch data dir (the vault is never written),
2. starts the real headless host on `127.0.0.1:8790`,
3. starts Next on a scratch port (`3055`) with
   `HARNESS_PY_URL=http://127.0.0.1:8790` and the runtime operator token,
4. calls `/api/harness/projects` ? the proxy forwards the operator header and
   must return the host's project list,
5. stops the host and requires the SAME front-door route to return **503**
   (never spawn a local runtime against a different database),
6. stops Next.

Captured run:

```json
{"event":"host-healthy","port":8790}
{"event":"front-door-forwarded","status":200,"projects":0}
{"event":"front-door-after-host-stop","status":503,"expected":503}
{"event":"passed","frontPort":3055,"hostPort":8790}
```

`HOST_SMOKE_AGENT=1` adds one real model turn through the same front door and
host executor a scheduled brief uses (a small answer; it spends a model call):

```json
{"event":"agent-run","httpStatus":200,"status":"completed","runId":"run_...","output":"pong"}
```

The script exits non-zero if the proxy does not forward, if the post-stop
answer is not 503, or if the agent turn does not complete with an answer.

### Scheduled automation leg

`HOST_SMOKE_SCHEDULE=1` adds the wall-clock gate: it creates a one-time
automation through the front door with `runAt = now + 15s`, then polls the
automation status until the HOST's scheduler fires it. Captured run:

```json
{"event":"scheduled-created","status":200,"id":"auto_...","runAt":"...","kind":"notification"}
{"event":"scheduled-fired","state":"active","nextRunAt":null,"lastRunAt":"...","executionState":"completed","runId":"autorun_...","outcomeReason":"notification queued"}
{"event":"host-port-closed","port":8790,"open":false}
{"event":"front-door-after-host-stop","status":503,"expected":503}
{"event":"scheduled-after-host-stop","status":503,"expected":503}
{"event":"passed",...}
```

The default action is `send_notification` so the schedule/execution leg needs no
model credential. `HOST_SMOKE_SCHEDULE_AGENT=1` schedules a real agent brief
instead; the host must then be provisioned with a provider key (for example
`HARNESS_JOB_PROVIDER` / `HARNESS_JOB_MODEL` plus that provider's key in the
service environment). A scheduled agent run that the provider does not answer
fails honestly with `PROVIDER_TIMEOUT` in the execution record, never as a fake
completed brief.

An explicit `HARNESS_PY_URL` is authoritative even on loopback: the front door
does not spawn a second local runtime for it (`shouldSpawnLocalRuntime`), so the
post-stop 503 is real rather than a fallback to a local process.


## Security checklist

- Keep the bind loopback unless you are on Tailscale/WireGuard; prefer a tunnel
  over a raw port. TLS terminates at the tunnel/proxy.
- The operator token is resolved in this order: `HARNESS_RUNTIME_OPERATOR_TOKEN`
  (a real env var, or the encrypted provider-key vault value pasted in Settings
  - `applyStoredKeysToEnv()` copies it at boot/save), then `CRON_SECRET`, then
  `HARNESS_AUTH_SECRET`. The runtime accepts the same three, so one configured
  secret is enough. Rotate the token if a laptop is lost.
- `HARNESS_AUTH_SECRET` is still required for a remote bind; rotate it too.
- Restrict the host's OS account, enable disk encryption, and keep backups off
  the same disk.
- The C12 non-loopback share gate is unchanged: sharing still needs an
  allowlisted host and a signed-in identity.
