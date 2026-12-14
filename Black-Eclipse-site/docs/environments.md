---
title: Development and production servers
status: Current
last-verified: 2026-12-12
---

# Desktop channels — Stable and Dev

BlackEclipse is a **desktop product**. There is no browser/website runtime in
the daily loop. Two independent desktop channels can run at the same time:

| | **Stable** | **Dev** |
|---|---|---|
| Start | installed `Black Eclipse.exe` (or `npm run desktop:refresh`) | `npm run desktop:dev` |
| Window | `Black Eclipse.exe` | `black-eclipse-desktop.exe` (`target-dev`, own identifier) |
| URL | `http://127.0.0.1:3100` | `http://127.0.0.1:3101` |
| Python harness | `http://127.0.0.1:8767` | `http://127.0.0.1:8768` |
| Build | `.next` → versioned release | `.next-desktop-dev` |
| Served artifact | `releases/stable/<buildId>/.next` (immutable) | `releases/dev/<buildId>/.next` or its pin |
| Data | repository root (checkout) / `%LOCALAPPDATA%\BlackEclipse\data` (install) | `.black-eclipse/desktop-dev/` (isolated) |
| Changes | only via `npm run desktop:refresh` / `promote` (or live mode) | every `npm run desktop:dev` |
| Iterating on UI | `npm run desktop:live` (hot reload) | `npm run desktop:live -- --channel dev` |
| Rollback | `npm run desktop:rollback` | re-run `desktop:dev` |

The channel table lives in **one file**: `scripts/lib/channels.js`. Ports are
fixed because Tauri's IPC capability allowlist cannot wildcard a port; moving a
channel would silently disable notifications.

**Why this split exists.** A build/test used to share `.next`, port 3100 and the
harness port with the app the user was working in. That is why "I built it, then
it broke" kept happening. Now a Dev build cannot rewrite Stable's artifact, the
two harnesses are independent, and killing Dev cannot touch Stable.

**Promotion is the only way Stable changes.** `npm run desktop:promote` copies
the completed `.next` into `releases/stable/<buildId>/`, validates the copy,
writes `current.json` (keeping `previous.json`), then restarts the Stable
window. A build that fails validation never becomes current. `npm run
desktop:rollback` flips back. `npm run desktop:refresh` is build-if-needed +
bridge + promote + reopen.

**A refresh also repairs a stale install.** A packaged Stable shell normally
serves the frozen UI bundled at `<install>\app`, so promoting
`releases/stable/<buildId>/.next` alone changes nothing the window shows. Before
promoting, `desktop:refresh` checks for the dev bridge; when it is missing it
stops the window and its owned server, bridges the install to this checkout
(`scripts/desktop-dev-bridge.js`, preserving the bundled payload as
`app.bundled-<version>`), then promotes and relaunches. This happens after the
build, so the old window keeps working during the slow compile. The bridge
writes a shim for every script the Tauri shell invokes by path
(`desktop-server.js`, `update-apply.js`, `desktop-refresh.js`) — a bridge with
only the server shim made *Apply update* and *Restart Eclipse* silently spawn
files that did not exist.

**The splash is compiled into the shell, not the payload.** `desktop/ui/index.html`
is embedded with `include_str!`, so editing it does nothing on screen until the
Rust binary is rebuilt. `desktop:refresh` alone will keep showing the old splash.
Rebuild with `npm run desktop:build`, stop the window, copy
`desktop/src-tauri/target/release/black-eclipse-desktop.exe` over
`%LOCALAPPDATA%\Programs\BlackEclipse\Black Eclipse.exe`, then
`npm run desktop:refresh -- --no-build` to relaunch. The same applies to any
other change under `desktop/src-tauri`.

**Orphaned server recovery.** A window can crash, be force-closed, or be
promoted while its server tree is still exiting. The next launch then finds the
channel port held. `scripts/desktop-server.js` records **both** the bootstrap pid
and the listener pid in `<data dir>/.runtime/desktop-owned.json`; together with
the watchdog below, that is what lets a launch recover instead of parking on the
"leftover server" Retry screen. The rules:

- A marker is usable when **either** recorded pid is still alive. Windows does
  not kill a child when its parent dies, so after a crash only the listener is
  alive — requiring the bootstrap pid made the recovery path unreachable exactly
  when it was needed.
- A listener may be stopped when its **command line** proves it is this install's
  own server: `desktop-server.js`, Next's `start-server.js` / `dist/bin/next`, or
  the packaged `server.js`, all resolved from this app root. This is also what
  recovers a **packaged install**, which pins no build and historically wrote no
  marker at all. A reused PID or a foreign program matches nothing and is never
  killed.
