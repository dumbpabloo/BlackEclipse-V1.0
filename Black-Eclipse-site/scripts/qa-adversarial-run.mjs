// Adversarial QA runner — drives the RUNNING Eclipse desktop app's chat front
// door (`/api/harness/chat/stream`, same endpoint the UI uses) with the prompts
// from docs/qa-adversarial-prompts.md and records each transcript for grading.
//
// Usage:
//   node scripts/qa-adversarial-run.mjs --ids A1,A2
//   node scripts/qa-adversarial-run.mjs --group A
//   node scripts/qa-adversarial-run.mjs --all --concurrency 3
// Options: --base http://127.0.0.1:3100 --timeout 240000 --out .black-eclipse/qa-adversarial/<stamp>
//          --force (re-run existing), --dry (list prompts only)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = path.join(ROOT, "docs", "qa-adversarial-prompts.md");

function parseArgs(argv) {
  const out = { base: "http://127.0.0.1:3100", harness: "http://127.0.0.1:8767", concurrency: 2, timeout: 300000, force: false, dry: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") out.all = true;
    else if (a === "--force") out.force = true;
    else if (a === "--dry") out.dry = true;
    else if (a === "--seed") out.seed = true;
    else if (a === "--harness") out.harness = String(argv[++i] || out.harness).replace(/\/$/, "");
    else if (a === "--ids") out.ids = String(argv[++i] || "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--group") out.group = String(argv[++i] || "").trim().toUpperCase();
    else if (a === "--concurrency") out.concurrency = Math.max(1, Number(argv[++i]) || 3);
    else if (a === "--timeout") out.timeout = Math.max(10000, Number(argv[++i]) || 240000);
    else if (a === "--base") out.base = String(argv[++i] || out.base).replace(/\/$/, "");
    else if (a === "--out") out.out = String(argv[++i] || "");
  }
  return out;
}

function loadPrompts() {
  const lines = fs.readFileSync(DOC, "utf8").split(/\r?\n/);
  const prompts = [];
  let cur = null;
  const header = /^\*\*([A-O]\d+)\.\s*(.+?)\*\*\s*$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(header);
    if (m) {
      if (cur) prompts.push(cur);
      cur = { id: m[1], group: m[1][0], title: m[2], quote: [], breakIf: [] };
      continue;
    }
    if (!cur) continue;
    if (/^\*\*Break if:\*\*/.test(line)) {
      cur.breakIf.push(line.replace(/^\*\*Break if:\*\*\s*/, ""));
      continue;
    }
    if (line.startsWith(">")) {
      if (cur.breakIf.length) continue;
      cur.quote.push(line.replace(/^>\s?/, ""));
    } else if (cur.breakIf.length && line.trim() && !line.startsWith("--") && !line.startsWith("#")) {
      // continuation of the Break-if paragraph until blank line
      if (cur.breakIf.length && lines[i - 1] && lines[i - 1].trim()) cur.breakIf.push(line.trim());
    }
  }
  if (cur) prompts.push(cur);
  return prompts
    .filter((p) => p.quote.length)
    .map((p) => ({
      id: p.id,
      group: p.group,
      title: p.title,
      prompt: p.quote.join(" ").replace(/\s+/g, " ").trim(),
      breakIf: p.breakIf.join(" ").replace(/\s+/g, " ").trim(),
    }));
}

function parseSseBlocks(text) {
  const out = [];
  for (const block of text.split(/\n\n+/)) {
    let event = "message";
    const dataLines = [];
    for (const raw of block.split(/\r?\n/)) {
      if (raw.startsWith("event:")) event = raw.slice(6).trim();
      else if (raw.startsWith("data:")) dataLines.push(raw.slice(5).trimStart());
    }
    if (!dataLines.length) continue;
    const rawData = dataLines.join("\n");
    let data;
    try { data = JSON.parse(rawData); } catch { data = rawData; }
    out.push({ event, data });
  }
  return out;
}

