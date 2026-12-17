// Resident QA supervisor (QA postmortem O13).
//
// The runner dies when its parent shell / the desktop server / the OpenCode
// session restarts. This supervisor keeps the queue moving: it launches the
// runner for the pending ids, and after every exit recomputes what is still
// missing or infra-failed (empty / runtime_unavailable / completed_with_errors
// — NOT a real `timeout`, which is a verdict) and re-runs only those, up to
// --rounds. Start it detached so it survives session restarts:
//
//   Start-Process node -ArgumentList "scripts/qa-adversarial-supervise.mjs","--ids","G10,J7,...","--out",".black-eclipse/qa-adversarial/run6" -WindowStyle Hidden
//
// Usage: node scripts/qa-adversarial-supervise.mjs (--all | --ids A1,B2) [--out dir]
//          [--concurrency 4] [--timeout 900000] [--retries 2] [--rounds 4] [--runner-timeout 7200000]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = path.join(ROOT, "docs", "qa-adversarial-prompts.md");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const has = (name) => process.argv.includes(`--${name}`);
const ALL = "ABCDEFGHIJKLMNO".split("").flatMap((g) => Array.from({ length: 10 }, (_, i) => `${g}${i + 1}`));
const outDir = arg("out", ".black-eclipse/qa-adversarial/run6");
const absOut = path.isAbsolute(outDir) ? outDir : path.join(ROOT, outDir);
const concurrency = arg("concurrency", "4");
const timeout = arg("timeout", "900000");
const retries = arg("retries", "2");
const rounds = Math.max(1, Number(arg("rounds", "4")) || 4);
let ids = has("all") ? ALL : String(arg("ids", "")).split(",").map((s) => s.trim()).filter(Boolean);
if (!ids.length && fs.existsSync(DOC)) {
  const lines = fs.readFileSync(DOC, "utf8").split(/\r?\n/);
  ids = lines.map((l) => l.match(/^\*\*([A-O]\d+)\./)).filter(Boolean).map((m) => m[1]);
}
if (!ids.length) { console.error("supervisor: no ids"); process.exit(2); }

const INFRA_STATUSES = new Set(["empty", "error", "runtime_unavailable", "completed_with_errors", "http_error"]);
function pending(list) {
  return list.filter((id) => {
    const f = path.join(absOut, `${id}.json`);
    if (!fs.existsSync(f)) return true;
    try {
      const rec = JSON.parse(fs.readFileSync(f, "utf8"));
      return INFRA_STATUSES.has(rec.status);
    } catch {
      return true;
    }
  });
}

const forceFirst = has("force");
console.log(`[qa-supervise] ${ids.length} id(s), out=${absOut}${forceFirst ? " (force round 1)" : ""}`);
for (let round = 1; round <= rounds; round++) {
  // With --force the first round retests every listed id (e.g. previously
  // timed-out prompts); later rounds only re-run infra failures / missing records.
  const todo = round === 1 && forceFirst ? ids : pending(ids);
  if (!todo.length) { console.log(`[qa-supervise] round ${round}: nothing pending — done`); process.exit(0); }
  console.log(`[qa-supervise] round ${round}/${rounds}: running ${todo.length} pending id(s)`);
  const res = spawnSync(
    process.execPath,
    [
      path.join(ROOT, "scripts", "qa-adversarial-run.mjs"),
      "--ids", todo.join(","), "--force",
      "--concurrency", String(concurrency), "--timeout", String(timeout),
      "--retries", String(retries), "--out", absOut,
    ],
    { cwd: ROOT, stdio: "inherit", env: process.env },
  );
  const left = pending(ids);
  console.log(`[qa-supervise] round ${round}: runner exited (${res.status}); still pending ${left.length}: ${left.join(",") || "-"}`);
  if (!left.length) { console.log("[qa-supervise] all requested ids have a verdict record"); process.exit(0); }
}
console.log(`[qa-supervise] stopped after ${rounds} rounds; pending: ${pending(ids).join(",")}`);
process.exit(1);