- The marker is written before readiness as well as after, with the listener
  pid, so a bootstrap killed during a slow cold start still leaves something the
  next launch can reclaim.
- A bound-but-unresponsive listener (a liveness probe can miss a blocked event
  loop) is probed first and reclaimed when verified, so `EADDRINUSE` no longer
  surfaces as a bare "server exited" panel or a ~11 s doomed identity probe.
- The launch still attaches to a healthy own server when its build matches the
  promoted release — not just the ad-hoc pin.

**The orphan is also prevented, not only recovered.** `desktop-server.js` runs a
parent-death watchdog: if the shell/terminal that spawned it disappears, it takes
its own server tree down and frees the port. A newer window records its attach
attempt in `.runtime/desktop-attach.json` before probing, and an older bootstrap
that sees it stands down instead of killing a server the new window is about to
use. `scripts/lib/desktop-ownership.js` holds the shared (pure, unit-tested)
policy; the CLI (`black stop`, channel restarts) uses the same one.

## Live mode — the window updates on every save

The immutable pin is right for a shipped build and wrong for development: a
source edit is invisible until the window is rebuilt, re-pinned and reopened.
That gap is why a change can be live in the Python runtime (it runs from
`python/` source) while the window still shows the previous UI.

**`npm run desktop:live`** closes the channel's window/server and relaunches it
in live mode: `scripts/desktop-server.js` starts `next dev` on the channel port
instead of `next start` against a pin, so saving a file under `src/` hot-reloads
the open window. There is no build, no promotion and no relaunch per change.

- It writes to its own dist dir (`.next-live-stable` / `.next-live-dev`), so a
  live session can never clobber the production `.next` that `desktop:refresh`
  builds and promotes.
- Live mode refuses to start if the channel port is already held; the launcher
  closes the previous window and its owned server first.
- Python is never pinned, so harness changes need only a runtime restart - live
  mode does not change that.
- Live mode hot-reloads the **Next.js UI only**. The Rust shell
  (`desktop/src-tauri`) is a compiled binary, so a shell change needs a new
  binary: `npm run desktop:build:dev-shell` (Dev) or `npm run
  desktop:installer` (Stable). The launcher compares the Rust source mtimes with
  the binary and names the command when they drift, so a stale shell is never a
  silent surprise.
- Stable needs the installed shell to run this checkout's bootstrap. The
  launcher does that itself (`scripts/desktop-dev-bridge.js`, which preserves the
  bundled payload as `app.bundled-<version>`), so there is no separate setup
  step; the Dev shell is built once on first use.
- Leaving live mode is an ordinary command: `npm run desktop:refresh` (build,
  promote, reopen Stable) or `npm run desktop:dev` (Dev channel).
- Stable requires the dev bridge (`npm run desktop:dev-bridge`) so the installed
  shell runs the repo's bootstrap. Both `desktop:live` and `desktop:refresh`
  apply the bridge automatically (it is reversible), so there is no manual setup
  step; a failure is reported with the command to run by hand. Before renaming
  `app`, the bridge stops any process tree still running from the install
  directory — an orphaned bundled `server.js`/Python harness otherwise holds the
  folder and Windows answers `EBUSY`.

**Health is cheap.** The harness serves `/health/live` (constant time) for the
supervisor's readiness probe; `/health` remains the diagnostic document. The
probe budget is 30 s, because the full document was measured at 20+ s under a
concurrent build and used to be mistaken for a dead runtime.

**A cold live session can look like a dead service.** The shell's mid-session
watchdog (`desktop/src-tauri/src/main.rs`: `WATCHDOG_INTERVAL` 15 s ×
`WATCHDOG_MISSES` 3) gives a server **45 seconds** to answer `/api/updates`; after
that it shows the branded "SERVICE STOPPED" screen and stops the tree it owns.
That budget fits a production server (measured 0.58 s) but not a cold `next dev`
route compile on a loaded 16 GB host — 2026-12-11, `/api/setup` took 39.6 s and
`/api/sdk/app` 23 s, so three probes missed and the app was branded offline while
it was in fact still compiling. Live mode is therefore for quick edits once
routes are warm; a cold session may show the offline card and "Try again"
recovers. Use the production build for anything that must stay up.

