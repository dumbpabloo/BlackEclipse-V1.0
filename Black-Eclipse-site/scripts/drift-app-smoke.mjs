// Full-app drift smoke: start the real Next.js app, mock only the HTTP API,
// navigate the real shell to Skills → Journey, and exercise the drift card.
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";

const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
const WINDOW = (rate, n) => ({
  n, successes: Math.round(rate * n), rate, ciLow: rate - 0.1, ciHigh: rate + 0.1,
});
const SIGNAL = {
  status: "drift", scope: "global", window: 30, baselineWindow: 100,
  current: WINDOW(0.33, 30), baseline: WINDOW(0.9, 100), drop: 0.57,
  threshold: 0.1, reasons: ["scripted drift"], availableScopes: ["global", "eclipse-agent"],
};
const CANDIDATE = {
  id: "evo_drift_fixture", signature: "sig", sourceCategory: "drift",
  observedCount: 30, problemStatement: "Production success dropped for eclipse-agent.",
  targetPath: null, proposedOps: null, subjectType: "drift", scope: "eclipse-agent",
  status: "inert", refusalCode: null, activatedVersion: null, previousVersion: null,
  createdAt: "2026-10-20T00:00:00Z", updatedAt: "2026-10-20T00:00:00Z",
};

const serverLog = [];
function note(chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (!line.trim()) continue;
    serverLog.push(line);
    if (serverLog.length > 200) serverLog.shift();
  }
}

// Production build + start, not `next dev`: the root page imports the whole
// shell, and a cold Turbopack dev compile of that graph took over ten minutes
// and never finished on a 16 GB machine (the repo's own note says the dev
// compile exceeded 15 GB). `next build --turbopack` is the supported path and
// produces a server that answers immediately. `DRIFT_SMOKE_DEV=1` keeps the dev
// server for debugging the smoke itself.
const useDev = process.env.DRIFT_SMOKE_DEV === "1";
// Matches .gitignore's `/.next-live-*/` so a local run leaves no tracked output.
const DIST_DIR = ".next-live-drift-smoke";

if (!useDev) {
  console.log("drift app smoke: building the app (production, one pass)…");
  // Match the supported build's heap. Node 22's ~4 GB default makes this graph
  // thrash for tens of minutes (or never finish); the release path pins 12 GB.
  const heap = process.env.BE_BUILD_HEAP_MB || "12288";
  const nodeOptions =
    `${process.env.NODE_OPTIONS || ""} --max-old-space-size=${heap}`.trim();
  const build = spawnSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["next", "build", "--turbopack"],
    {
      cwd: process.cwd(),
      shell: true,
      stdio: "inherit",
      // A hung compile must fail the smoke, not stall the whole job. The weekly
      // ops job is the one that runs this build, so allow a cold 4-core runner.
      timeout: 90 * 60 * 1000,
      env: {
        ...process.env,
        NODE_ENV: "production",
        NODE_OPTIONS: nodeOptions,
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_DIST_DIR: DIST_DIR,
      },
    },
  );
  if (build.error) {
    throw new Error(`next build failed: ${build.error.message}`);
  }
  if (build.status !== 0) {
    throw new Error(`next build failed (exit ${build.status ?? "signal"})`);
  }
}

