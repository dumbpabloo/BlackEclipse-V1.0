#!/usr/bin/env node
// Build the native desktop payload: the built Vite SPA (`dist-spa/`) plus the
// release `be-server` binary. No Next.js, no Node runtime is shipped.
//
// Output: `.desktop-payload/`
//   be-server(.exe)   native loopback front door + Python supervisor
//   dist-spa/         built SPA (index.html + assets)
//   python/harness/   Python agent runtime (source; no caches/local state)
//
// Run before `npm run desktop:package`. `--prune-only` verifies an existing
// payload instead of rebuilding.

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, ".desktop-payload");
const SPA = path.join(ROOT, "dist-spa");
const BIN_NAME = process.platform === "win32" ? "be-server.exe" : "be-server";
const BIN_SOURCE = path.join(ROOT, "rust", "target", "release", BIN_NAME);

function fail(message) {
  console.error(`\n[payload] ${message}\n`);
  process.exit(1);
}

function dirMB(dir) {
  let total = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) total += fs.statSync(p).size;
    }
  };
  try {
    walk(dir);
  } catch {}
  return total / (1024 * 1024);
}

function verifyPayload() {
  const bin = path.join(DIST, BIN_NAME);
  const index = path.join(DIST, "dist-spa", "index.html");
  const harnessInit = path.join(DIST, "python", "harness", "__init__.py");
  if (!fs.existsSync(bin)) fail(`payload is missing ${BIN_NAME}. Run npm run desktop:payload.`);
  if (!fs.existsSync(index)) fail("payload is missing dist-spa/index.html. Run npm run desktop:payload.");
  if (!fs.existsSync(harnessInit)) fail("payload is missing python/harness/__init__.py. Run npm run desktop:payload.");
  const leaks = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/^\.env/i.test(entry.name) || /\.(db|db-wal|db-shm)$/i.test(entry.name)) leaks.push(path.relative(DIST, p));
    }
  };
  walk(DIST);
  if (leaks.length) fail(`payload contains local configuration/data: ${leaks.join(", ")}`);
  console.log(`  payload ok: ${BIN_NAME} + dist-spa + python/harness`);
  console.log(`  size: ${dirMB(DIST).toFixed(0)} MB`);
}

if (process.argv.includes("--prune-only")) {
  verifyPayload();
  process.exit(0);
}

console.log("Building SPA (Vite) -> dist-spa/");
const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
if (!fs.existsSync(viteBin)) fail("Vite is not installed. Run npm install first.");
const vite = spawnSync(process.execPath, [viteBin, "build"], {
  cwd: ROOT,
  stdio: "inherit",
  windowsHide: true,
  env: { ...process.env, NODE_ENV: "production" },
});
if (vite.status !== 0) fail(`Vite build failed with exit ${vite.status}`);
if (!fs.existsSync(path.join(SPA, "index.html"))) fail("Vite build produced no dist-spa/index.html");

const overrideBin = process.env.BE_SERVER_BIN && fs.existsSync(process.env.BE_SERVER_BIN)
  ? path.resolve(process.env.BE_SERVER_BIN)
  : null;
if (!overrideBin) {
  console.log("\nBuilding native server (cargo build --release --bin be-server)");
  const cargo = spawnSync(
    "cargo",
    ["build", "--manifest-path", path.join("rust", "Cargo.toml"), "--release", "--bin", "be-server"],
    { cwd: ROOT, stdio: "inherit", windowsHide: true },
  );
  if (cargo.status !== 0) fail(`cargo build failed with exit ${cargo.status}`);
}
const binSource = overrideBin || BIN_SOURCE;
if (!fs.existsSync(binSource)) fail(`missing built server binary: ${path.relative(ROOT, binSource)}`);

console.log("\nAssembling .desktop-payload/");
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });
fs.cpSync(SPA, path.join(DIST, "dist-spa"), { recursive: true });
console.log("  copied dist-spa/");
const harnessSrc = path.join(ROOT, "python", "harness");
if (!fs.existsSync(path.join(harnessSrc, "__init__.py"))) {
  fail("missing python/harness/__init__.py");
}
fs.cpSync(harnessSrc, path.join(DIST, "python", "harness"), {
  recursive: true,
  filter: (s) => {
    const base = path.basename(s);
    if (base === "__pycache__" || base.endsWith(".pyc") || base.endsWith(".pyo")) return false;
    if (/^\.env/i.test(base) || /\.(db|db-wal|db-shm)$/i.test(base)) return false;
    return true;
  },
});
console.log("  copied python/harness/");
fs.copyFileSync(binSource, path.join(DIST, BIN_NAME));
try {
  fs.chmodSync(path.join(DIST, BIN_NAME), 0o755);
} catch {}
console.log(`  copied ${BIN_NAME}`);

verifyPayload();
console.log(`\nRun it with: ${BIN_NAME} (cwd=${path.relative(ROOT, DIST) || "."}, BE_SPA_DIR=dist-spa)`);
