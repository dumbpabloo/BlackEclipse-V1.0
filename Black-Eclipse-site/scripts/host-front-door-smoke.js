#!/usr/bin/env node
// W27 gate: the NEXT FRONT DOOR pointed at the always-on host.
//
// 1. copies the current JDdS database into a scratch data dir (so the smoke
//    never writes the operator's vault),
// 2. starts the real headless runtime on 8790 with that dir,
// 3. starts the Next app on a scratch port with
//    `HARNESS_PY_URL=http://127.0.0.1:8790` and the runtime operator token,
// 4. calls `/api/harness/projects` (the proxy that forwards the operator
//    header) and requires a 200 with the host's projects,
// 5. stops the host and requires the SAME front-door route to answer 503
//    ("unavailable") instead of spawning a local runtime,
// 6. stops Next.
//
//   npm run host:smoke:front-door
//
// No model credential is needed: this leg proves transport, token forwarding and
// the honest failure. A scheduled BRIEF additionally needs a real LLM key.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const HOST_PORT = Number(process.env.HOST_SMOKE_PORT || 8790);
const NEXT_PORT = Number(process.env.HOST_SMOKE_FRONT_PORT || 3055);
const HOST = `http://127.0.0.1:${HOST_PORT}`;
const FRONT = `http://127.0.0.1:${NEXT_PORT}`;
const TOKEN = "smoke-operator-token-xyz";
const AUTH = "smoke-auth-secret-0123456789";
const root = path.join(__dirname, "..");
let hostRef = null;
let nextRef = null;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "be-front-door-smoke-"));

function log(event, data = {}) {
  console.log(JSON.stringify({ event, ...data }));
}

function fail(message) {
  log("fail", { message });
  process.exitCode = 1;
}

function scratchData() {
  const dir = path.join(temp, "data");
  fs.mkdirSync(dir, { recursive: true });
  const source = path.join(process.cwd(), "jdds.db");
  if (fs.existsSync(source)) {
    fs.copyFileSync(source, path.join(dir, "jdds.db"));
    return dir;
  }
  return dir;
}

