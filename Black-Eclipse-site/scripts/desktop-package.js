#!/usr/bin/env node
// Assemble a runnable, self-contained Black Eclipse folder.
//
//   dist/BlackEclipse/
//     Black Eclipse.exe        Tauri shell
//     app/                     native payload + python + scripts
//       be-server(.exe)        native Rust front door + Python supervisor
//       dist-spa/              built Vite SPA
//       python/  scripts/  config/  skills/
//     data/                    created at first run (%LOCALAPPDATA% in a real install)
//
// Run after `npm run desktop:payload` and `npm run desktop:build`.
//
// `--link` junctions the heavy trees instead of copying them. That makes a local
// smoke test take seconds instead of minutes; a real distributable must NOT use
// it (a junction cannot be shipped).
//
// The layout is dictated by the app, not by taste: `python-runtime.ts` resolves
// `python/harness` and its `.black-eclipse` locks from `process.cwd()`, so `app/`
// must be the process root and must be writable. That is why a packaged install
// is per-user, never Program Files.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { ensureSeedDatabase } = require("./lib/seed-db");
const { scrubAppState, assertNoLocalState } = require("./lib/scrub-app-state");
const { FEATURE_PACKS, CORE_CHART_PACKAGES } = require("./lib/feature-packs");

const ROOT = path.join(__dirname, "..");
const PAYLOAD = path.join(ROOT, ".desktop-payload");
const SERVER_BIN = process.platform === "win32" ? "be-server.exe" : "be-server";
const OUT = process.env.BE_PACKAGE_OUT
  ? path.resolve(ROOT, process.env.BE_PACKAGE_OUT)
  : path.join(ROOT, "dist", "BlackEclipse");
// Packs sit beside the output so a second package (a local test build) never
// overwrites the real installer's pack directory.
const DIST_PACKS = path.join(path.dirname(OUT), "packs");
const APP = path.join(OUT, "app");
const SHELL_BIN = process.platform === "win32" ? "black-eclipse-desktop.exe" : "black-eclipse-desktop";
const SHELL = path.join(ROOT, "desktop", "src-tauri", "target", "release", SHELL_BIN);
const OUT_SHELL = process.platform === "win32" ? "Black Eclipse.exe" : "Black Eclipse";
const VENDOR_PY = path.join(ROOT, "scripts", "vendor", "python");
// Packs contain compiled wheels, so they are per target. The manifest records
// which target an archive belongs to; a downloader requests the matching one.
const TARGET = `${process.platform}-${process.arch}`;

// python-build-standalone (macOS/Linux) installs into `lib/pythonX.Y/site-packages`;
// the Windows embeddable zip uses `Lib/site-packages`. Hardcoding the Windows
// layout meant pack extraction and junk pruning silently did nothing off Windows,
// and — worse — no check noticed a packaged interpreter with no dependencies.
function sitePackagesDir(root) {
  if (process.platform === "win32") {
    return path.join(root, "scripts", "vendor", "python", "Lib", "site-packages");
  }
  const lib = path.join(root, "scripts", "vendor", "python", "lib");
  try {
    const versionDir = fs
      .readdirSync(lib)
      .find((name) => /^python3\.\d+$/.test(name));
    if (versionDir) return path.join(lib, versionDir, "site-packages");
  } catch {
    /* fall through to the pinned version */
  }
  return path.join(lib, "python3.12", "site-packages");
}

function vendoredPythonBin(root) {
  return process.platform === "win32"
    ? path.join(root, "scripts", "vendor", "python", "python.exe")
    : path.join(root, "scripts", "vendor", "python", "bin", "python3");
}

/**
 * A package that ships the interpreter but not the agent stack opens, serves
 * HTTP, and then fails every agent turn with "runtime unavailable". That is
 * exactly what the v0.4.34 macOS `.dmg` did (its site-packages held only pip),
 * because nothing between provisioning and bundling verified the result.
 *
 * This is a hard gate, not a warning: an installer that cannot run the agent
 * must never be published. `desktop-python-test.js` proves more (imports,
 * tools, SQLite); this cheap import probe catches the missing-dependency case
 * on every platform before the expensive pack/bundle steps.
 */
