#!/usr/bin/env node
// W27: install/inspect the always-on host as a Windows startup task.
// Thin wrapper: the plan, the refusal rules and the systemd unit live in
// `python/harness/host/service.py`, so the CLI and tests share one contract.
//
//   node scripts/host-service.js --print
//   node scripts/host-service.js --install
//   node scripts/host-service.js --status
//   node scripts/host-service.js --uninstall
//   node scripts/host-service.js --print-systemd
const { spawnSync } = require("child_process");
const path = require("path");
const { root, resolvePython, pythonPathEnv } = require("./python-runner");

const py = resolvePython("import fastapi, uvicorn");
if (!py) {
  console.error("[host-service] Python agent stack is not installed. Run: npm run setup:python");
  process.exit(1);
}
const moduleName = "harness.host.service";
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
