#!/usr/bin/env node
// W27: backup / verify / restore the always-on host's SQLite state.
// Thin wrapper over `python/harness/host/backup.py` (online SQLite backup +
// SHA-256 manifest). Restores go into a directory the caller names, never over a
// live database in place.
//
//   node scripts/host-backup.js create --out D:\eclipse-backups\2026-11-30
//   node scripts/host-backup.js verify --from D:\eclipse-backups\2026-11-30
//   node scripts/host-backup.js restore --from ... --to D:\restore-here --force
const { spawnSync } = require("child_process");
const path = require("path");
const { root, resolvePython, pythonPathEnv } = require("./python-runner");

const py = resolvePython("import fastapi, uvicorn");
if (!py) {
  console.error("[host-backup] Python agent stack is not installed. Run: npm run setup:python");
  process.exit(1);
}
const moduleName = "harness.host.backup";
// The vendored Python is an embedded build that ignores PYTHONPATH, so the
// source root is inserted explicitly before running the module.
const code = [
  "import sys",
  `sys.path.insert(0, ${JSON.stringify(path.join(root, "python"))})`,
  `from ${moduleName} import main`,
  "raise SystemExit(main(sys.argv[1:]))",
].join("; ");
const result = spawnSync(py, ["-c", code, ...process.argv.slice(2)], {
  cwd: path.join(root, "python"),
  stdio: "inherit",
  env: { ...process.env, PYTHONPATH: pythonPathEnv() },
});
process.exit(result.status ?? 1);
