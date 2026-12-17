// Controlled A/B latency experiment for QA O1.
//
// Spawns an isolated harness (uvicorn on its own port, same repo, env override)
// for each arm, sends ONE real chat run through POST /runs, polls /runs/{id}
// until terminal/timeout, and prints status, latency, steps, tool calls and
// output length. Arms run sequentially so load is comparable.
//
// Usage: QA_LLM_KEY=... node scripts/qa-ab-latency.mjs --prompt C7
//          --modes auto,off --timeout 600 --api opencode-go --model deepseek-v4.1-flash
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const doc = fs.readFileSync(path.join(ROOT, "docs", "qa-adversarial-prompts.md"), "utf8").split(/\r?\n/);
function promptFor(id) {
  const idx = doc.findIndex((l) => l.startsWith(`**${id}.`));
  if (idx < 0) throw new Error(`prompt ${id} not found`);
  const q = [];
  for (let i = idx + 1; i < doc.length && !/^\*\*Break if:\*\*/.test(doc[i]); i++) if (doc[i].startsWith(">")) q.push(doc[i].replace(/^>\s?/, ""));
  return q.join(" ").replace(/\s+/g, " ").trim();
}
const promptId = arg("prompt", "C7");
const modes = String(arg("modes", "auto,off")).split(",");
const timeoutS = Number(arg("timeout", "600"));
const provider = arg("api", "opencode-go");
const model = arg("model", "deepseek-v4.1-flash");
const baseUrl = arg("base-url", "https://opencode.ai/inference/go/openai/v1");
const apiKey = process.env.QA_LLM_KEY || "";
if (!apiKey) { console.error("QA_LLM_KEY required"); process.exit(2); }
const query = promptFor(promptId);
const PY = path.join(ROOT, "scripts", "vendor", "python", "python.exe");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealthy(port, ms = 120000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health/live`);
      if (r.ok) return true;
    } catch {}
    await sleep(2000);
  }
  return false;
}

async function arm(mode, port) {
  const started = Date.now();
  const env = { ...process.env, HARNESS_PY_PORT: String(port), HARNESS_TOOL_DISCLOSURE: mode, HARNESS_AUTH: "off" };
  const child = spawn(PY, ["-m", "uvicorn", "harness.main:app", "--host", "127.0.0.1", "--port", String(port), "--app-dir", path.join(ROOT, "python")], { cwd: ROOT, env, stdio: "ignore", windowsHide: true });
  try {
    if (!(await waitHealthy(port))) return { mode, error: "harness did not start" };
    const runId = `ab_${promptId}_${mode}_${Date.now().toString(36)}`;
    const body = {
      runId,
      agentId: "eclipse-agent",
      input: { query },
      modelSettings: { provider, model, baseUrl, apiKey },
      callbackBaseUrl: "http://127.0.0.1:3100",
    };
    // background=true returns immediately; background=false would block for the whole run.
    const r = await fetch(`http://127.0.0.1:${port}/runs?background=true`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) return { mode, error: `POST /runs ${r.status}: ${(await r.text()).slice(0, 200)}` };
    let run = null;
    let timedOut = false;
    while (Date.now() - started < timeoutS * 1000) {
      try {
        const ctrl = new AbortController();
        const tt = setTimeout(() => ctrl.abort(), 15000);
        const rr = await fetch(`http://127.0.0.1:${port}/runs/${encodeURIComponent(runId)}`, { signal: ctrl.signal });
        clearTimeout(tt);
        if (rr.ok) {
          run = (await rr.json()).run;
          if (run && ["completed", "failed", "cancelled", "interrupted"].includes(run.status)) break;
        }
      } catch { /* transient poll timeout while the event loop is busy */ }
      await sleep(3000);
    }
    if (!run || !["completed", "failed", "cancelled", "interrupted"].includes(run.status)) timedOut = true;
    const durS = Math.round((Date.now() - started) / 1000);
    if (timedOut) {
      try { await fetch(`http://127.0.0.1:${port}/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" }); } catch {}
    }
    if (!run) return { mode, status: "TIMEOUT_no_record", durS };
    return {
      mode, status: timedOut ? "TIMEOUT" : run.status,
      durS, modelSteps: run.modelSteps, toolCalls: run.toolCalls, toolErrors: run.toolErrors,
      totalTokens: run.totalTokens, promptTokens: run.promptTokens, completionTokens: run.completionTokens,
      outputChars: (run.output || "").length, error: run.error ? JSON.stringify(run.error).slice(0, 200) : null,
    };
  } finally {
    try { spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true }); } catch {}
    await sleep(1500);
  }
}

const results = [];
let port = 8791;
for (const mode of modes) {
  try {
    results.push(await arm(mode, port++));
  } catch (err) {
    results.push({ mode, error: String(err && err.message ? err.message : err).slice(0, 240) });
    await sleep(1500);
  }
}
console.log(JSON.stringify({ prompt: promptId, timeoutS, results }, null, 2));
for (const r of results) if (r.error) console.log(`${r.mode}: ERROR ${r.error}`);
