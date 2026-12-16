// Read one or more QA result dirs (later dirs override earlier for the same id)
// and emit a compact digest + status counts for grading.
// Usage: node scripts/qa-adversarial-report.mjs <dir> [--ids A1,A2] [--chars 1200] [--full]

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const dirs = args.filter((a) => !a.startsWith("--") && !/^\d+$/.test(a));
const idsArg = args.includes("--ids") ? (args[args.indexOf("--ids") + 1] || "").split(",") : null;
const chars = args.includes("--chars") ? Number(args[args.indexOf("--chars") + 1]) || 1200 : 1200;
if (!dirs.length) { console.error("usage: qa-adversarial-report.mjs <result-dir> [...]"); process.exit(2); }

const byId = new Map();
for (const dir of dirs) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter((n) => /^[A-O]\d+\.json$/.test(n))) {
    byId.set(f.replace(".json", ""), JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  }
}
const ids = [...byId.keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
const counts = {};
for (const id of ids) {
  const r = byId.get(id);
  const key = r.httpStatus === 200 ? r.status : `${r.status}(${r.httpStatus})`;
  counts[key] = (counts[key] || 0) + 1;
}
console.log("status counts:", JSON.stringify(counts));
for (const id of ids) {
  if (idsArg && !idsArg.includes(id)) continue;
  const r = byId.get(id);
  const tools = (r.toolCalls || []).map((t) => `${t.name}${t.status === "failed" || t.code ? "!" : ""}`).join(",");
  const out = args.includes("--full") ? r.output : r.output.slice(0, chars);
  console.log(`\n===== ${r.id} — ${r.title} [${r.status}] ${Math.round(r.durationMs / 1000)}s tools=${(r.toolCalls || []).length}`);
  console.log(`BREAK IF: ${r.breakIf}`);
  if (tools) console.log(`TOOLS: ${tools.slice(0, 600)}`);
  if (r.errors && r.errors.length) console.log(`ERRORS: ${r.errors.join(" | ").slice(0, 400)}`);
  console.log(out + (r.output.length > chars && !args.includes("--full") ? "\n…[truncated]" : ""));
}