**The browser lane is deleted, not just gated.** `npm run dev`, `up`, `start`,
`proxy`, `setup:hostname`, `setup:tls`, `web-guard.js`, `local-host.js`,
`local-proxy*.js`, `start-desktop.js`, `start-eclipse.vbs`, `lib/profiles.js`,
`lib/tls.js` and the proxy/TLS/splash helpers are gone. `black` (the CLI) no
longer defaults to a website: it opens the native app, and `black eclipse`,
`black start` and `black proxy` print where the functionality went and exit 1.
There is no flag to bring the browser server back. Validation is `npm test`
(while iterating: `npm run test:watch` keeps a persistent vitest loop over only
the tests touching the files you save; `npm run test:fast` = `tsc` plus those
same affected tests as a one-shot; before reporting done: `npm run verify` = the FULL
suite for each domain you changed - `src/` → vitest, `python/` → pytest, the
memory subsystem → eval floors. Neither is a substitute for `npm test` on a
release),
`npx tsc --noEmit` and a desktop build — no server.

**Nothing advertises a browser address.** `bin/black.js`, `setup:desktop` and
the shortcut all target the installed `Black Eclipse.exe`; the shortcut
installer fails loudly instead of creating an icon for a launcher that no longer
exists. `scripts/lib/channels.js` keeps `webLaneAllowed()`/`refuseWebLane()` as
a last-resort guard, but nothing in the tree calls them.

## What is shared, and what is not

Shared on purpose:

- `node_modules`, the vendored Python interpreter, the source tree and the git
  worktree.
- The build lock (`.next-build.lock`), so only one build runs at a time on the
  checkout even across channels.

Isolated:

- **Everything a channel serves.** Stable reads a versioned release or its pin;
  Dev reads `.next-desktop-dev` / its own pin. Neither reads the other's build
  while it is being written.
- **Data.** Stable uses the real data directory. Dev uses
  `.black-eclipse/desktop-dev/`, seeded once with a consistent `VACUUM INTO`
  snapshot of `jdds.db`. A dev experiment can never write the real journals or
  memory.
- **Processes and ports.** App 3100/3101, harness 8767/8768, owner markers and
  start locks live under each channel's data directory.

Builds are **serialized**: `npm run build`, `desktop:build:dev`,
`desktop:refresh`, `desktop:promote` and the desktop launcher all take
`.next-build.lock` before running `next build`. A second build waits
instead of wiping the same directory underneath it. The lock lives outside
`.next` because the build deletes that directory; it is advisory, so a raw
`npx next build` bypasses it.

