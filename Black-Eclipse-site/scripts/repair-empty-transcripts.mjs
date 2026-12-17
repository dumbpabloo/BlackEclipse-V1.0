// One-off / maintenance repair: rebuild conversation transcripts that have zero
// messages from the HarnessRun rows recorded for their session. Mirrors the
// durable self-heal now in src/lib/chat/transcript-reconcile.ts so a running
// app heals on its next summary read without waiting for a rebuild.
//
// Usage: node scripts/repair-empty-transcripts.mjs [--dry]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dry = process.argv.includes("--dry");
const dbPath = path.join(ROOT, "agent-memory.db");
const sessionsRoot = path.join(ROOT, ".black-eclipse", "sessions");
if (!fs.existsSync(dbPath)) { console.error("missing", dbPath); process.exit(1); }
const db = new DatabaseSync(dbPath, { readOnly: true });

function messagesFromRuns(runs) {
  const ordered = runs
    .filter((r) => { try { return typeof JSON.parse(r.input || "{}").query === "string" && JSON.parse(r.input || "{}").query.trim(); } catch { return false; } })
    .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  const seen = new Set();
  const idFor = (base, suffix) => { let id = `${base}${suffix}`; let n = 0; while (seen.has(id)) id = `${base}${suffix}-${++n}`; seen.add(id); return id; };
  const messages = [];
  for (const run of ordered) {
    const query = String(JSON.parse(run.input).query).trim();
    const at = Date.parse(run.createdAt) || 0;
    const started = Date.parse(run.startedAt || "");
    const finished = Date.parse(run.finishedAt || "");
    const durationMs = Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : undefined;
    messages.push({ id: idFor(at, "-u"), role: "user", content: query });
    const output = String(run.output ?? "").trim();
    if (run.status === "completed" && output) {
      messages.push({ id: idFor(at, "-a"), role: "assistant", content: output, status: "completed", runId: run.id, ...(durationMs !== undefined ? { durationMs } : {}) });
      continue;
    }
    if (["failed", "cancelled", "interrupted"].includes(run.status)) {
      let err = null; try { err = JSON.parse(run.error || "null"); } catch {}
      const reason = (err && typeof err.message === "string" && err.message.trim()) || `The run was ${run.status} before an answer was produced.`;
      messages.push({ id: idFor(at, "-a"), role: "assistant", content: "", status: "error", runId: run.id, error: { code: run.status === "failed" ? "RUN_FAILED" : "RUN_INTERRUPTED", message: reason } });
    }
  }
  return messages.slice(-400);
}

let repaired = 0;
for (const dirent of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
  if (!dirent.isDirectory()) continue;
  const file = path.join(sessionsRoot, dirent.name, "transcript.json");
  if (!fs.existsSync(file)) continue;
  let t;
  try { t = JSON.parse(fs.readFileSync(file, "utf8")); } catch { continue; }
  if (!t || Array.isArray(t.messages) && t.messages.length > 0) continue;
  const runs = db.prepare("SELECT id,status,input,output,error,createdAt,startedAt,finishedAt FROM HarnessRun WHERE sessionId = ? ORDER BY createdAt ASC LIMIT 200").all(dirent.name);
  const rebuilt = messagesFromRuns(runs);
  console.log(`${dirent.name} runs=${runs.length} rebuilt=${rebuilt.length} title="${String(t.title || "").slice(0, 50)}"`);
  if (!rebuilt.length || dry) continue;
  t.messages = rebuilt;
  t.updatedAt = Date.now();
  fs.writeFileSync(file, JSON.stringify(t), "utf8");
  repaired++;
}
db.close();
console.log(`repaired ${repaired} transcript(s)${dry ? " (dry run)" : ""}`);
