// Shared cross-platform server helpers used by the desktop server
// (scripts/desktop-server.js), the build wrappers and the global `black` CLI
// (bin/black.js). The browser lane that used to share them was deleted.
//
// Everything here must work on Windows, macOS, and Linux with zero
// native dependencies — pure Node.js + whatever ships with the OS.

const { execSync, spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const { buildLooksComplete } = require("./desktop-release");
const { describeStall, isStalled, preferWebpack, pushTail, stallMsFromEnv } = require("./build-stall");

const root = path.join(__dirname, "..", "..");
const nextDir = path.join(root, ".next");
const hashFile = path.join(nextDir, ".build-hash");
// Turbopack's production chunk merger deadlocks on this graph (0% CPU, no
// writes, never exits). Webpack completes the same tree, so a wedge is
// remembered across builds instead of being re-discovered with an 8-minute
// watchdog on every refresh. Deliberately OUTSIDE `.next`: every build recreates
// that directory. `BE_BUILD_TURBOPACK=1` retries Turbopack anyway; a successful
// Turbopack build clears the marker.
const wedgeFile = path.join(root, ".next-build.wedge");
// One production build at a time, machine-wide. `next build` wipes and rewrites
// the SAME `.next` directory, so two concurrent builds corrupt each other's
// output (and the app then fails to start with no useful error). The file lives
// OUTSIDE `.next` because the build deletes that directory. It is advisory: a
// build invoked as raw `npx next build` cannot take it, but every supported
// entry point (`npm run build`, `desktop:build:dev`, `desktop:refresh`,
// `desktop:promote`, the desktop icon) goes through this lock.
const BUILD_LOCK =
  process.env.BE_BUILD_LOCK_PATH || path.join(root, ".next-build.lock");
const BUILD_WAIT_MS = 45 * 60 * 1000;
// A build that has written nothing and printed nothing for this long is wedged,
// not slow (see scripts/lib/build-stall.js). The lock's 45-minute backstop is
// the wrong instrument: it cannot tell a dead compile from a busy one.
const BUILD_STALL_MS = stallMsFromEnv(process.env.BE_BUILD_STALL_MS);
// Node 22's default old-space ceiling is ~4 GB and this app's production graph
// exceeds it (observed here at 4.04 GB, 6.05 GB and 8.07 GB on the same
// source). Requiring every caller to remember NODE_OPTIONS made
// `desktop:refresh` fail late, after a multi-minute compile. Windows payload
// builds have needed 12 GB since v0.4.10; the Ubuntu release job still fits in
// 6144. Override with BE_BUILD_HEAP_MB when a host is tighter or roomier.
const BUILD_HEAP_MB = Number(process.env.BE_BUILD_HEAP_MB) > 0
  ? Number(process.env.BE_BUILD_HEAP_MB)
  : 12288;

/** `NODE_OPTIONS` for a production build: respect an explicit heap size. */
function buildNodeOptions(existing = process.env.NODE_OPTIONS) {
  const value = String(existing || "");
  if (/--max[-_]old[-_]space[-_]size(=|\s|$)/.test(value)) return value;
  return `${value} --max-old-space-size=${BUILD_HEAP_MB}`.trim();
}

/**
 * Environment for a child build: the caller's overrides on top of `process.env`,
 * with the production heap applied. The standalone payload build passes
 * `NEXT_DIST_DIR`/`BE_STANDALONE`; without this wrapper it did not inherit the
 * heap and a 16 GB host OOM'd mid-compile.
 */
function buildEnv(overrides = {}) {
  return {
    ...process.env,
    ...overrides,
    NODE_OPTIONS: buildNodeOptions(overrides.NODE_OPTIONS || process.env.NODE_OPTIONS),
  };
}

function pidAlive(pid) {
  // pid 0 means "my process group" to process.kill, not a process: a corrupt
  // lock with pid 0 would otherwise look held forever.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return Boolean(err && err.code === "EPERM");
  }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* last-resort busy wait on platforms without SharedArrayBuffer */
    }
  }
}