function verifyVendoredPython() {
  const bin = vendoredPythonBin(APP);
  if (!fs.existsSync(bin)) {
    fail(
      `the payload has no vendored Python (${path.relative(ROOT, bin)}). ` +
        `Run scripts/setup-portable-python.js (macOS/Linux) or scripts/setup-embedded-python.js (Windows) first.`
    );
  }
  const probe =
    "import fastapi, uvicorn, langgraph, langchain_openai, langchain_anthropic, pydantic, mcp, jsonschema, PIL, matplotlib, plotly, numpy, seaborn, mplfinance";
  const result = spawnSync(bin, ["-c", probe], {
    cwd: APP,
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: path.join(APP, "python"), PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (result.status !== 0) {
    const detail = `${result.stderr || result.stdout || ""}`.trim().split(/\r?\n/).slice(-6).join("\n");
    fail(
      `the vendored Python cannot import the agent stack — refusing to package.\n` +
        `  interpreter: ${bin}\n` +
        `  site-packages: ${sitePackagesDir(APP)}\n${detail ? `  ${detail.replace(/\n/g, "\n  ")}\n` : ""}` +
        `  Fix: run \`npm run setup:python\` (or scripts/setup-portable-python.js) and package again.`
    );
  }
  console.log("  verified: vendored Python imports the agent stack");
}
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

const LINK = process.argv.includes("--link");

function fail(message) {
  console.error(`\n[package] ${message}\n`);
  process.exit(1);
}

function rmTree(dir) {
  // Antivirus/file-indexer handles and deep vendored-Python paths make a plain
  // recursive delete flaky; retry, then fall back to the extended-length prefix.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      if (!fs.existsSync(dir)) return;
    } catch {}
    if (process.platform === "win32") {
      try {
        require("child_process").execFileSync(
          "cmd",
          ["/c", "rmdir", "/s", "/q", `\\\\?\\${path.resolve(dir)}`],
          { stdio: "ignore" }
        );
      } catch {}
    }
  }
  if (fs.existsSync(dir)) fail(`Could not clear ${path.relative(ROOT, dir)} (close any running Black Eclipse first).`);
}

function dirMB(dir) {
  let total = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(p).size;
        } catch {}
      }
    }
  };
  try {
    walk(dir);
  } catch {}
  return total / (1024 * 1024);
}

function copyTree(from, to, label, { excludeTop = new Set() } = {}) {
  if (!fs.existsSync(from)) {
    console.log(`  skip ${label} (missing: ${path.relative(ROOT, from)})`);
    return false;
  }
  if (LINK) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (excludeTop.size) {
      // Keep skipped names already present in `to` (e.g. the payload's
      // authoritative python/harness bundle) and link only the rest.
      fs.mkdirSync(to, { recursive: true });
      for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        if (excludeTop.has(entry.name)) continue;
        const src = path.join(from, entry.name);
        const dst = path.join(to, entry.name);
        fs.rmSync(dst, { recursive: true, force: true });
        if (entry.isDirectory()) fs.symlinkSync(src, dst, "junction");
        else if (entry.isFile()) fs.copyFileSync(src, dst);
      }
      console.log(`  link ${label}`);
      return true;
    }
    // `to` is usually a directory created a few lines above; `unlinkSync`
    // cannot remove a directory and failed silently, so the symlink below hit
    // EEXIST and local `--link` packaging could never run. `rmSync` removes the
    // empty dir (or an older junction) without touching a target's contents.
    try {
      fs.rmSync(to, { recursive: true, force: true });
    } catch {}
    fs.symlinkSync(from, to, "junction");
    console.log(`  link ${label}`);
  } else if (process.platform === "win32") {
    // Node's recursive cpSync can silently skip files whose dest path exceeds
    // MAX_PATH (vendored Python site-packages). Walk explicitly and prefix long
    // absolute paths with \\?\ so every file lands.
    const longPath = (p) => {
      const abs = path.resolve(p);
      return abs.length >= 248 && !abs.startsWith("\\\\?\\") ? `\\\\?\\${abs}` : abs;
    };
    const copyDeep = (src, dst, top = false) => {
      fs.mkdirSync(longPath(dst), { recursive: true });
      for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (top && excludeTop.has(entry.name)) continue;
        const s = path.join(src, entry.name);
        const d = path.join(dst, entry.name);
        if (entry.isDirectory()) copyDeep(s, d);
        else if (entry.isFile()) fs.copyFileSync(longPath(s), longPath(d));
      }
    };
    copyDeep(from, to, true);
    console.log(`  copy ${label}`);
  } else {
    const filter = excludeTop.size
      ? (s) => {
          const rel = path.relative(from, s);
          return !rel || !excludeTop.has(rel.split(path.sep)[0]);
        }
      : undefined;
    // Keep the vendored interpreter's relative symlinks relative; the default
    // cpSync rewrite would pin bin/python3 to this build machine's absolute path.
    fs.cpSync(from, to, { recursive: true, filter, verbatimSymlinks: true });
    console.log(`  copy ${label}`);
  }
  return true;
}

