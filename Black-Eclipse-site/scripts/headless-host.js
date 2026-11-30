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
// The vendored Python is an embedded build that ignores PYTHONPATH, so the
// source root is inserted explicitly before running the module.
const code = [
  "import sys, runpy",
  `sys.path.insert(0, ${JSON.stringify(path.join(root, "python"))})`,
  'sys.argv = ["harness.host.headless", *sys.argv[1:]]',
  'runpy.run_module("harness.host.headless", run_name="__main__")',
].join("; ");
const result = spawnSync(py, ["-c", code, ...process.argv.slice(2)], {
  cwd: path.join(root, "python"),
  stdio: "inherit",
  env: { ...process.env, PYTHONPATH: pythonPathEnv() },
});
process.exit(result.status ?? 1);