// Wall-clock tolerance when matching a recorded process start time. The lock is
// written a moment after the process starts and `process.uptime()` is rounded,
// so an exact match is not expected — a different process is off by minutes.
const LOCK_OWNER_SKEW_MS = 5000;
// No supported build path holds the lock for hours. This is the backstop for a
// lock with no `startedAt` (written by an older build) and for platforms where
// the live process start time cannot be read.
const LOCK_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** Wall-clock start time of `pid` in ms, or null when it cannot be determined. */
function processStartedAt(pid) {
  if (process.platform === "win32") {
    // `CreationDate` is a real DateTime (Kind=Local), so cast to DateTimeOffset
    // and read the epoch directly. `[datetime].ToUnixTimeMilliseconds()` does not
    // exist on Windows PowerShell 5.1's .NET Framework — it failed silently and
    // the probe returned null, which is exactly how the 2026-12-07 wedge
    // survived the first fix.
    const script =
      "$d=(Get-CimInstance Win32_Process -Filter " +
      JSON.stringify(`ProcessId=${pid}`) +
      ").CreationDate; if ($d) { ([datetimeoffset]$d).ToUnixTimeMilliseconds() }";
    const out = spawnSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
    });
    const value = Number(String(out.stdout || "").trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  try {
    // Linux: field 22 of /proc/<pid>/stat is the start time in clock ticks
    // since boot; /proc/stat's btime is the boot time in seconds.
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const startTicks = Number(fields[19]);
    const btime = Number(/btime (\d+)/.exec(fs.readFileSync("/proc/stat", "utf8"))[1]);
    const hz = 100; // USER_HZ; the only value Linux has used in decades
    if (!Number.isFinite(startTicks) || !Number.isFinite(btime)) return null;
    return btime * 1000 + (startTicks / hz) * 1000;
  } catch {
    // macOS (no /proc): fall back to `ps -o etimes=` when it answers.
    try {
      const out = spawnSync("ps", ["-o", "etimes=", "-p", String(pid)], {
        encoding: "utf8",
        windowsHide: true,
      });
      const seconds = Number(String(out.stdout || "").trim());
      return Number.isFinite(seconds) && seconds >= 0 ? Date.now() - seconds * 1000 : null;
    } catch {
      return null;
    }
  }
}

function readBuildLock() {
  try {
    const parsed = JSON.parse(fs.readFileSync(BUILD_LOCK, "utf8"));
    if (parsed && Number.isFinite(parsed.pid) && Number.isFinite(parsed.at)) return parsed;
  } catch {
    /* no lock, or a half-written one */
  }
  return null;
}

/** The build currently running, or null. Cleans up a lock whose owner is gone. */
function buildInProgress() {
  const held = readBuildLock();
  if (!held) return null;
  const drop = (why) => {
    console.log(`[build] dropping a stale build lock (${why})`);
    try {
      fs.rmSync(BUILD_LOCK, { force: true });
    } catch {
      /* best effort */
    }
    return null;
  };
  if (!pidAlive(held.pid)) return drop(`pid ${held.pid} is gone`);

  // A PID is not an identity. Windows recycles PIDs, and on 2026-12-07 the app's
  // own `next start` server (pid 384) inherited the pid recorded by a build lock
  // left behind the night before. `pidAlive` then said "a build is running"
  // forever, so every in-app update downloaded and verified the release and then
  // refused to promote it — "a production build is already running" with no
  // build running anywhere. Compare the process START TIME the lock recorded
  // with the live process; a mismatch means a different process holds that pid.
  if (Number.isFinite(held.startedAt)) {
    const startedAt = processStartedAt(held.pid);
    if (startedAt !== null && Math.abs(startedAt - held.startedAt) > LOCK_OWNER_SKEW_MS) {
      return drop(`pid ${held.pid} was reused by another process`);
    }
  }
  // Fallback for a lock written before `startedAt` existed, and for platforms
  // whose process start time cannot be read: no real build holds this lock for
  // hours, so an ancient one is stale whatever its pid says.
  if (Number.isFinite(held.at) && Date.now() - held.at > LOCK_MAX_AGE_MS) {
    return drop(`held for over ${Math.round(LOCK_MAX_AGE_MS / 3600000)}h`);
  }
  return held;
}

