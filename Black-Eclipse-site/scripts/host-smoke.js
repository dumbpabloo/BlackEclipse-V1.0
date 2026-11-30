#!/usr/bin/env node
// W27: end-to-end smoke test for the self-hosted always-on host.
//
// It starts the REAL headless runtime on a loopback port with an isolated
// database, proves the operator gate (no token -> 403, wrong -> 403, host token
// -> 200, auth-secret fallback -> 200), then stops the host and proves the
// honest "unreachable" state (a request now fails instead of silently falling
// back to a second local runtime).
//
//   npm run host:smoke
//
// Exit 0 means every assertion passed. All output is JSON lines so it can be
// pasted into a release note.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = Number(process.env.HOST_SMOKE_PORT || 8791);
const BASE = `http://127.0.0.1:${PORT}`;
const AUTH_SECRET = "smoke-auth-secret-0123456789";
const HOST_TOKEN = "smoke-operator-token-xyz";
const FOREIGN_HOST = "eclipse-host.example";
const root = path.join(__dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "be-host-smoke-"));

function log(event, data = {}) {
  console.log(JSON.stringify({ event, ...data }));
}

function fail(message) {
  log("fail", { message });
  process.exitCode = 1;
}

async function waitForHealth(timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/health/live`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return await res.json();
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error("the headless host never became healthy");
}

// `fetch` treats Host as a forbidden header, so the non-loopback request is
// made with node:http - the runtime's loopback trust is keyed on BOTH the peer
// address and the Host header, and this is what proves the token path.
function callProjects(headers = {}) {
  return new Promise((resolve, reject) => {
    const request = require("node:http").request(
      {
        hostname: "127.0.0.1",
        port: PORT,
        path: "/projects",
        method: "GET",
        headers: { Host: `${FOREIGN_HOST}:${PORT}`, ...headers },
        timeout: 5000,
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode));
      },
    );
    request.on("timeout", () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

function stop(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
    setTimeout(resolve, 10_000);
  });
}

async function main() {
  const child = spawn(process.execPath, [path.join(root, "scripts", "headless-host.js")], {
    cwd: root,
    env: {
      ...process.env,
      AGENT_MEMORY_DB_PATH: path.join(temp, "agent-memory.db"),
      ECLIPSE_MEMORY_DB_PATH: path.join(temp, "eclipse-memory.db"),
      HARNESS_HEADLESS: "1",
      HARNESS_HEADLESS_BIND: "127.0.0.1",
      HARNESS_HEADLESS_PORT: String(PORT),
      HARNESS_AUTH_SECRET: AUTH_SECRET,
      HARNESS_RUNTIME_OPERATOR_TOKEN: HOST_TOKEN,
      CRON_SECRET: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});

  try {
    const health = await waitForHealth();
    log("healthy", { port: PORT, pid: health.pid, ok: health.ok });

    const without = await callProjects({});
    const wrong = await callProjects({ "X-Harness-Operator": "wrong" });
    const withHost = await callProjects({ "X-Harness-Operator": HOST_TOKEN });
    const withAuth = await callProjects({ "X-Harness-Operator": AUTH_SECRET });
    log("operator-gate", { withoutToken: without, wrongToken: wrong, hostToken: withHost, authFallback: withAuth });
    if (without !== 403) fail(`expected 403 without a token, got ${without}`);
    if (wrong !== 403) fail(`expected 403 with a wrong token, got ${wrong}`);
    if (withHost !== 200) fail(`expected 200 with the vault-backed host token, got ${withHost}`);
    if (withAuth !== 200) fail(`expected 200 with the auth-secret fallback, got ${withAuth}`);
  } finally {
    await stop(child);
  }

  // The host is gone: the same call must fail, not quietly start a local runtime.
  let unreachable = false;
  try {
    await fetch(`${BASE}/health/live`, { signal: AbortSignal.timeout(2000) });
  } catch {
    unreachable = true;
  }
  log("stopped", { unreachable, message: "the remote runtime did not respond." });
  if (!unreachable) fail("the host was still answering after the stop");

  try {
    fs.rmSync(temp, { recursive: true, force: true });
  } catch {
    // temp cleanup is best-effort
  }
  log(process.exitCode ? "failed" : "passed", { port: PORT });
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