const server = spawn(
  process.platform === "win32" ? "npx.cmd" : "npx",
  useDev
    ? ["next", "dev", "--turbopack", "-p", String(PORT)]
    : ["next", "start", "-p", String(PORT)],
  {
    cwd: process.cwd(),
    shell: true,
    env: {
      ...process.env,
      HARNESS_AUTH: "off",
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_DIST_DIR: DIST_DIR,
      // A fresh checkout has no setup row; without the override the server
      // renders the first-run placeholder instead of the shell this exercises.
      BE_ONBOARDING: "complete",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
server.stdout.on("data", note);
server.stderr.on("data", note);
let serverExit = null;
server.on("exit", (code, signal) => {
  serverExit = { code, signal };
});

async function waitForServer() {
  // Probe a small API route instead of `/`: the root page imports the whole
  // app shell and its first Turbopack compile can take minutes, which is not a
  // useful readiness signal (and used to be reported as "did not start").
  const deadline = Date.now() + 300_000;
  let lastStatus = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/setup`, {
        signal: AbortSignal.timeout(15_000),
      });
      lastStatus = res.status;
      lastError = null;
      // Any response means the server is listening. A cheap route can still be
      // 5xx (no database on a fresh checkout) while the page itself renders;
      // the navigation below reports a genuinely broken app honestly.
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(1000);
  }
  const state = serverExit
    ? `exited (code ${serverExit.code}, signal ${serverExit.signal})`
    : "still running";
  throw new Error(
    `Next.js dev server did not start: ${state}; last status ${lastStatus ?? "none"};` +
      ` last error ${lastError ?? "none"}\n--- server output (tail) ---\n` +
      `${serverLog.join("\n") || "(no output)"}`,
  );
}

function apiBody(pathname) {
  // The root layout mounts OnboardingGate, which reads /api/setup and renders a
  // full-screen setup wizard unless the install reports `completed`. Without
  // this mock the gate received an empty object, decided the install was new and
  // covered the Skills screen with the wizard.
  if (pathname.startsWith("/api/setup")) {
    return {
      completed: true, mode: "research", sources: [],
      acceptedRestrictedSources: [], ai: { configured: true },
      riskAck: { accepted: true },
    };
  }
  if (pathname.includes("/api/learning/journey")) {
    return {
      success: true, nodes: [], edges: [],
      stats: { nodeCount: 0, edgeCount: 0, byKind: {}, truncated: false },
      generatedAt: "2026-10-20T00:00:00Z",
    };
  }
  if (pathname.includes("/api/evolution/drift/scopes")) {
    return { success: true, availableScopes: ["global", "eclipse-agent"],
      signals: [{ scope: "eclipse-agent", signal: SIGNAL }] };
  }
  if (pathname.includes("/api/evolution/drift/history")) {
    return { success: true, scope: "global", window: 30, baselineWindow: 100,
      threshold: 0.1, step: 30, requestedPoints: 1, computedPoints: 1, truncated: false,
      points: [{ offset: 0, at: "2026-10-20T00:00:00Z", status: "drift", drop: 0.57,
        current: SIGNAL.current, baseline: SIGNAL.baseline }] };
  }
  if (pathname.includes("/api/evolution/drift/candidate")) {
    return { success: true, created: true, reason: "drift", candidate: CANDIDATE, signal: SIGNAL };
  }
  if (pathname.includes("/api/evolution/drift")) return SIGNAL;
  if (pathname.includes("/api/evolution/candidates/") && pathname.includes("evidence")) {
    return { success: true, candidate: CANDIDATE, attempts: [], experiments: [] };
  }
  if (pathname.includes("/api/evolution/rsl")) {
    return { success: true, mode: "observe", running: true, busy: false,
      maxCandidates: 5, maxExperimentsPerDay: 3, k: 1, startedToday: 0,
      remainingToday: 3, budgetExhausted: false,
      driftWatch: { enabled: true, intervalSeconds: 300, running: true, last: {} } };
  }
  if (pathname.includes("/api/evolution/experiments")) {
    return { success: true, experiments: [] };
  }
  if (pathname.includes("/api/evolution/states/pareto")) {
    return { success: true, objectives: { success: "max", cost: "min" },
      frontier: [], dominated: {}, states: [] };
  }
  if (pathname.includes("/api/evolution/states")) {
    return { success: true, current: null, currents: [], states: [] };
  }
  if (pathname.includes("/api/evolution/surface-activations")) {
    return { success: true, activations: [] };
  }
  return { success: true };
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/api/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(apiBody(pathname)),
    });
  });

  // The drift operator console lives under Skills → Experiments (the Journey
  // tab keeps only the read-only drift badge). Follow the UI, not the old path.
  // Deep-link straight to the sub-tab: it is inside the "Operations" group, so
  // a single top-level tab click would not reach it.
  await page.goto(`${BASE}/?tab=skills&sub=skills.experiments`, {
    waitUntil: "domcontentloaded",
    // The build is already done; this only covers a slow server + hydration.
    timeout: 240_000,
  });
  await page.getByText("Production drift").first().waitFor({ timeout: 120_000 });
  try {
    await page.getByRole("button", { name: /eclipse-agent/ }).click();
  } catch (err) {
    console.log("BODY:", (await page.locator("body").innerText()).slice(0, 2500));
    throw err;
  }
  await page.getByRole("button", { name: /Open drift candidate/i }).click();
  await page.getByText(/Candidate scope: global/).waitFor();
  await page.getByRole("button", { name: /View evidence/i }).first().click();
  await page.getByText(/inert \| eclipse-agent/).waitFor();

  const selected = await page.locator("select").first().inputValue();
  if (selected !== "eclipse-agent") {
    throw new Error(`scope selection did not propagate: ${selected}`);
  }
  if (errors.length > 0) throw new Error(`page errors: ${errors.join("; ")}`);
  console.log("drift app smoke: PASS (real shell, Skills → Journey)");
} finally {
  await browser?.close();
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    server.kill("SIGTERM");
  }
}