/**
 * Take the build lock, waiting for any running build to finish first.
 * Returns a release function, or null when the wait timed out.
 */
function acquireBuildLock({ waitMs = BUILD_WAIT_MS, onWait } = {}) {
  const start = Date.now();
  let announced = -1;
  for (;;) {
    try {
      const fd = fs.openSync(BUILD_LOCK, "wx");
      fs.writeSync(
        fd,
        JSON.stringify({
          pid: process.pid,
          at: Date.now(),
          // Identity for a pid that may be recycled later (see buildInProgress).
          startedAt: Date.now() - Math.round(process.uptime() * 1000),
        }),
      );
      fs.closeSync(fd);
      return () => {
        try {
          const held = readBuildLock();
          if (held && held.pid === process.pid) fs.rmSync(BUILD_LOCK, { force: true });
        } catch {
          /* best effort */
        }
      };
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        // The lock is a safety net, not a prerequisite: never refuse to build
        // because the filesystem cannot create the file.
        return () => {};
      }
    }

    const held = readBuildLock();
    if (!held || !pidAlive(held.pid)) {
      try {
        fs.rmSync(BUILD_LOCK, { force: true });
      } catch {
        /* best effort */
      }
      continue;
    }

    const waited = Date.now() - start;
    if (waited > waitMs) return null;
    // Report about once per 15s, not once per poll.
    const bucket = Math.floor(waited / 15_000);
    if (onWait && bucket !== announced) {
      announced = bucket;
      onWait(held, waited);
    }
    sleepSync(750);
  }
}

/** Whether a production build is needed (missing or source changed). */
function needsBuild() {
  if (process.env.BE_FORCE_BUILD === "1") return true;
  if (!fs.existsSync(path.join(nextDir, "BUILD_ID"))) return true;
  if (fs.existsSync(hashFile)) {
    const last = fs.readFileSync(hashFile, "utf8").trim();
    if (last === sourceHash()) return false;
  }
  return true;
}

/** Record the current source as built (after any successful `next build`). */
function markBuilt() {
  fs.mkdirSync(nextDir, { recursive: true });
  fs.writeFileSync(hashFile, sourceHash());
}

/**
 * Run `next build` (serialized) and record the source hash on success.
 *
 * Returns true when a build ran, false when another build finished this exact
 * source while we were waiting, so the work was already done.
 */
async function build(options = {}) {
  const release = acquireBuildLock({
    waitMs: options.waitMs,
    onWait:
      options.onWait ||
      ((held, waited) => {
        console.log(
          `[build] another production build is running (pid ${held.pid}, ${Math.round(waited / 1000)}s) — waiting for it to finish…`
        );
      }),
  });
  if (!release) throw new Error("timed out waiting for another production build to finish");
  try {
    if (!needsBuild()) return false;
    // A `.next` without a BUILD_ID is the corpse of a build that died mid-flight
    // (2026-12-11: `EPERM: scandir …\.next\server\app\api\harness\runs\[id]`).
    // `next build` cannot reuse it — the half-written tree only makes the next
    // compile fail on Windows file locks or wedge on a corrupt Turbopack cache.
    // Deleting it is safe: `next start` cannot serve a build with no BUILD_ID.
    discardPartialBuild();
    // Hash the sources as they are WHEN THE BUILD STARTS. Writing the hash
    // computed at the end records edits that `next build` never compiled — a
    // file changed mid-build then looked "already built" on the next refresh,
    // and a stale chunk was promoted (the release whose Stop control was
    // missing). Recording the start hash means such a build is honestly stale.
    const startedHash = sourceHash();
    try {
      await runNextBuild();
    } catch (err) {
      // Turbopack's production chunk merger can deadlock on a large graph at 0%
      // CPU (vercel/next.js#97396 / #92405). Webpack compiles the same tree, just
      // slower, so a wedge is not a dead end: discard the partial output and
      // retry once with the webpack path. `BE_BUILD_NO_FALLBACK=1` opts out.
      if (!shouldRetryWithWebpack(err)) throw err;
      // Remember it: the next refresh goes straight to webpack instead of
      // paying the stall window again (see `rememberTurbopackWedge`).
      rememberTurbopackWedge("production build stalled");
      console.log("[build] retrying with webpack — Turbopack wedged on this graph (see docs/environments.md)");
      discardPartialBuild();
      await runNextBuild({ bundler: "webpack" });
    }
    fs.mkdirSync(nextDir, { recursive: true });
    fs.writeFileSync(hashFile, startedHash);
    return true;
  } finally {
    release();
  }
}

