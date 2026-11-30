#!/usr/bin/env node
// W18: start the OPT-IN headless runtime with the vendor Python and the right
// PYTHONPATH. This does not create a second runtime: it launches
// `harness.main:app` (automation + channel gateway included) on loopback by
// default. Refuses to start unless HARNESS_HEADLESS=1.
const { spawnSync } = require("child_process");
const path = require("path");
const { root, pythonDir, resolvePython, pythonPathEnv } = require("./python-runner");

const py = resolvePython("import fastapi, uvicorn");
if (!py) {
  console.error("[headless] Python agent stack is not installed. Run: npm run setup:python");
  process.exit(1);
}
const args = ["-m", "harness.host.headless", ...process.argv.slice(2)];
const result = spawnSync(py, args, {
  cwd: path.join(root, "python"),
  stdio: "inherit",
  env: pythonPathEnv(),
});
process.exit(result.status ?? 1);
