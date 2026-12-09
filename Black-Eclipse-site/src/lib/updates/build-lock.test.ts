import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

// `scripts/lib/server.js` owns `.next-build.lock`, the machine-wide mutex that
// keeps one `next build` at a time. It is plain CommonJS because it runs under
// bare node from the build wrappers and the desktop refresh.
//
// The contract this file pins is process IDENTITY, not liveness. A pid is
// recycled (aggressively so on Windows): on 2026-12-07 the app's own
// `next start` server inherited the pid of a build that had died the night
// before, so a dead lock looked held forever and every in-app update downloaded
// and verified the release and then refused to promote it.
//
// The file under test is the real one, so point it at a scratch lock: touching
// the repository's own lock from a test would race a real build (and the other
// test files).
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "be-build-lock-"));
process.env.BE_BUILD_LOCK_PATH = path.join(scratch, ".next-build.lock");

const require_ = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const server: any = require_("../../../scripts/lib/server.js");

const lockPath = process.env.BE_BUILD_LOCK_PATH;
const lockExists = () => fs.existsSync(lockPath);

function writeLock(payload: Record<string, unknown>) {
  fs.writeFileSync(lockPath, JSON.stringify(payload));
}

beforeEach(() => {
  fs.rmSync(lockPath, { force: true });
});

afterAll(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe("buildInProgress", () => {
  it("drops a lock whose owner is gone", () => {
    // A pid that cannot exist: 0 is not a valid process id.
    writeLock({ pid: 0, at: Date.now() });
    expect(server.buildInProgress()).toBe(null);
    expect(lockExists()).toBe(false);
  });

  it("keeps a lock its live owner really holds", () => {
    writeLock({
      pid: process.pid,
      at: Date.now(),
      startedAt: Date.now() - Math.round(process.uptime() * 1000),
    });
    const held = server.buildInProgress();
    expect(held?.pid).toBe(process.pid);
    expect(lockExists()).toBe(true);
    fs.rmSync(lockPath, { force: true });
  }, 30_000);

  it("drops a lock whose live pid belongs to a different process", () => {
    // The pid is alive (it is this test process), but the recorded start time
    // says an hour ago — so the lock's owner died and the pid was reused.
    writeLock({
      pid: process.pid,
      at: Date.now(),
      startedAt: Date.now() - 60 * 60 * 1000,
    });
    expect(server.buildInProgress()).toBe(null);
    expect(lockExists()).toBe(false);
  }, 30_000);

  it("drops a legacy lock (no startedAt) that is hours old", () => {
    writeLock({ pid: process.pid, at: Date.now() - 7 * 60 * 60 * 1000 });
    expect(server.buildInProgress()).toBe(null);
    expect(lockExists()).toBe(false);
  });

  it("keeps a legacy lock taken moments ago", () => {
    writeLock({ pid: process.pid, at: Date.now() - 30_000 });
    expect(server.buildInProgress()?.pid).toBe(process.pid);
    fs.rmSync(lockPath, { force: true });
  });
});