/** Directories a compile writes into; their mtime is the cheap liveness signal. */
const BUILD_PROGRESS_DIRS = ["build", "server", "static", "turbopack", "cache"];

/**
 * Newest mtime among the directories `next build` writes to.
 *
 * Directory mtime moves whenever an entry is added, removed or renamed, which a
 * compiling Turbopack does constantly — so one `stat` per probe is enough to
 * tell "still working" from "dead", without walking the multi-GB tree.
 */
function progressMarker(distDir = ".next") {
  let newest = 0;
  for (const rel of BUILD_PROGRESS_DIRS) {
    try {
      const stat = fs.statSync(path.join(root, distDir, rel));
      if (stat.mtimeMs > newest) newest = stat.mtimeMs;
    } catch {
      /* not created yet */
    }
  }
  return newest;
}

/** Kill a build and everything it spawned (the shell + turbopack workers). */function killBuildTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /F /T /PID ${child.pid}`, { stdio: "ignore" });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    /* already gone */
  }
}

/**
 * Whether a failed build is the Turbopack wedge that webpack survives.
 *
 * Turbopack's production chunk merger can deadlock at 0% CPU on a large graph
 * (vercel/next.js#97396 / #92405); webpack compiles the same tree in ~9 minutes
 * instead of never. Only a *stall* is retried — a real compile error must surface
 * unchanged, and `BE_BUILD_NO_FALLBACK=1` keeps the failure as-is.
 */
function shouldRetryWithWebpack(err) {
  return Boolean(err && err.stalled) && process.env.BE_BUILD_NO_FALLBACK !== "1";
}

/**
 * Remember that Turbopack wedged on this checkout, so the next build skips the
 * 8-minute dead compile. The record is advisory and local (never committed).
 */
function rememberTurbopackWedge(reason) {
  try {
    fs.writeFileSync(wedgeFile, `${new Date().toISOString()} ${reason}\n`);
  } catch {
    /* an unwritable marker costs time, never correctness */
  }
}

/** Read the remembered wedge ("" when Turbopack has not wedged here). */
function rememberedTurbopackWedge() {
  try {
    return fs.readFileSync(wedgeFile, "utf8");
  } catch {
    return "";
  }
}

/** A successful Turbopack build proves the marker is stale. */
function forgetTurbopackWedge() {
  try {
    fs.rmSync(wedgeFile, { force: true });
  } catch {
    /* absent/already gone */
  }
}

/**
 * Compile the production bundle, killing it when it wedges.
 *
 * This is `spawn`, not `execSync`, for one reason: `execSync` blocks the event
 * loop, so no timer can fire while the child runs — a watchdog could never
 * observe a dead compile. Keeping the loop free lets the interval below sample
 * real progress and end a wedged build in minutes instead of waiting on the
 * lock's 45-minute backstop.
 */
function runNextBuild(options = {}) {
  const distDir = options.distDir || ".next";
  // Turbopack, not webpack, by default. The production webpack compile of this
  // graph grew past a 15 GB live heap and OOM'd the updater/desktop refresh on a
  // 16 GB host (2026-11-19: "Ineffective mark-compacts near heap limit" at 12 GB
  // and again at 15 GB) and takes ~9 minutes here, while Turbopack builds the
  // same tree in ~3 min. `options.bundler === "webpack"` (or
  // `BE_BUILD_WEBPACK=1`) selects the slower, working path — `build()` uses it
  // automatically when Turbopack wedges.
  const forcedWebpack = options.bundler === "webpack" || process.env.BE_BUILD_WEBPACK === "1";
  // A wedge that already happened here is not worth re-proving: it costs the
  // full stall window before the fallback starts. A successful Turbopack build
  // clears the marker, and BE_BUILD_TURBOPACK=1 ignores it.
  const remembered = forcedWebpack ? "" : rememberedTurbopackWedge();
  const useWebpack = forcedWebpack || preferWebpack(remembered, process.env);
  if (remembered && !forcedWebpack && useWebpack) {
    console.log(
      "[build] Turbopack wedged on this checkout before — building with webpack " +
        "(set BE_BUILD_TURBOPACK=1 to retry Turbopack)"
    );
  }
  const bundler = useWebpack ? "" : " --turbopack";
  return new Promise((resolve, reject) => {
    const child = spawn(`npx next build${bundler}`, {
      cwd: root,
      shell: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...(options.env || {}),
        // Pin what decides WHERE the output lands, because the freshness hash
        // is always recorded in `.next/.build-hash`. Inheriting
        // `NODE_ENV=development` (or a NEXT_DIST_DIR left by a live/dev session)
        // sent the compile to `.next-dev` while marking `.next` as current, so
        // the next refresh said "already built" and re-pinned the OLD build.
        NODE_ENV: "production",
        NEXT_DIST_DIR: distDir,
        NODE_OPTIONS: buildNodeOptions(options.NODE_OPTIONS),
      },
    });

    const tail = [];
    let lastActivity = Date.now();
    let stalled = false;

    const note = (chunk) => {
      process.stdout.write(chunk);
      lastActivity = Date.now();
      pushTail(tail, chunk);
    };
    child.stdout.on("data", note);
    child.stderr.on("data", note);

    const probeMs = Math.max(5_000, Math.min(15_000, Math.floor(BUILD_STALL_MS / 4)));
    const watchdog = setInterval(() => {
      const marker = progressMarker(distDir);
      if (marker > lastActivity) lastActivity = marker;
      const silentFor = Date.now() - lastActivity;
      if (!isStalled(silentFor, BUILD_STALL_MS)) return;
      stalled = true;
      clearInterval(watchdog);
      console.error(describeStall({ silentForMs: silentFor, tail }));
      killBuildTree(child);
    }, probeMs);

    child.on("error", (err) => {
      clearInterval(watchdog);
      reject(err);
    });
    child.on("close", (code) => {
      clearInterval(watchdog);
      if (stalled) {
        const minutes = Math.round(BUILD_STALL_MS / 60000);
        const error = new Error(
          `the production build wedged (no output or file writes for ${minutes} min) and was killed — ` +
            `the partial .next is discarded on the next build`
        );
        // `build()` retries with webpack on this; nothing else should treat a
        // stall as recoverable.
        error.stalled = true;
        reject(error);
        return;
      }
      if (code === 0) {
        // A successful Turbopack build proves the remembered wedge is stale.
        if (!useWebpack) forgetTurbopackWedge();
        resolve();
      } else reject(new Error(`npx next build exited with code ${code}`));
    });
  });
}

/** Whether `.next` exists but is not a build `next start` could serve. */
function hasPartialBuild() {
  if (!fs.existsSync(nextDir)) return false;
  return !buildLooksComplete(nextDir);
}

/** Delete a dead build tree so the next compile starts from nothing. */
function discardPartialBuild() {
  if (!hasPartialBuild()) return false;
  console.log("[build] discarding an incomplete .next (no BUILD_ID) before compiling…");
  try {
    fs.rmSync(nextDir, { recursive: true, force: true });
  } catch (err) {
    // Windows can hold handles inside a tree a killed build touched. Say so
    // instead of letting `next build` fail later with a confusing EPERM.
    console.error(
      `[build] could not remove the incomplete .next (${err && err.message ? err.message : err}); ` +
        `close the app/build holding it and retry`
    );
    throw err;
  }
  return true;
}

/**
 * Kill whatever process is LISTENING on `port`. Works on all three OSes.
 * Returns true when at least one process was terminated.
 */
function killPort(port) {
  let killed = false;
  const pids = new Set();
  try {
    if (process.platform === "win32") {
      const output = execSync("netstat -ano", { encoding: "utf8" });
      for (const line of output.split("\n")) {
        const cols = line.trim().split(/\s+/);
        // [proto, local, remote, state, pid] — local ends with ":port"
        if (cols.length >= 5 && cols[1] && cols[1].endsWith(`:${port}`) && cols[3] === "LISTENING") {
          const pid = cols[4];
          if (pid && pid !== "0") pids.add(pid);
        }
      }
    } else {
      // macOS + Linux: lsof (present by default on macOS; common on Linux).
      try {
        const out = execSync(`lsof -t -i tcp:${port} -s tcp:listen`, { encoding: "utf8" });
        for (const pid of out.split("\n")) {
          if (pid.trim()) pids.add(pid.trim());
        }
      } catch {
        // Linux fallback when lsof is missing.
        try {
          execSync(`fuser -k ${port}/tcp`, { stdio: "ignore" });
          killed = true;
        } catch {}
      }
    }
    for (const pid of pids) {
      try {
        if (process.platform === "win32") execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" });
        else process.kill(Number(pid), "SIGKILL");
        killed = true;
      } catch {}
    }
  } catch {}
  if (killed) {
    // Let the OS release file locks (Windows holds .next file handles).
    const start = Date.now();
    while (Date.now() - start < 800) {
      // brief synchronous pause — mirrors the original kill-port.js behavior
    }
  }
  return killed;
}

/** Hash of every source file that affects the production build. */
function sourceHash() {
  const targets = [
    "src",
    "prisma",
    "public",
    "next.config.ts",
    "package.json",
    "tsconfig.json",
    "postcss.config.mjs",
    "eslint.config.mjs",
  ];
  const hash = crypto.createHash("sha256");
  const skip = new Set(["node_modules", ".next", "generated", "__pycache__", "__tests__", "__mocks__"]);
  // Tests never reach the build output, but this repo keeps 600+ `*.test.ts(x)`
  // files under `src`. Hashing them made every test edit (and every new test the
  // agent is required to add) invalidate the freshness hash and pay a full
  // production compile for a byte-identical build.
  const isTestFile = (name) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name);
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skip.has(e.name)) continue;
        walk(full);
      } else {
        if (isTestFile(e.name)) continue;
        try {
          // Content, not mtime: editors that rewrite a file without changing it
          // (save-all, formatters) must not invalidate an expensive production
          // build.
          hash.update(path.relative(root, full));
          hash.update(fs.readFileSync(full));
        } catch {}
      }
    }
  };
  for (const t of targets) walk(path.join(root, t));
  return hash.digest("hex");
}

/** Path to Next.js's JS entrypoint (spawnable without a shell). */
function nextBin() {
  const p = path.join(root, "node_modules", "next", "dist", "bin", "next");
  if (!fs.existsSync(p)) {
    console.error(`[black] Next.js not found in ${root} — run "npm install" there first.`);
    process.exit(1);
  }
  return p;
}

/** Start `next start` in the FOREGROUND (Ctrl+C stops it). */
function startServer(port) {
  const child = spawn(process.execPath, [nextBin(), "start", "-p", String(port)], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  child.on("exit", (code) => process.exit(code ?? 0));
}

/** Start `next dev` in the FOREGROUND. */
function startDev(port) {
  // `next.config.ts` routes dev output to `.next-dev` (via NODE_ENV) so a dev
  // run never deletes the cached production build in `.next`.
  const child = spawn(process.execPath, [nextBin(), "dev", "-p", String(port)], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  child.on("exit", (code) => process.exit(code ?? 0));
}

/** Probe whether something answers HTTP on the port. */
async function isUp(port, timeoutMs = 4000) {
  try {
    // Do not follow redirects: a legacy browser-path server sets
    // BE_CANONICAL_HOST, so 127.0.0.1:port could answer with a 307 to a TLS
    // hostname. Following it makes Node reject the locally-trusted certificate
    // and report a live server as down (which then used to trigger an
    // unnecessary restart). The desktop channel never redirects.
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    return res.status;
  } catch {
    return null;
  }
}

module.exports = {
  root,
  nextDir,
  killPort,
  sourceHash,
  needsBuild,
  markBuilt,
  build,
  buildInProgress,
  buildNodeOptions,
  buildEnv,
  hasPartialBuild,
  discardPartialBuild,
  runNextBuild,
  shouldRetryWithWebpack,
  acquireBuildLock,
  nextBin,
  startServer,
  startDev,
  isUp,
};