const PAYLOAD_HARNESS = path.join(PAYLOAD, "python", "harness", "__init__.py");
if (
  !fs.existsSync(path.join(PAYLOAD, SERVER_BIN)) ||
  !fs.existsSync(path.join(PAYLOAD, "dist-spa", "index.html")) ||
  !fs.existsSync(PAYLOAD_HARNESS)
) {
  fail("No complete native desktop payload. Run `npm run desktop:payload` first.");
}
if (!fs.existsSync(SHELL)) {
  fail("No shell binary. Run `npm run desktop:build` first.");
}

console.log(`Assembling ${path.relative(ROOT, OUT)}${LINK ? " (linked, local test only)" : ""}\n`);

rmTree(OUT);
rmTree(DIST_PACKS);
fs.mkdirSync(APP, { recursive: true });

// 1. The native payload: be-server binary + built Vite SPA.
copyTree(PAYLOAD, APP, "payload -> app/");

// 2. The application root the runtime resolves against. The payload already
// carries the authoritative python/harness bundle; copy the rest of the
// checkout's python/ support tree around it without overwriting harness.
copyTree(path.join(ROOT, "python"), path.join(APP, "python"), "python/ (harness from payload)", {
  excludeTop: new Set(["harness"]),
});
copyTree(path.join(ROOT, "config"), path.join(APP, "config"), "config/");
copyTree(path.join(ROOT, "skills"), path.join(APP, "skills"), "skills/");
// Copy the Python helper scripts invoked by be-server at runtime (quotes,
// fundamentals, update signature verification, alert email, cron, econ
// calendar, AIS, PSX filings, web search parsing).
const helperPyScripts = [
  "yfinance_bridge.py",
  "yfinance_fundamentals.py",
  "update_verify.py",
  "smtp_send.py",
  "cron_helper.py",
  "econ_calendar_parse.py",
  "ais_sample.py",
  "psx_announcements_parse.py",
  "search_html_parse.py",
];
fs.mkdirSync(path.join(APP, "scripts"), { recursive: true });
for (const name of helperPyScripts) {
  const src = path.join(ROOT, "scripts", name);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(APP, "scripts", name));
  }
}
console.log(`  helper scripts: copied ${helperPyScripts.length} python helpers -> app/scripts/`);
copyTree(VENDOR_PY, path.join(APP, "scripts", "vendor", "python"), "vendored python");

// 3. Those trees are copied from the working checkout, so they still carry this
// machine's runtime state: the channel encryption key, the author's own agent
// session trajectories, Python caches and any stray vault. Strip it before the
// seed is generated, so the only database in the payload is seed/jdds.db.
// (The standalone payload prunes its own tree; these app-root copies land after
// that step, so they need their own pass.)
const scrub = scrubAppState(APP);
console.log(
  `  scrub local state: ${scrub.removed.length} path(s), ${(scrub.bytes / 1024 / 1024).toFixed(1)} MB`
);

// 4. Only the scripts the bootstrap and the updater actually need — not the whole
// toolchain. `update-apply.js` is what a packaged install runs to fetch and
// verify a signed installer; without it in `app/scripts`, every in-app update
// died on ENOENT before it could even open the download.
fs.mkdirSync(path.join(APP, "scripts"), { recursive: true });
for (const file of ["db-guard.js"]) {
  const from = path.join(ROOT, "scripts", file);
  if (fs.existsSync(from)) {
    fs.copyFileSync(from, path.join(APP, "scripts", file));
    console.log(`  copy scripts/${file}`);
  }
}
copyTree(path.join(ROOT, "scripts", "lib"), path.join(APP, "scripts", "lib"), "scripts/lib");

// The updater compares the running build against the signed manifest using
// `<app>/package.json`. Next's standalone payload may rewrite or omit it, so the
// installed version must be authoritative here.
try {
  const appPkgPath = path.join(APP, "package.json");
  let appPkg = {};
  try {
    appPkg = JSON.parse(fs.readFileSync(appPkgPath, "utf8"));
  } catch {}
  appPkg.name = appPkg.name || pkg.name;
  appPkg.version = pkg.version;
  fs.writeFileSync(appPkgPath, `${JSON.stringify(appPkg, null, 2)}\n`);
  console.log(`  app/package.json version ${pkg.version}`);
} catch (err) {
  fail(`could not stamp app/package.json: ${err.message}`);
}