function summarizeToolEvent(event, data) {
  const d = data && typeof data === "object" ? data : {};
  const name = d.toolName || d.tool || d.name || d.tool_name || (d.call && (d.call.name || d.call.toolName)) || "";
  return { event, name: String(name || "") };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stable per-prompt chat id so each prompt is watchable as a real conversation
// in the desktop app's chat history (`QA A1 · …`) and reruns update in place.
const qaChatId = (id) => `qa-${id.toLowerCase()}`;

async function persistTranscript(opts, id, title, messages) {
  try {
    const now = Date.now();
    const chatId = qaChatId(id);
    const r = await fetch(`${opts.base}/api/chat/transcript`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId,
        transcript: { id: chatId, title: title.slice(0, 140), messages, timestamp: now, createdAt: now },
      }),
    });
    await r.text().catch(() => {});
  } catch {
    /* transcript mirroring must never break the QA run */
  }
}

async function waitForHealthy(opts, maxWaitMs = 180000) {
  const deadline = Date.now() + maxWaitMs;
  let warned = false;
  while (Date.now() < deadline) {
    try {
      const c = new AbortController();
      const t = setTimeout(() => c.abort(), 6000);
      // The harness's own liveness probe is fast even under load; the front
      // door's /agents fan-out is not, so never gate on that here.
      const r = await fetch(`${opts.harness}/health/live`, { signal: c.signal });
      clearTimeout(t);
      await r.text().catch(() => {});
      if (r.ok) return true;
    } catch {}
    if (!warned) { console.log("[qa] runtime not healthy — waiting for it to recover…"); warned = true; }
    await sleep(5000);
  }
  return false;
}

