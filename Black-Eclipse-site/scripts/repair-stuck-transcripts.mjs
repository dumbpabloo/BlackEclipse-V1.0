// Repair conversation transcripts whose last turn never got its answer:
//   - empty transcript          -> rebuild all turns from the session's runs
//   - last message is the user  -> append the answer from a completed run
//   - last is a pending placeholder (queued/planning/tool_running/streaming/
//     awaiting_approval, empty content) -> fill/replace from the matching run
// Sessions are looked up directly in agent-memory.db, so old conversations
// outside the recent-50 run window are healed too. Also removes the QA
// "queued placeholder" conversations that were only seeded and never ran.
//
// Usage: node scripts/repair-stuck-transcripts.mjs [--dry] [--prune-qa]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dry = process.argv.includes("--dry");
const pruneQa = process.argv.includes("--prune-qa");
const db = new DatabaseSync(path.join(ROOT, "agent-memory.db"), { readOnly: true });
const sessionsRoot = path.join(ROOT, ".black-eclipse", "sessions");
const PENDING = new Set(["queued", "planning", "tool_running", "streaming", "awaiting_approval"]);

function parseInput(run) { try { return JSON.parse(run.input || "{}"); } catch { return {}; } }
function completedAnswer(runs) {
  return [...runs].filter((r) => r.status === "completed" && String(r.output || "").trim().length > 0).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))[0];
}
function latestAnswerOrError(runs) {
  return [...runs].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))[0];
}
function messagesFromRuns(runs) {
  const ordered = runs.filter((r) => typeof parseInput(r).query === "string" && parseInput(r).query.trim()).sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  const seen = new Set();
  const idFor = (base, suffix) => { let id = `${base}${suffix}`; let n = 0; while (seen.has(id)) id = `${base}${suffix}-${++n}`; seen.add(id); return id; };
  const messages = [];
  for (const run of ordered) {
    const at = Date.parse(run.createdAt) || 0;
    messages.push({ id: idFor(at, "-u"), role: "user", content: String(parseInput(run).query).trim() });
    const output = String(run.output ?? "").trim();
    if (run.status === "completed" && output) {
      messages.push({ id: idFor(at, "-a"), role: "assistant", content: output, status: "completed", runId: run.id });
    } else if (["failed", "cancelled", "interrupted"].includes(run.status)) {
      let err = null; try { err = JSON.parse(run.error || "null"); } catch {}
      messages.push({ id: idFor(at, "-a"), role: "assistant", content: "", status: "error", runId: run.id, error: { code: run.status === "failed" ? "RUN_FAILED" : "RUN_INTERRUPTED", message: (err && err.message) || `The run was ${run.status} before an answer was produced.` } });
    }
  }
  return messages;
}

let fixedEmpty = 0, filled = 0, errored = 0, pruned = 0;
const report = [];
for (const d of fs.readdirSync(sessionsRoot)) {
  const file = path.join(sessionsRoot, d, "transcript.json");
  if (!fs.existsSync(file)) continue;
  let t;
  try { t = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
  const ms = Array.isArray(t.messages) ? t.messages : [];
  const isQa = d.startsWith("qa-");
  const resultFile = path.join(ROOT, ".black-eclipse", "qa-adversarial", "run6", `${d.replace(/^qa-/, "").toUpperCase()}.json`);
  const hasResult = isQa && fs.existsSync(resultFile);
  if (isQa && ms.length <= 1 && !hasResult && /queued/.test(String(t.title || ""))) {
    // Seeded placeholder that never ran (title still says queued). The runner
    // recreates the conversation with a "running…" title when its turn starts,
    // so an in-flight run is never pruned here.
    if (pruneQa && !dry) fs.rmSync(file, { force: true });
    if (pruneQa) pruned++;
    continue;
  }
  const runs = db.prepare("SELECT id,status,input,output,error,createdAt,startedAt,finishedAt FROM HarnessRun WHERE sessionId = ? ORDER BY createdAt ASC LIMIT 200").all(d);
  if (!runs.length) continue;
  if (ms.length === 0) {
    const rebuilt = messagesFromRuns(runs);
    if (rebuilt.length && !dry) { t.messages = rebuilt; t.updatedAt = Date.now(); fs.writeFileSync(file, JSON.stringify(t)); }
    if (rebuilt.length) { fixedEmpty++; report.push(`EMPTY  ${d} "${String(t.title).slice(0, 34)}" -> ${rebuilt.length} msgs`); }
    continue;
  }
  const last = ms[ms.length - 1];
  const lastIsUser = last.role === "user";
  const isPending = last.role === "assistant" && !String(last.content || "").trim() && (last.status === undefined || PENDING.has(String(last.status)));
  if (!lastIsUser && !isPending) continue;
  const lastUser = [...ms].reverse().find((m) => m.role === "user");
  const userAt = lastUser ? Number(lastUser.id) : NaN;
  const eligible = runs.filter((r) => !Number.isFinite(userAt) || (Date.parse(r.createdAt) || 0) + 60000 >= userAt);
  const done = completedAnswer(eligible);
  let next = null;
  if (done) {
    const started = Date.parse(done.startedAt || ""); const fin = Date.parse(done.finishedAt || "");
    const dur = Number.isFinite(started) && Number.isFinite(fin) ? Math.max(0, fin - started) : undefined;
    next = { id: String((Date.parse(done.createdAt) || Date.now()) + 1), role: "assistant", content: String(done.output).trim(), status: "completed", runId: done.id, ...(dur !== undefined ? { durationMs: dur } : {}) };
  } else {
    // Honest fallback: the run that belongs to this pending turn failed/cancelled.
    const failed = latestAnswerOrError(eligible.filter((r) => ["failed", "cancelled", "interrupted"].includes(r.status)));
    if (failed && isPending) {
      let err = null; try { err = JSON.parse(failed.error || "null"); } catch {}
      next = { id: String((Date.parse(failed.createdAt) || Date.now()) + 1), role: "assistant", content: "", status: "error", runId: failed.id, error: { code: (err && err.code) || "RUN_FAILED", message: (err && err.message) || `The run was ${failed.status} before an answer was produced.` } };
    }
  }
  if (!next) continue;
  if (!dry) {
    t.messages = lastIsUser ? [...ms, next] : [...ms.slice(0, -1), next];
    t.updatedAt = Date.now();
    fs.writeFileSync(file, JSON.stringify(t));
  }
  if (next.status === "completed") { filled++; report.push(`FILLED ${d} "${String(t.title).slice(0, 34)}" += ${next.content.length} chars (run ${next.runId.slice(0, 12)})`); }
  else { errored++; report.push(`ERROR  ${d} "${String(t.title).slice(0, 34)}" -> honest error card: ${next.error.message.slice(0, 60)}`); }
}
db.close();
console.log(report.join("\n"));
console.log(`\nrepaired: empty=${fixedEmpty} filled=${filled} errored=${errored} prunedQa=${pruned}${dry ? " (dry run)" : ""}`);