// 5b. Compiled Python caches are regenerable and are the deepest paths in the
// tree — they are what pushes Windows past the 260-character limit during
// install. Remove them from the payload.
function prunePycache(dir) {
  let removed = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const p = path.join(d, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === "__pycache__") {
        try {
          fs.rmSync(p, { recursive: true, force: true });
          removed += 1;
        } catch {}
        continue;
      }
      walk(p);
    }
  };
  walk(dir);
  return removed;
}

const pycache = prunePycache(path.join(APP, "scripts", "vendor", "python"));
console.log(`  pruned ${pycache} __pycache__ directories`);

// 5c. First-run seed database: schema + the shared demo journal, so a packaged
// install opens populated instead of empty. See scripts/lib/seed-db.js.
ensureSeedDatabase({ appDir: APP, rootDir: ROOT, fail });

// 5c-2. Hard gate: a leaking installer is worse than a failed build.
assertNoLocalState(APP, fail);
console.log("  verified: no local state in the payload");
verifyVendoredPython();

// 5d. Permanent junk: tests, metadata and caches that never run at runtime.
// Removing them cannot change behaviour — they are not imported.
function pruneJunk() {
  let mb = 0;
  const sizeOf = (p) => {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) return st.size;
    } catch {
      return 0;
    }
    let total = 0;
    for (const e of fs.readdirSync(p, { withFileTypes: true })) total += sizeOf(path.join(p, e.name));
    return total;
  };

  const remove = (p) => {
    if (!fs.existsSync(p)) return;
    mb += sizeOf(p) / (1024 * 1024);
    fs.rmSync(p, { recursive: true, force: true });
  };

  // Harness tests — 52 MB of pytest files that never execute in production.
  remove(path.join(APP, "python", "tests"));

  // Python package test suites and distribution metadata.
  const sitePackages = sitePackagesDir(APP);
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const p = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === "tests" || entry.name === "test") {
        remove(p);
        continue;
      }
      // NOTE: `*.dist-info` is deliberately KEPT. It costs ~7 MB, but packages
      // such as plotly call `importlib.metadata.version(__name__)` at import
      // time and fail with PackageNotFoundError when it is gone.
      walk(p);
    }
  };
  walk(sitePackages);

  console.log(`  pruned junk: ${mb.toFixed(0)} MB (tests, metadata, build-only modules)`);
}

pruneJunk();

// 5e. Optional packs. Every package here is imported lazily inside a function
// (`# noqa: PLC0415`), so the harness already runs without it. Moving them out of
// the core ships a smaller installer and lets onboarding install them later.
// `comtypes` deliberately stays in core: it is touched during the boot sweep.
// The chart engine packages also stay in core (see `lib/feature-packs.js`).
const PACKS = FEATURE_PACKS;
for (const pkg of CORE_CHART_PACKAGES) {
  if (Object.values(PACKS).some((packages) => packages.includes(pkg))) {
    fail(`core chart package "${pkg}" cannot be moved into an optional feature pack`);
  }
}

