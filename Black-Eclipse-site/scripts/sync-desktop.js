#!/usr/bin/env node
// Sync a completed build into the installed BlackEclipse app so UI, server and
// Python runtime are updated together (never partially).
//
//   npm run desktop:refresh   # build .desktop-payload/
//   npm run sync:app          # stage, verify, atomically swap into installed app
//
// Safety:
//   * refuses while the desktop app is serving on its channel ports unless --force;
//   * swaps dist-spa and be-server via temp copy + rename, keeping one backup;
//   * merges python/harness and skills without touching user data (.black-eclipse,
//     seed, config, *.db, .env);
//   * verifies every synced file's hash against the source before reporting ok.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const net = require("net");

const ROOT = path.join(__dirname, "..");
const PAYLOAD = path.join(ROOT, ".desktop-payload");
const BIN_NAME = process.platform === "win32" ? "be-server.exe" : "be-server";

function findInstalledAppDir() {
  if (process.env.BE_INSTALLED_APP_DIR) return path.resolve(process.env.BE_INSTALLED_APP_DIR);
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, "Programs", "BlackEclipse", "app");
  }
  if (process.platform === "darwin") {
    return path.join(process.env.HOME || "", "Applications", "BlackEclipse.app", "Contents", "Resources", "app");
  }
  return path.join(process.env.HOME || "", ".local", "share", "BlackEclipse", "app");
}

function fail(message) {
  console.error(`[sync:app] ${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`[sync:app] ${message}`);
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(600, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function shouldSync(srcPath) {
  const base = path.basename(srcPath);
  if (base === "__pycache__" || base.endsWith(".pyc") || base.endsWith(".pyo")) return false;
  if (/^\.env/i.test(base) || /\.(db|db-wal|db-shm)$/i.test(base)) return false;
  return true;
}

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function listFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, entry.name);
      const r = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) walk(abs, r);
      else if (entry.isFile()) out.push(r);
    }
  };
  if (fs.existsSync(dir)) walk(dir, "");
  return out;
}

function verifyTree(src, dst, label) {
  const files = listFiles(src);
  let bad = 0;
  for (const rel of files) {
    const d = path.join(dst, rel);
    if (!fs.existsSync(d) || hashFile(path.join(src, rel)) !== hashFile(d)) bad += 1;
  }
  if (bad) fail(`${label}: ${bad}/${files.length} file(s) differ after sync`);
  log(`${label}: verified ${files.length} file(s)`);
}

function swapDir(src, dst, backup, label) {
  const staging = `${dst}.staging-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.cpSync(src, staging, {
    recursive: true,
    filter: (s) => shouldSync(s),
  });
  verifyTree(src, staging, `${label} (staging)`);
  // Keep one backup of the previous working copy.
  fs.rmSync(backup, { recursive: true, force: true });
  if (fs.existsSync(dst)) fs.renameSync(dst, backup);
  try {
    fs.renameSync(staging, dst);
  } catch (err) {
    if (fs.existsSync(backup) && !fs.existsSync(dst)) fs.renameSync(backup, dst);
    fs.rmSync(staging, { recursive: true, force: true });
    fail(`${label}: swap failed: ${err.message}`);
  }
  log(`${label}: swapped (backup kept at ${path.basename(backup)})`);
}

function swapFile(src, dst, backup, label) {
  const staging = `${dst}.new-${process.pid}`;
  fs.copyFileSync(src, staging);
  if (hashFile(src) !== hashFile(staging)) {
    fs.rmSync(staging, { force: true });
    fail(`${label}: staged copy did not match source`);
  }
  fs.rmSync(backup, { force: true });
  try {
    if (fs.existsSync(dst)) fs.renameSync(dst, backup);
    fs.renameSync(staging, dst);
  } catch (err) {
    if (fs.existsSync(backup) && !fs.existsSync(dst)) fs.renameSync(backup, dst);
    fs.rmSync(staging, { force: true });
    fail(`${label}: swap failed: ${err.message}`);
  }
  log(`${label}: swapped (backup kept at ${path.basename(backup)})`);
}

function mergeTree(src, dst, label) {
  fs.cpSync(src, dst, {
    recursive: true,
    force: true,
    filter: (s) => shouldSync(s),
  });
  verifyTree(src, dst, label);
}

async function main() {
  const appDir = findInstalledAppDir();
  if (!appDir || !fs.existsSync(appDir)) {
    log("No installed BlackEclipse app directory found; nothing to sync.");
    return;
  }
  const force = process.argv.includes("--force");
  const busy = [];
  for (const port of [3100, 3101]) {
    if (await portInUse(port)) busy.push(port);
  }
  if (busy.length && !force) {
    fail(
      `desktop app is running on port ${busy.join(", ")}. Close it (or run \`black stop\`) and retry, ` +
        "or pass --force to swap files under a running app.",
    );
  }

  for (const required of [path.join(PAYLOAD, BIN_NAME), path.join(PAYLOAD, "dist-spa", "index.html"), path.join(PAYLOAD, "python", "harness", "__init__.py")]) {
    if (!fs.existsSync(required)) fail(`missing payload artifact: ${required}. Run \`npm run desktop:refresh\` first.`);
  }

  log(`syncing build into ${appDir}`);
  swapDir(path.join(PAYLOAD, "dist-spa"), path.join(appDir, "dist-spa"), path.join(appDir, "dist-spa.bak"), "dist-spa");
  swapFile(path.join(PAYLOAD, BIN_NAME), path.join(appDir, BIN_NAME), path.join(appDir, `${BIN_NAME}.previous`), BIN_NAME);
  mergeTree(path.join(PAYLOAD, "python", "harness"), path.join(appDir, "python", "harness"), "python/harness");
  if (fs.existsSync(path.join(ROOT, "skills"))) {
    mergeTree(path.join(ROOT, "skills"), path.join(appDir, "skills"), "skills");
  }
  if (fs.existsSync(path.join(ROOT, "config"))) {
    mergeTree(path.join(ROOT, "config"), path.join(appDir, "config"), "config");
  }
  const pkg = path.join(ROOT, "package.json");
  if (fs.existsSync(pkg)) fs.copyFileSync(pkg, path.join(appDir, "package.json"));
  log("done — restart the desktop app to load the new build");
}

main().catch((err) => fail(err && err.message ? err.message : String(err)));
