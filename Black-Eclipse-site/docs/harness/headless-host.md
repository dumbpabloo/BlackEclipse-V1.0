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