function buildPacks() {
  const sitePackages = sitePackagesDir(APP);
  const packsRoot = path.join(DIST_PACKS);
  fs.mkdirSync(packsRoot, { recursive: true });

  const manifest = [];

  for (const [name, packages] of Object.entries(PACKS)) {
    const packDir = path.join(packsRoot, name);
    const dest = path.join(packDir, "site-packages");
    fs.mkdirSync(dest, { recursive: true });

    let moved = 0;
    for (const pkg of packages) {
      const from = path.join(sitePackages, pkg);
      if (!fs.existsSync(from)) continue;
      fs.renameSync(from, path.join(dest, pkg));
      moved += 1;
    }

    if (moved === 0) {
      fs.rmSync(packDir, { recursive: true, force: true });
      continue;
    }

    const bytes = (() => {
      let total = 0;
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else total += fs.statSync(p).size;
        }
      };
      walk(packDir);
      return total;
    })();

    manifest.push({
      name,
      packages,
      bytes,
      path: `packs/${name}`,
      target: TARGET,
    });
    console.log(`  pack ${name}: ${(bytes / 1024 / 1024).toFixed(0)} MB (${packages.join(", ")})`);
  }

  fs.writeFileSync(
    path.join(packsRoot, "manifest.json"),
    JSON.stringify({ target: TARGET, packs: manifest }, null, 2)
  );
  console.log(`  pack manifest: ${manifest.length} packs for ${TARGET}`);

  // Archives for distribution. GitHub hashes and `winget` both want a file, and a
  // stub installer cannot fetch a folder. `tar -a` produces a real zip on Windows.
  const { execFileSync } = require("child_process");
  const crypto = require("crypto");
  const entries = [];

  for (const pack of manifest) {
    // Per-target archive name. All three OS builds run this script, and release
    // assets share one flat namespace: a bare `browser.zip` would be uploaded
    // three times and the last platform would win, handing a Linux wheel to a
    // Windows install. `app/config/packs.json` records this same basename.
    const zipPath = path.join(packsRoot, `${pack.name}-${TARGET}.zip`);
    try {
      fs.rmSync(zipPath, { force: true });
      execFileSync("tar", ["-a", "-cf", zipPath, "-C", path.join(packsRoot, pack.name), "."], {
        stdio: "ignore",
      });
      const sha256 = crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
      const zipBytes = fs.statSync(zipPath).size;
      entries.push({ ...pack, zip: `packs/${pack.name}-${TARGET}.zip`, zipBytes, sha256 });
      console.log(`  pack ${pack.name}-${TARGET}.zip: ${(zipBytes / 1024 / 1024).toFixed(0)} MB`);
    } catch (err) {
      console.log(`  pack ${pack.name}-${TARGET}.zip: FAILED (${err.message})`);
    }
  }

  fs.writeFileSync(
    path.join(packsRoot, "manifest.json"),
    JSON.stringify({ target: TARGET, packs: entries }, null, 2)
  );

  // The INSTALLED app needs its own copy: Settings → Data & Storage offers a
  // real Download button for anything the slim installer left out, and that
  // panel reads `config/packs.json` from the app root. Written into the payload
  // beside `updates.json` so a release and its packs always agree on version.
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const runtimeManifest = {
    schema: 1,
    version: pkgJson.version,
    repository: process.env.BE_RELEASE_REPO || "dumbpabloo/BlackEclipseAgent-V2",
    allowedHosts: ["github.com", "objects.githubusercontent.com"],
    target: TARGET,
    packs: entries.map((entry) => ({
      name: entry.name,
      packages: entry.packages,
      bytes: entry.bytes,
      // Release assets are flat on GitHub: `dist/packs/browser.zip` is published
      // as `browser.zip`. The download URL must use the basename, not the
      // repository-relative path.
      zip: path.basename(entry.zip),
      zipBytes: entry.zipBytes,
      sha256: entry.sha256,
    })),
  };
  const configDir = path.join(APP, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "packs.json"),
    JSON.stringify(runtimeManifest, null, 2)
  );
  console.log(
    `  app/config/packs.json: ${entries.length} downloadable pack(s) for ${runtimeManifest.repository}@v${pkgJson.version}`
  );
}

buildPacks();
// The slim installer must still be able to draw chat charts: assert the chart
// stack survived the pack split instead of trusting the pack table.
{
  const sitePackages = sitePackagesDir(APP);
  const missing = CORE_CHART_PACKAGES.filter((pkg) => !fs.existsSync(path.join(sitePackages, pkg)));
  if (missing.length) {
    fail(
      `core Python install is missing chart engine packages after pack split: ${missing.join(", ")}. ` +
        `Every chat chart would fail with CHART_RENDER_UNAVAILABLE.`,
    );
  }
  console.log(`  verified: core chart stack present (${CORE_CHART_PACKAGES.join(", ")})`);
}

// Runtime state written by a local test run must never ship: logs contain local
// paths, and the prefs file is per-machine.
fs.rmSync(path.join(APP, ".black-eclipse"), { recursive: true, force: true });
console.log("  cleared app/.black-eclipse (runtime state)");

// 6. Shell + runtime branding. Windows takes each process's Task Manager icon
// and display name from the executable it runs, so an unbranded install shows
// "Node.js JavaScript Runtime" and "Python" next to the app. Cosmetics only —
// the binaries behave identically. (The runtime itself was installed in step 0.)
const { brandPackagedRuntime } = require("./brand-runtime");
try {
  brandPackagedRuntime(OUT);
} catch (err) {
  // Branding only changes the Task Manager name/icon. A PE layout one of the
  // bundled executables happens to use must never abort packaging (which is
  // how a local smoke run died before the shell was even copied).
  console.warn(`  brand skipped: ${err && err.message ? err.message : err}`);
}

fs.copyFileSync(SHELL, path.join(OUT, OUT_SHELL));
try {
  fs.chmodSync(path.join(OUT, OUT_SHELL), 0o755);
} catch {}
console.log(`  copy ${OUT_SHELL}`);

console.log("\nResult:");
console.log(`  app     ${dirMB(APP).toFixed(0)} MB`);
console.log(`  total   ${dirMB(OUT).toFixed(0)} MB`);
console.log(`\nRun: "${path.join(OUT, OUT_SHELL)}"`);

if (LINK) {
  console.log("\nThis build uses junctions and cannot be shipped. Re-run without --link for a release folder.");
}