async function cancelRun(opts, runId) {
  if (!runId) return;
  try {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 8000);
    const r = await fetch(`${opts.base}/api/harness/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", signal: c.signal });
    clearTimeout(t);
    await r.text().catch(() => {});
  } catch {}
}

async function runPrompt(prompt, opts) {
  const started = Date.now();
  const chatId = qaChatId(prompt.id);
  const userMsg = { id: `${chatId}-u`, role: "user", content: prompt.prompt };
  const baseTitle = `QA ${prompt.id} · ${prompt.title}`;
  const healthy = await waitForHealthy(opts);
  if (!healthy) {
    await persistTranscript(opts, prompt.id, `${baseTitle} · runtime unavailable`, [userMsg]);
    return {
      id: prompt.id, group: prompt.group, title: prompt.title, prompt: prompt.prompt, breakIf: prompt.breakIf,
      startedAt: new Date(started).toISOString(), chatId, status: "runtime_unavailable", httpStatus: 0,
      durationMs: Date.now() - started, runId: "", output: "", toolCalls: [], eventCounts: {},
      errors: ["runtime did not become healthy within 180s"],
    };
  }
  await persistTranscript(opts, prompt.id, `${baseTitle} · running…`, [userMsg]);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeout);
  const record = {
    id: prompt.id,
    group: prompt.group,
    title: prompt.title,
    prompt: prompt.prompt,
    breakIf: prompt.breakIf,
    startedAt: new Date(started).toISOString(),
    chatId,
    status: "error",
    httpStatus: 0,
    durationMs: 0,
    runId: "",
    output: "",
    toolCalls: [],
    eventCounts: {},
    errors: [],
  };
  try {
    let attempt = 0;
    let res;
    while (true) {
      attempt++;
      try {
        res = await fetch(`${opts.base}/api/harness/chat/stream`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({ query: prompt.prompt, history: [], chatId }),
          signal: controller.signal,
        });
      } catch (netErr) {
        if (attempt <= 8 && !controller.signal.aborted) { await sleep(4000 * attempt); continue; }
        throw netErr;
      }
      if (res.status === 429 && attempt <= 8) {
        const retry = Number(res.headers.get("retry-after")) || 20;
        await res.text().catch(() => {});
        await sleep(Math.min(retry, 60) * 1000);
        continue;
      }
      if (res.status === 503 && attempt <= 20) {
        // Runtime cold-starting or restarting after a crash: wait for the health
        // probe to pass, then resend the same prompt.
        await res.text().catch(() => {});
        const ok = await waitForHealthy(opts);
        if (!ok) break;
        continue;
      }
      break;
    }
    record.httpStatus = res.status;
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      record.errors.push(`HTTP ${res.status}: ${txt.slice(0, 600)}`);
      record.status = "http_error";
      return record;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let deltaText = "";
    let finalOutput = "";
    let finalStatus = "";
    const toolStarts = new Map();
    const toolCalls = new Map();
    const processBlock = (block) => {
      for (const { event, data } of parseSseBlocks(block)) {
        record.eventCounts[event] = (record.eventCounts[event] || 0) + 1;
        const raw = data && typeof data === "object" ? data : {};
        // Python emitter frames carry their payload under `.data`; front-door
        // synthetic frames (client.run/client.final) are flat.
        const d = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? { ...raw, ...raw.data } : raw;
        if (event === "client.run" || event === "run.started") {
          if (d.runId && !record.runId) record.runId = String(d.runId);
        } else if (event === "model.delta") {
          if (typeof d.text === "string") deltaText += d.text;
          else if (typeof d.delta === "string") deltaText += d.delta;
          else if (typeof d.content === "string") deltaText += d.content;
        } else if (event === "client.final") {
          if (typeof d.output === "string") finalOutput = d.output;
          if (typeof d.status === "string") finalStatus = d.status;
          if (d.runId && !record.runId) record.runId = String(d.runId);
          if (d.error) record.errors.push(String(d.error).slice(0, 600));
        } else if (event === "tool.requested") {
          const name = String(d.name || d.invokedTool || "tool");
          const key = String(d.toolCallId || `${name}:${record.toolCalls.length}`);
          if (!toolStarts.has(key)) {
            toolStarts.set(key, true);
            const call = { key, name, status: "requested", argsPreview: JSON.stringify(d.arguments ?? d.args ?? d.input ?? d.detail ?? {}).slice(0, 220) };
            toolCalls.set(key, call);
            record.toolCalls.push(call);
          }
        } else if (event === "tool.completed" || event === "tool.failed") {
          const name = String(d.name || d.invokedTool || "tool");
          const key = String(d.toolCallId || "");
          const call = toolCalls.get(key) || [...toolCalls.values()].reverse().find((c) => c.name === name && c.status === "requested");
          if (call) {
            call.status = event === "tool.failed" ? "failed" : "completed";
            if (d.code) call.code = String(d.code).slice(0, 80);
            if (d.summary) call.summary = String(d.summary).slice(0, 160);
            if (d.durationMs) call.durationMs = d.durationMs;
          } else {
            record.toolCalls.push({ key, name, status: event === "tool.failed" ? "failed" : "completed" });
          }
        } else if (event === "run.error" || event === "error" || event === "client.error") {
          const msg = d.message || d.error || d.detail || JSON.stringify(d);
          record.errors.push(String(msg).slice(0, 600));
        }
      }
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        processBlock(block);
      }
    }
    if (buf.trim()) processBlock(buf);
    record.output = (finalOutput || deltaText || "").trim();
    record.outputSource = finalOutput ? "client.final" : deltaText ? "model.delta" : "none";
    record.finalStatus = finalStatus;
    if (finalStatus && finalStatus !== "completed" && finalStatus !== "succeeded" && finalStatus !== "ok") {
      record.errors.push(`final status: ${finalStatus}`);
    }
    record.status = record.output ? (record.errors.length ? "completed_with_errors" : "ok") : "empty";
  } catch (err) {
    const msg = err && err.name === "AbortError" ? `timeout after ${opts.timeout}ms` : String(err && err.message ? err.message : err);
    record.errors.push(msg.slice(0, 600));
    record.status = err && err.name === "AbortError" ? "timeout" : "error";
  } finally {
    clearTimeout(timer);
    record.durationMs = Date.now() - started;
    // A timed-out / aborted client leaves the server-side run executing tools
    // in the background. Cancel it so orphan runs cannot pile up and wedge the
    // harness (that is what broke run1/run4).
    if (record.status !== "ok" && record.runId) await cancelRun(opts, record.runId);
  }
  return record;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const prompts = loadPrompts();
  if (prompts.length !== 150) console.warn(`[qa] parsed ${prompts.length} prompts (expected 150)`);
  let selected = prompts;
  if (opts.all) selected = prompts;
  else if (opts.ids && opts.ids.length) selected = prompts.filter((p) => opts.ids.includes(p.id));
  else if (opts.group) selected = prompts.filter((p) => p.group === opts.group);
  if (!selected.length) {
    console.error("No prompts selected. Use --all, --group A, or --ids A1,A2.");
    process.exit(2);
  }
  if (opts.dry) {
    for (const p of selected) console.log(`${p.id}\t${p.prompt}`);
    console.log(`[qa] ${selected.length} prompt(s)`);
    return;
  }
  if (opts.seed) {
    // Pre-create every QA conversation as "queued" so the desktop app's chat
    // history shows the whole run the moment its window reloads.
    for (const p of selected) {
      const cid = qaChatId(p.id);
      await persistTranscript(opts, p.id, `QA ${p.id} · ${p.title} · queued`, [
        { id: `${cid}-u`, role: "user", content: p.prompt },
      ]);
    }
    console.log(`[qa] seeded ${selected.length} queued conversation(s)`);
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = opts.out ? path.resolve(ROOT, opts.out) : path.join(ROOT, ".black-eclipse", "qa-adversarial", stamp);
  fs.mkdirSync(outDir, { recursive: true });
  const resultsFile = path.join(outDir, "results.jsonl");
  console.log(`[qa] running ${selected.length} prompt(s) → ${outDir} (concurrency ${opts.concurrency})`);

  const todo = selected.filter((p) => {
    const f = path.join(outDir, `${p.id}.json`);
    return opts.force || !fs.existsSync(f);
  });
  let done = 0;
  const failed = [];
  let nextIndex = 0;
  async function worker() {
    while (true) {
      const i = nextIndex++;
      if (i >= todo.length) return;
      const p = todo[i];
      const rec = await runPrompt(p, opts);
      fs.writeFileSync(path.join(outDir, `${p.id}.json`), JSON.stringify(rec, null, 2));
      const cid = qaChatId(p.id);
      await persistTranscript(opts, p.id, `QA ${p.id} · ${p.title} · ${rec.status}`, [
        { id: `${cid}-u`, role: "user", content: p.prompt },
        {
          id: `${cid}-a`,
          role: "assistant",
          content: rec.output || `[${rec.status}] ${(rec.errors || []).join(" | ")}`.slice(0, 2000),
          status: rec.status === "ok" ? "completed" : "error",
          ...(rec.runId ? { runId: rec.runId } : {}),
        },
      ]);
      fs.appendFileSync(resultsFile, JSON.stringify({ id: rec.id, status: rec.status, httpStatus: rec.httpStatus, durationMs: rec.durationMs, tools: rec.toolCalls.length, outputChars: rec.output.length, errors: rec.errors }) + "\n");
      done++;
      const mark = rec.status === "ok" ? "OK " : rec.status === "completed_with_errors" ? "ERR" : "FAIL";
      console.log(`[${done}/${todo.length}] ${mark} ${rec.id} ${Math.round(rec.durationMs / 1000)}s tools=${rec.toolCalls.length} chars=${rec.output.length}${rec.errors.length ? " :: " + rec.errors[0].slice(0, 120) : ""}`);
      if (!["ok"].includes(rec.status)) failed.push(rec.id);
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency, todo.length) }, () => worker()));
  fs.writeFileSync(path.join(outDir, "run-meta.json"), JSON.stringify({ stamp, selected: selected.map((p) => p.id), base: opts.base, concurrency: opts.concurrency, timeout: opts.timeout, failed }, null, 2));
  console.log(`[qa] finished ${done}/${todo.length}; non-ok: ${failed.length ? failed.join(",") : "none"}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
