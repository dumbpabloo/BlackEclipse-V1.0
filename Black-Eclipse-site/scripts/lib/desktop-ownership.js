// ── Who owns the desktop port? ───────────────────────────────────────────────
// Pure decision helpers shared by the desktop bootstrap
// (scripts/desktop-server.js) and the CLI/channel helpers
// (scripts/lib/desktop-process.js). Everything here is a function of plain
// values — no process spawning, no filesystem — so the reclaim policy can be
// unit-tested without killing anything.
//
// Why this exists (2026-12-10): the owner marker recorded only the BOOTSTRAP
// pid. Windows does not kill children when a parent dies, so a killed bootstrap
// left the real `next start` child holding the port while the marker named a
// dead pid. `readOwner()` rejected that marker, the reclaim path refused to run,
// and every later launch parked on "port in use — use Task Manager, then Retry".
// A packaged install was worse: it never wrote a marker at all (it pins no
// build), so a leftover server could never be reclaimed by anyone.
//
// The rule now: a process on our channel port may be stopped when its COMMAND
// LINE proves it is this install's own server — the bootstrap, the Next CLI it
// spawns, or the packaged `server.js`. A foreign listener still has no match
// and is never touched.

"use strict";

const path = require("path");

/** Pids an owner record can name, newest first, de-duplicated, finite only. */
function ownerPids(info) {
  const out = [];
  for (const value of [info && info.serverPid, info && info.pid]) {
    const pid = Number(value);
    if (Number.isInteger(pid) && pid > 0 && !out.includes(pid)) out.push(pid);
  }
  return out;
}

function normalise(value) {
  return String(value || "")
    .replace(/\//g, "\\")
    .replace(/\\+/g, "\\")
    .toLowerCase();
}

/**
 * Does `commandLine` describe a server process this install started?
 *
 * `root` is the app root the bootstrap runs from (`<checkout>/Black-Eclipse-site`
 * or `<install>\app`). Requiring the root in the command line is what keeps a
 * similarly-named process from another folder out of reach.
 */
function commandIsFromInstall(commandLine, root) {
  const cmd = normalise(commandLine);
  const base = normalise(root).replace(/\\$/, "");
  if (!cmd || !base) return false;
  if (!cmd.includes(base)) return false;

  // The bootstrap itself (the shell's direct child).
  if (/(?:^|[\\"'\s])desktop-server\.js(?:\s|"|'|$)/i.test(commandLine)) return true;
  // A repository checkout: the bootstrap spawns Next's CLI from
  // <root>/node_modules (`next start`), which serves through start-server.js.
  // The marker may name either pid, so both are recognised.
  if (/next[\\/]dist[\\/]bin[\\/]next(?:\s|"|'|$)/i.test(cmd)) return true;
  if (/next[\\/]dist[\\/]server[\\/]lib[\\/]start-server\.js/i.test(cmd)) return true;
  // A packaged install: the prebuilt standalone entry is <root>\server.js.
  if (cmd.includes(`${base}\\server.js`)) return true;

  return false;
}

/**
 * Pids that may be stopped to free the port: anything the owner record still
 * names (when alive and verified) plus the verified listener itself.
 *
 * `isAlive(pid)`, `isVerified(pid)` and `listenerPids` are injected so the
 * caller owns the I/O. `selfPid` is never a target.
 */
function reclaimTargets({ owner, selfPid, isAlive, isVerified, listenerPids = [] }) {
  const targets = [];
  const add = (pid) => {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0 || n === selfPid) return;
    if (!targets.includes(n)) targets.push(n);
  };
  for (const pid of ownerPids(owner)) {
    if (isAlive(pid) && isVerified(pid)) add(pid);
  }
  for (const pid of listenerPids) {
    if (isVerified(pid)) add(pid);
  }
  return targets;
}

/**
 * Parse `netstat -ano -p tcp` output for LISTENING sockets on `port`.
 * Returns the owning pids (both 127.0.0.1 and [::1] listeners count).
 */
function parseNetstatListeners(text, port) {
  const wanted = Number(port);
  if (!Number.isInteger(wanted)) return [];
  const pids = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = /^\s*TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (!match) continue;
    const local = match[1];
    if (!local.endsWith(`:${wanted}`)) continue;
    const pid = Number(match[2]);
    if (Number.isInteger(pid) && pid > 0 && !pids.includes(pid)) pids.push(pid);
  }
  return pids;
}

/**
 * A marker is usable when at least one pid it names is still alive. It is NOT
 * required that the bootstrap pid be the live one: a crashed bootstrap whose
 * child kept running is exactly the state this must recover from.
 */
function markerHasLivePid(info, isAlive) {
  return ownerPids(info).some((pid) => isAlive(pid));
}

/** Marker path for a DATA directory (the parent of `.runtime`). */
function ownerFileFor(dataDir) {
  return path.join(dataDir, ".runtime", "desktop-owned.json");
}

module.exports = {
  ownerPids,
  ownerFileFor,
  commandIsFromInstall,
  reclaimTargets,
  parseNetstatListeners,
  markerHasLivePid,
};