async function getJson(url, timeout = 8000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function postJson(url, body, timeout = 30_000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function waitForHost(timeoutMs = 120_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${HOST}/health/live`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  return false;
}

async function waitForUnavailable(url, timeoutMs = 45_000) {
  const started = Date.now();
  let last = "unreachable";
  while (Date.now() - started < timeoutMs) {
    try {
      last = (await getJson(url, 15_000)).status;
    } catch {
      last = "unreachable";
    }
    if (last === 503) return 503;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return last;
}

async function waitForFrontDoor(timeoutMs = 300_000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const result = await getJson(`${FRONT}/api/harness/projects`, 20_000);
      last = result.status;
      if (result.status === 200) return result;
      // 500 during first compile is normal; keep waiting.
    } catch {
      // server not listening / compiling
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`the front door never returned 200 (last status ${last})`);
}

function portIsOpen(port) {
  const net = require("node:net");
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
    socket.setTimeout(1500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function killPort(port) {
  try {
    const { execSync } = require("node:child_process");
    const lines = execSync(`netstat -ano | findstr LISTENING | findstr :${port}`, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim().split(/\r?\n/);
    for (const line of lines) {
      const pid = line.trim().split(/\s+/).pop();
      if (pid && /^\d+$/.test(pid)) {
        spawn("taskkill", ["/PID", pid, "/T", "/F"], { stdio: "ignore" });
      }
    }
  } catch {
    // nothing listening
  }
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
    setTimeout(resolve, 15_000);
  });
}

async function main() {
  const dataDir = scratchData();
  const env = {
    ...process.env,
    BE_DATA_DIR: dataDir,
    AGENT_MEMORY_DB_PATH: path.join(temp, "agent-memory.db"),
    ECLIPSE_MEMORY_DB_PATH: path.join(temp, "eclipse-memory.db"),
    HARNESS_HEADLESS: "1",
    HARNESS_HEADLESS_BIND: "127.0.0.1",
    HARNESS_HEADLESS_PORT: String(HOST_PORT),
    HARNESS_AUTH_SECRET: AUTH,
    HARNESS_RUNTIME_OPERATOR_TOKEN: TOKEN,
    CRON_SECRET: "",
  };

  const host = spawn(process.execPath, [path.join(root, "scripts", "headless-host.js")], {
    cwd: root, env, stdio: ["ignore", "ignore", "pipe"],
  });
  hostRef = host;
  let next;
  let scheduledId = null;
  try {
    if (!(await waitForHost())) throw new Error("the headless host never became healthy");
    log("host-healthy", { port: HOST_PORT });

    next = spawn(
      process.execPath,
      [path.join(root, "node_modules", "next", "dist", "bin", "next"), "dev", "-p", String(NEXT_PORT)],
      {
        cwd: root,
        env: {
          ...env,
          HARNESS_PY_URL: HOST,
          HARNESS_PY_REQUEST_WAIT_MS: "10000",
          NEXT_TELEMETRY_DISABLED: "1",
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    nextRef = next;
    next.stderr.on("data", () => {});

    const forwarded = await waitForFrontDoor();
    const count = Array.isArray(forwarded.body.projects) ? forwarded.body.projects.length : null;
    log("front-door-forwarded", { status: forwarded.status, projects: count });
    if (forwarded.status !== 200) fail(`expected 200 through the front door, got ${forwarded.status}`);
    if (count === null) fail("the front door did not return a projects array");

    // Optional real agent leg: one model turn through the SAME front door and
    // host executor a scheduled brief uses. Off by default (it spends a model
    // call); set HOST_SMOKE_AGENT=1 to run it.
    if (process.env.HOST_SMOKE_AGENT === "1") {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 240_000);
      let text = "";
      let httpStatus = 0;
      try {
        const res = await fetch(`${FRONT}/api/harness/chat/stream`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
            "x-be-client-id": "host-smoke",
          },
          body: JSON.stringify({ query: "Reply with exactly: pong", history: [] }),
          signal: controller.signal,
        });
        httpStatus = res.status;
        text = await res.text();
      } finally {
        clearTimeout(timer);
      }
      let final = null;
      // SSE frames are `event: <name>` + `data: <json>`; the final record is the
      // `client.final` frame (its payload has no `event` field of its own).
      const match = text.match(/event: client\.final\r?\ndata: (\{[^\n]*\})/);
      if (match) {
        try {
          final = JSON.parse(match[1]);
        } catch {
          final = null;
        }
      }
      log("agent-run", {
        httpStatus,
        status: final?.status ?? null,
        runId: final?.runId ?? null,
        output: String(final?.output ?? "").slice(0, 80),
      });
      if (httpStatus !== 200) fail(`the agent stream returned ${httpStatus}`);
      if (final?.status !== "completed") fail(`the agent run ended ${final?.status ?? "no final"}`);
      if (!String(final?.output ?? "").trim()) fail("the agent run produced no answer");
    }


    // Optional scheduled leg: create a one-time automation through the front
    // door and let the HOST's scheduler fire it on wall-clock time.
    if (process.env.HOST_SMOKE_SCHEDULE === "1") {
      const runAt = new Date(Date.now() + 15_000).toISOString();
      // A notification action needs NO model credential, so the wall-clock
      // firing/execution leg is always exercised. Set HOST_SMOKE_SCHEDULE_AGENT=1
      // to schedule a real agent brief instead (the host must then be
      // provisioned with a provider key, e.g. via its service env).
      const scheduleAgent = process.env.HOST_SMOKE_SCHEDULE_AGENT === "1";
      const created = await postJson(`${FRONT}/api/automations`, {
        name: "host smoke brief",
        state: "active",
        trigger: { type: "one_time", runAt, timezone: "UTC" },
        action: scheduleAgent
          ? { type: "run_agent", objective: "Reply with exactly: pong" }
          : { type: "send_notification", notificationTemplate: "host smoke brief fired" },
      });
      scheduledId = created.body?.automation?.id ?? null;
      log("scheduled-created", { status: created.status, id: scheduledId, runAt, kind: scheduleAgent ? "agent" : "notification" });
      if (created.status !== 200 || !scheduledId) fail("the scheduled automation was not created");

      const deadline = Date.now() + 240_000;
      let status = null;
      let execution = null;
      while (Date.now() < deadline) {
        try {
          const res = await getJson(
            `${FRONT}/api/automations/${encodeURIComponent(scheduledId)}/status`, 30_000,
          );
          status = res.status === 200 ? res.body.status ?? null : null;
          execution = status?.lastExecution ?? null;
        } catch {
          // The route may still be compiling, or the run may be holding the
          // event loop. Poll again rather than aborting the whole smoke.
        }
        if (execution && ["completed", "failed", "cancelled", "timed_out", "blocked"].includes(execution.state)) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      log("scheduled-fired", {
        state: status?.state ?? null,
        nextRunAt: status?.nextRunAt ?? null,
        lastRunAt: status?.lastRunAt ?? null,
        executionState: execution?.state ?? null,
        runId: execution?.runId ?? null,
        errorClass: execution?.errorClass ?? null,
        outcomeReason: execution?.outcomeReason ?? null,
        output: String(execution?.output ?? "").slice(0, 60),
      });
      if (execution?.state !== "completed") {
        fail(`the scheduled run ended ${execution?.state ?? "never fired"}`);
      }
      if (scheduleAgent) {
        if (!execution?.runId) fail("the scheduled agent run produced no run id");
        if (!String(execution?.output ?? "").trim()) fail("the scheduled agent run produced no answer");
      }
    }
  } finally {
    await stop(host);
  }
  // taskkill can leave an adopted Python listener behind; close the port for
  // real so the "unreachable" assertion is testing the right thing.
  if (await portIsOpen(HOST_PORT)) {
    log("host-port-still-open", { port: HOST_PORT, action: "kill" });
    killPort(HOST_PORT);
    await new Promise((r) => setTimeout(r, 2500));
  }
  log("host-port-closed", { port: HOST_PORT, open: await portIsOpen(HOST_PORT) });

  // Host is gone: the front door must answer unavailable, not spawn locally.
  const status = await waitForUnavailable(`${FRONT}/api/harness/projects`);
  log("front-door-after-host-stop", { status, expected: 503 });
  if (status !== 503) fail(`expected 503 after the host stopped, got ${status}`);
  if (scheduledId) {
    const scheduleStatus = await waitForUnavailable(
      `${FRONT}/api/automations/${encodeURIComponent(scheduledId)}/status`,
    );
    log("scheduled-after-host-stop", { status: scheduleStatus, expected: 503 });
    if (scheduleStatus !== 503) fail(`expected the scheduled status route to 503, got ${scheduleStatus}`);
  }

  await stop(next);
  log("stopped", { host: true, next: true });
  try {
    fs.rmSync(temp, { recursive: true, force: true });
  } catch {
    // best-effort
  }
  log(process.exitCode ? "failed" : "passed", { frontPort: NEXT_PORT, hostPort: HOST_PORT });
}

main().catch(async (err) => {
  fail(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
  try {
    await stop(hostRef);
    await stop(nextRef);
  } catch {
    // best-effort cleanup
  }
});