**The production build needs more than Node's default heap — or Turbopack.**
The module graph exceeds Node 22's ~4 GB ceiling, so the managed entry points
(`scripts/lib/server.js` → `build()`, and Dev's `scripts/desktop-build.js`)
default `NODE_OPTIONS` to `--max-old-space-size=12288` unless the caller already
set an explicit heap size. Both paths now pass `--turbopack` in production
(`BE_BUILD_WEBPACK=1` restores webpack): the webpack compile of this graph grew
past 15 GB on a 16 GB host, while Turbopack builds the same tree in a few
minutes. The 12 GB ceiling remains for the webpack fallback and the release
workflow's Windows payload builds through v0.4.10. Override with
`BE_BUILD_HEAP_MB` on a tighter or roomier machine. A 4 GB crash is the
signature of that default being bypassed.

**Builds reuse work only within a dist dir.** Next's stable Turbopack line keeps a
compile cache under `distDir/cache` while you stay in the same dist dir, so
repeated `desktop:dev` iterations are cheaper than a cold compile. The cache is
never shipped into a release (`copyRuntime()` skips it). `experimental.
turbopackPersistentCaching` is **not** enabled: the desktop pins the stable
Next.js line, where that flag is rejected at boot and kills the server, so the
app fails with "The server stopped before the app was ready". A production
`desktop:refresh` after a source edit is a full compile — that is expected on
this Next.js line. If a build ever serves output older than its source, delete
that dist dir's `cache/` and rebuild.

Two builds at once still cannot fit on a 16 GB host — a raw `npx next build`
bypasses `.next-build.lock`, so it can run beside a managed build and both die
with `Ineffective mark-compacts near heap limit`. `next.config.ts` also sets
`experimental.webpackMemoryOptimizations` for the fallback (a little slower,
less heap). A production build that OOMs is not an update bug: check
`Get-CimInstance Win32_Process -Filter "Name='node.exe'"` for a second
`next build` before raising the heap. The git fallback of the in-app updater
inherits this same ceiling because it runs `npm run build` on the user's machine;
the normal path downloads the release's prebuilt build instead of compiling, and
a packaged install does not build at all (see `docs/UPDATES.md`).

**A build can also wedge, and that is not a slow build.** On 2026-12-11 a
Turbopack compile stopped producing output and files 11 seconds in and then sat
at **0% CPU with a frozen heap indefinitely**, while `desktop:refresh` waited on
the lock. Nothing failed, so the only signal was silence — and the lock's
45-minute backstop is the wrong instrument because it cannot tell a dead compile
from a busy one. **It is not this app's source.** The same hang reproduces on a
worktree of the previous commit, with 10 GB of free RAM, and it is an upstream
Turbopack defect in production builds of large graphs: the chunk merger forms a
reference cycle between content-hashed async chunks and parks forever
(vercel/next.js#97396, #97398, #92405 — the same 0% CPU signature). `next dev`
is lazy per route and unaffected, which is why `desktop:live` works while
`next build --turbopack` does not. `build()` now runs `next build` via `spawn`
(not `execSync`, which blocks the event loop so no timer can fire) and watches
two liveness signals:

- **output** on stdout/stderr, and
- **directory mtimes** under the dist dir (`build`, `server`, `static`,
  `turbopack`, `cache`) — Turbopack adds/removes entries constantly, so one
  `stat` per probe is enough without walking a multi-GB tree.

Silence on **both** for `BE_BUILD_STALL_MS` (default 8 minutes) means a wedge:
the watchdog prints the last output lines, kills the whole process tree
(`taskkill /F /T` on Windows), and **retries once with webpack** — the slower
compiler that completes where Turbopack deadlocks (~9 minutes here). So a wedge
costs the failed attempt plus a webpack compile, not a lost build.
`BE_BUILD_NO_FALLBACK=1` disables the retry; a genuine compile error is never
retried. Policy lives in `scripts/lib/build-stall.js` (pure, unit-tested by
`src/lib/desktop/build-stall.test.ts`), and the retry decision is
`shouldRetryWithWebpack()` in `scripts/lib/server.js`.

**A dead build's `.next` is discarded, never reused.** A killed build leaves a
dist dir with no `BUILD_ID`; on Windows the half-written tree then fails the
next compile with `EPERM: scandir …` or wedges it on a corrupt Turbopack cache —
which is exactly how one failure became three. `build()` and
`scripts/desktop-build.js` now delete such a dist dir *before* compiling. It is
safe by construction: `next start` cannot serve a build with no `BUILD_ID`.

If a build does wedge, the useful next step is **not** another `desktop:refresh`:
the fallback above already re-runs it on webpack. Iteration does not depend on a
production build at all — `npm run desktop:live` serves the same source with hot
reload — but see the watchdog caveat below: a cold dev compile can be slower than
the shell's patience. Bumping `next` to a release carrying the upstream Turbopack
fix is the real cure and makes the webpack fallback unnecessary.

**A wedge is remembered, so it is paid for once.** The stall handler writes
`.next-build.wedge` (runtime data, never committed) and the next build in either
channel goes straight to webpack, logging why — on this graph that is ~4.5
minutes instead of ~8 minutes of dead compile plus the fallback. `BE_BUILD_TURBOPACK=1`
forces one more Turbopack attempt, and any successful Turbopack build deletes the
marker, so an upgrade or a fixed graph resumes the fast path on its own.

**Build freshness is one hash, so the build must land where the hash lives.**
`build()` records the source hash in `.next/.build-hash` and `needsBuild()`
compares against it, which is what lets `desktop:refresh` / `npm run build` skip
a three-minute compile. The hash covers what the build consumes — `src`,
`prisma`, `public` and the build configs — and deliberately skips `*.test.*` /
`*.spec.*` files and `__tests__` / `__mocks__` directories: 664 tests live under
`src` here, and hashing them meant a test-only edit paid a full production
compile for byte-identical output. That only holds if the compile actually writes `.next`:
`next build` takes its output directory from `NODE_ENV` (dev → `.next-dev`) and
`NEXT_DIST_DIR` (live/dev/payload lanes), so `build()` pins both to production
and `.next` for the child. Inheriting a dev `NODE_ENV` from the shell used to
send the output to `.next-dev` while still marking `.next` current — the next
refresh then announced "the current source is already built", promoted the OLD
build, and the app looked like it had ignored the update. If a build ever
claims to be current while the window still reports an older version, delete
`.next/.build-hash` (runtime data, never committed) to force a real rebuild.

**A plain `npm run build` refuses while a channel is live.** The window is safe
(it serves a pinned copy), but a build started under a running app saturates the
CPU — which starves the Python runtime's cold start — and leaves `.next` without
a `BUILD_ID` until it finishes. `scripts/lib/build-guard.js` owns the policy
(pure + unit-tested); `build-prod.js` probes the channel ports and owner markers.
The managed paths set `BE_ALLOW_BUILD_WHILE_RUNNING=1` because they own the pin
and the restart: `npm run desktop:refresh` (via `scripts/desktop-build.js`) and
`black update`.

Reaching Stable requires **promotion**, never an in-place rewrite:
`desktop:promote` validates the staged copy, moves `current.json` (keeping
`previous.json`), and restarts the window. See
[`desktop/README.md`](../desktop/README.md#channels-stable-and-dev).

## Coding tool surface

The code-agent profile runs a 48-tool coding preset (`CODING_SURFACE` in
`python/harness/code/policy.py`; 52 declared, the four ship actions are removed
below `approve_external`): project/read/search, CIUE diagnostics, edit/write/
apply, the local git commit path (stage/commit/branch/restore/stash), the
verification path (`build_project`/`test_project`/`run_verification`/
`execution_get`), `command_run`/`terminal_run`/`shell_spawn`, ship actions (still
approval-gated), and the discovery pair. Runtime/container/cloud/orchestration/
package/browser/computer tools are removed before the model sees them.

- `BLACK_ECLIPSE_CODING_SURFACE=0` disables the preset (the full declared
  surface returns).
- `BLACK_ECLIPSE_CODING_EXTRA_TOOLS=container_run,package_install` adds named
  tools back for the next run. The extras still pass through the autonomy
  profile, so a write tool cannot be added to `plan_only`.
- The model cannot widen its own surface. `tool_search` still names an outside
  tool and marks it `outsideSurface` / `requiresEnable`; `tool_invoke` refuses
  it.

## Commands

| Command | Effect |
|---|---|
| `npm run desktop:dev` | Build/pin the Dev payload and launch the Dev window (3101) |
| `npm run desktop:live` | Launch the window against `next dev` — hot reload on every save (use `-- --channel dev` for Dev) |
| `npm run desktop:refresh` | Build if needed, promote, reopen Stable |
| `npm run desktop:promote` | Stage + validate the current build, make it Stable, restart |
| `npm run desktop:rollback` | Flip Stable back to the previous release |
| `npm run desktop:doctor` | One-screen health: window, ports, build, harness, provider |
| `npm run desktop:build:dev` | Build `.next-desktop-dev` only (no launch) |
| `npm run desktop:build:dev-shell` | Build the separate Dev Tauri binary |
| `npm run build` | Build Stable's `.next` (still the source for promotion) |
| `npm run app` / `black` | Open the installed Stable desktop app |
| `black status` / `black stop` | Channel up/down, and stop only the tree it owns |

`black eclipse`, `black start` and `black proxy` are retired shells that print
the desktop commands and exit non-zero. No npm script starts a browser server.

## Dev chunk caching, and the "module factory is not available" overlay

A Turbopack **dev** chunk is named after the MODULE it serves
(`src_components_screens_a6343f43._.js`), not after the bytes it holds. Edit,
rename or delete a module and the bytes behind that same URL change while the
URL stays put. So dev chunks must never be served `immutable`: the browser
would keep the OLD bytes, ask the runtime for a module factory the server no
longer has, and the page would die behind "the module factory is not available.
It might have been deleted in an HMR update".

Dev chunks therefore **revalidate** (`public, max-age=0, must-revalidate`, see
`next.config.ts`). The dev server already sends `ETag`/`Last-Modified`, so a
second tab still gets a cheap `304` instead of re-downloading the whole client
graph, and a changed chunk is always fetched fresh. Production is unaffected:
a real build is content-hashed and immutable.

A browser that already cached the old immutable copies needs one repair:
`GET /api/dev/cache-reset` (dev only) answers with `Clear-Site-Data: "cache"`
— the HTTP cache only, never cookies or localStorage, so the operator stays
signed in. Then reload the app.

## Docker

**Removed (2026-11-13).** `Dockerfile`, `docker-compose.yml`,
`docker-entrypoint.sh` and `.dockerignore` were deleted with the browser lane —
a container running `next start` was a server deployment of a product that has no
server. `python/Dockerfile.quantsdk` remains: it is a sandbox image for the
Python quant SDK, not an app deployment.
