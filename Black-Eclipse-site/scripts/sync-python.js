#!/usr/bin/env node
// Sync `python/harness/` from this checkout into the installed BlackEclipse
// desktop app directory so Python runtime updates never go stale.
//
// Safe by design:
//   * Never touches user data (*.db, .env, .black-eclipse/).
//   * Skips __pycache__ and *.pyc.
//   * Supports BE_INSTALLED_APP_DIR override; exits 0 quietly if no installed
//     app directory exists (e.g. CI or fresh clone).

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "python", "harness");

function findInstalledAppDir() {
  if (process.env.BE_INSTALLED_APP_DIR) {
    return path.resolve(process.env.BE_INSTALLED_APP_DIR);
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, "Programs", "BlackEclipse", "app");
  }
  return null;
}

function shouldCopy(srcPath) {
  const base = path.basename(srcPath);
  if (base === "__pycache__" || base.endsWith(".pyc") || base.endsWith(".pyo")) return false;
  if (/^\.env/i.test(base) || /\.(db|db-wal|db-shm)$/i.test(base)) return false;
  return true;
}

function main() {
  const appDir = findInstalledAppDir();
  if (!appDir || !fs.existsSync(appDir)) {
    console.log("[sync-python] No installed BlackEclipse app directory found; skipping.");
    return;
  }
  const dest = path.join(appDir, "python", "harness");
  if (!fs.existsSync(SRC)) {
    console.error(`[sync-python] Source not found: ${SRC}`);
    process.exit(1);
  }
  let copied = 0;
  try {
    fs.cpSync(SRC, dest, {
      recursive: true,
      force: true,
      filter: (s) => {
        const keep = shouldCopy(s);
        if (keep && fs.statSync(s).isFile()) copied += 1;
        return keep;
      },
    });
  } catch (err) {
    console.error(
      `[sync-python] Failed to sync into ${dest}. Close BlackEclipse and retry.\n  ${err.message}`,
    );
    process.exit(1);
  }
  console.log(`[sync-python] Synced ${copied} file(s) -> ${dest}`);
}

main();
