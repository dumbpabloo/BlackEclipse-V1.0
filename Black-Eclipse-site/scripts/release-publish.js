#!/usr/bin/env node
/**
 * Publish a release from artifacts that were already built.
 *
 * Two modes, one safe tail:
 *
 *   release train (default) — the latest successful `Release train` run for HEAD
 *     already holds the Windows installer, the macOS dmg and the prebuilt build
 *     archive. This script verifies that run's commit, creates the tag + draft
 *     release at that commit, uploads the assets, signs stable.json locally,
 *     uploads it while the release is a draft, publishes, warms the URL and
 *     verifies the live check. Nothing compiles.
 *
 *   existing draft (fallback) — a manual `Desktop release` dispatch already
 *     created the draft with assets; this signs and publishes it.
 *
 * The private key never leaves this machine, and the sign -> upload -> publish
 * order is enforced here instead of by memory.
 *
 * Usage (from Black-Eclipse-site/):
 *   node scripts/release-publish.js --version 0.4.38
 *   node scripts/release-publish.js --version 0.4.38 --run 48372479706
 *   node scripts/release-publish.js --version 0.4.38 --no-publish
 *   node scripts/release-publish.js --version 0.4.38 --dry-run
 *   node scripts/release-publish.js --version 0.4.38 --from-release
 *
 * The tag must point at HEAD; a published release is never republished.
 */
"use strict";

const { spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) {
    return process.argv[i + 1];
  }
  return fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

function fail(message) {
  console.error(`\n[release-publish] ${message}\n`);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || ROOT,
    encoding: "utf8",
    stdio: options.stdio || "inherit",
    env: { ...process.env, ...(options.env || {}) },
  });
  if ((result.status ?? 1) !== 0 && !options.allowFailure) {
    fail(`${command} ${args.join(" ")} failed with ${result.status}`);
  }
  return result;
}

const gh = (args, allowFailure = false) => run("gh", args, { stdio: "pipe", allowFailure });

function ghJson(args) {
  const result = gh(args);
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail(`could not parse gh ${args.join(" ")} output:\n${result.stdout || result.stderr}`);
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function walk(dir) {
  const out = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  if (fs.existsSync(dir)) visit(dir);
  return out;
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = String(arg("version", pkg.version)).replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) fail(`invalid version "${version}"`);
const channel = arg("channel", "stable");
const tag = `v${version}`;
const dryRun = flag("dry-run");
const publish = !flag("no-publish") && !dryRun;
const fromRelease = flag("from-release");
const keyPath = arg("key", ""); // optional path to the offline update signing key
const timeoutMin = Number(arg("timeout-min", "120"));
const dlDir = path.join(ROOT, ".runtime", "release-publish", tag);
fs.mkdirSync(dlDir, { recursive: true });

const repo = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "updates.json"), "utf8")).repository;
const assetUrl = (name) => `https://github.com/${repo}/releases/download/${tag}/${name}`;

// --- commit + tag -----------------------------------------------------------
run("git", ["fetch", "origin", "--tags", "--quiet"], { allowFailure: true });
const head = (run("git", ["rev-parse", "HEAD"], { stdio: "pipe" }).stdout || "").trim();
const tagProbe = run("git", ["rev-parse", `${tag}^{commit}`], { stdio: "pipe", allowFailure: true });
const tagProbeOut = (tagProbe.stdout || "").trim();
// `rev-parse` echoes an unknown revision instead of failing; only a real SHA
// means the tag exists.
const tagCommit = /^[0-9a-f]{40}$/.test(tagProbeOut) ? tagProbeOut : "";
if (!fromRelease) {
  if (tagCommit && tagCommit !== head) {
    fail(
      `${tag} already points at ${tagCommit.slice(0, 8)}, but HEAD is ${head.slice(0, 8)}. ` +
        `Bump the version for a new commit, or check out the tagged commit.`,
    );
  }
} else if (!tagCommit) {
  fail(`--from-release needs ${tag} to exist (the dispatch created it)`);
}

let exists = false;
let existingAssets = new Map();
const releaseProbe = gh(["release", "view", tag, "--json", "isDraft,assets"], true);
if ((releaseProbe.status ?? 1) === 0) {
  const existingRelease = JSON.parse(releaseProbe.stdout);
  if (!existingRelease.isDraft) {
    fail(`${tag} is already published. Bump the version instead of republishing it.`);
  }
  exists = true;
  for (const asset of existingRelease.assets || []) {
    if (asset && asset.name) existingAssets.set(asset.name, asset.size || 0);
  }
}

// --- collect the assets -----------------------------------------------------
let setupPath;
let buildPath;
let dmgPath;
let extraUploads = [];

if (!fromRelease) {
  const requestedRun = arg("run", "");
  const commit = head;
  const runId = requestedRun || findTrainRun(commit);
  const view = JSON.parse(gh(["run", "view", String(runId), "--json", "headSha,status,conclusion,databaseId"]).stdout);
  if (view.status !== "completed" || view.conclusion !== "success") {
    fail(`train run ${runId} is ${view.status}/${view.conclusion}, not a successful build`);
  }
  if (view.headSha !== commit) {
    fail(`train run ${runId} built ${view.headSha.slice(0, 8)}, but HEAD is ${commit.slice(0, 8)}`);
  }
  console.log(`[release-publish] ${tag} from train run ${runId} @ ${commit.slice(0, 8)}`);

  // The prebuilt Next build archive (`release-build`) was retired in ADR-091;
  // the train now publishes installers (win + mac) and per-target packs only.
  // Keep it optional so an older train that still carries it is handled too.
  const artifacts = [
    ["release-build", true],
    ["black-eclipse-windows", false],
    ["black-eclipse-macos", true],
  ];
  for (const [name, optional] of artifacts) {
    const dest = path.join(dlDir, name);
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
      console.log(`[release-publish] using cached ${name} artifact`);
      continue;
    }
    fs.rmSync(dest, { recursive: true, force: true });
    const result = gh(["run", "download", String(runId), "--name", name, "--dir", dest], optional);
    if ((result.status ?? 1) !== 0) {
      if (optional) console.log(`[release-publish] no ${name} artifact; continuing without it`);
      else fail(`could not download the ${name} artifact from run ${runId}`);
    }
  }

  const files = walk(dlDir);
  const byName = (re) => files.find((file) => re.test(path.basename(file)));
  buildPath = byName(new RegExp(`^BlackEclipse-Build-${version.replace(/\./g, "\\.")}\\.zip$`));
  setupPath =
    byName(new RegExp(`^BlackEclipse-Setup-${version.replace(/\./g, "\\.")}\\.exe$`)) ||
    byName(/^BlackEclipse-Setup\.exe$/);
  dmgPath = byName(/^BlackEclipse-mac-arm64\.dmg$/);
  if (!buildPath) {
    console.log("[release-publish] no BlackEclipse-Build archive in this run (retired in ADR-091); signing installers only");
  }
  if (!setupPath) fail("the run has no Windows installer");
  console.log(
    `[release-publish] assets: ${path.basename(setupPath)}, ${buildPath ? path.basename(buildPath) : "no build archive"}` +
      `${dmgPath ? `, ${path.basename(dmgPath)}` : " (no macOS dmg in this run)"}`,
  );

  // Keep the extra files the release normally carries: the versioned installer
  // twin, SHA256SUMS and the feature packs.
  const setupVersioned = byName(new RegExp(`^BlackEclipse-Setup-${version.replace(/\./g, "\\.")}(-full)?\\.exe$`));
  const setupAlias = byName(/^BlackEclipse-Setup\.exe$/);
  const sums = byName(/^SHA256SUMS\.txt$/);
  const packs = files.filter((file) => /[\\/]packs[\\/][^\\/]+$/.test(file));
  extraUploads = [setupAlias, setupVersioned, sums, ...packs].filter(Boolean);

  if (!dryRun) {
    if (!tagCommit) {
      console.log(`[release-publish] creating ${tag} at ${commit.slice(0, 8)}…`);
      run("git", ["tag", tag, commit]);
      run("git", ["push", "origin", tag]);
    }
    if (!exists) {
      const notesFile = path.join(ROOT, "docs", "releases", `${tag}.md`);
      const args = ["release", "create", tag, "--draft", "--target", commit, "--title", tag];
      if (fs.existsSync(notesFile)) args.push("--notes-file", notesFile);
      else args.push("--generate-notes");
      console.log(`[release-publish] creating the draft release ${tag}…`);
      run("gh", args);
      exists = true;
    }
    // Both the Windows and macOS artifacts carry `packs/manifest.json`; a
    // release asset is keyed by NAME, so upload one file per basename.
    // Skip any asset already attached to the draft with the exact same size
    // (the release train uploads them directly inside GitHub Actions).
    const uploads = [];
    const seenNames = new Set();
    for (const file of [setupPath, buildPath, dmgPath, ...extraUploads].filter(Boolean)) {
      const base = path.basename(file);
      if (seenNames.has(base)) continue;
      seenNames.add(base);
      const localSize = fs.statSync(file).size;
      if (existingAssets.get(base) === localSize) continue;
      uploads.push(file);
    }
    if (uploads.length > 0) {
      console.log(`[release-publish] uploading ${uploads.length} missing/changed asset(s) to the draft…`);
      run("gh", ["release", "upload", tag, ...uploads, "--clobber"]);
    } else {
      console.log("[release-publish] all assets are already attached to the draft — skipping re-upload");
    }
  }
} else {
  console.log(`[release-publish] using the existing draft ${tag}…`);
  console.log("[release-publish] waiting for the draft's assets…");
  const deadline = Date.now() + timeoutMin * 60_000;
  let release = null;
  while (Date.now() < deadline) {
    const view = gh(["release", "view", tag, "--json", "isDraft,assets"], true);
    if ((view.status ?? 1) === 0) {
      release = JSON.parse(view.stdout);
      if (release.assets && release.assets.length > 0) break;
      release = null;
    }
    sleep(20_000);
  }
  if (!release) fail(`no release assets for ${tag} after ${timeoutMin} minutes`);

  const names = release.assets.map((asset) => asset.name);
  const buildName = `BlackEclipse-Build-${version}.zip`;
  const setupName = names.includes(`BlackEclipse-Setup-${version}.exe`)
    ? `BlackEclipse-Setup-${version}.exe`
    : names.includes("BlackEclipse-Setup.exe")
      ? "BlackEclipse-Setup.exe"
      : null;
  const dmgName = names.find((name) => /^BlackEclipse-mac-arm64\.dmg$/.test(name)) || null;
  if (!names.includes(buildName)) fail(`${buildName} is not attached to ${tag}`);
  if (!setupName) fail(`no Windows installer attached to ${tag}`);

  for (const name of [setupName, buildName, dmgName].filter(Boolean)) {
    const dest = path.join(dlDir, name);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
      console.log(`[release-publish] using cached ${name}`);
      continue;
    }
    console.log(`[release-publish] downloading ${name}…`);
    run("gh", ["release", "download", tag, "--pattern", name, "--dir", dlDir, "--clobber"]);
  }
  setupPath = path.join(dlDir, setupName);
  buildPath = path.join(dlDir, buildName);
  dmgPath = dmgName ? path.join(dlDir, dmgName) : null;
}

// --- sign locally -----------------------------------------------------------
function readZipEntry(zip, entry) {
  const candidates = [
    ["tar", ["-xOf", zip, entry]],
    ["unzip", ["-p", zip, entry]],
    ["tar", ["-xOf", zip, `.next/${entry}`]],
    ["unzip", ["-p", zip, `.next/${entry}`]],
  ];
  for (const [command, args] of candidates) {
    const result = spawnSync(command, args, { encoding: "utf8" });
    if ((result.status ?? 1) === 0 && result.stdout.trim()) return result.stdout.trim();
  }
  return "";
}

const buildId = buildPath ? readZipEntry(buildPath, "BUILD_ID") : "";
if (buildPath && !buildId) fail(`could not read BUILD_ID from ${path.basename(buildPath)}`);
const lockHash = crypto
  .createHash("sha256")
  .update(fs.readFileSync(path.join(ROOT, "package-lock.json")))
  .digest("hex");
const commit = fromRelease ? tagCommit : head;

const out = path.join(ROOT, "release", `${channel}.json`);
const signBase = ["--version", version, "--channel", channel, "--commit", commit, "--min-supported", "0.3.0", "--out", out]
  .concat(keyPath ? ["--key", keyPath] : []);

console.log("[release-publish] signing win32-x64 + build archive…");
const buildSignArgs = buildPath
  ? [
      "--build-file", buildPath,
      "--build-url", assetUrl(`BlackEclipse-Build-${version}.zip`),
      "--build-id", buildId,
      "--build-lock-hash", lockHash,
    ]
  : [];
run(process.execPath, [
  path.join(__dirname, "update-sign.js"),
  ...signBase,
  "--installer-file", setupPath,
  "--installer-url", assetUrl(path.basename(setupPath)),
  "--installer-platform", "win32-x64",
  ...buildSignArgs,
  "--force",
]);

if (dmgPath) {
  console.log("[release-publish] merging darwin-arm64 into the same manifest…");
  run(process.execPath, [
    path.join(__dirname, "update-sign.js"),
    ...signBase,
    "--installer-file", dmgPath,
    "--installer-url", assetUrl("BlackEclipse-mac-arm64.dmg"),
    "--installer-platform", "darwin-arm64",
    "--merge-existing",
    "--force",
  ]);
} else {
  console.log("[release-publish] no macOS dmg; manifest advertises Windows only.");
}

const envelope = JSON.parse(fs.readFileSync(out, "utf8"));
const payload = JSON.parse(Buffer.from(envelope.payload, "base64url").toString("utf8"));
if (payload.version !== version) fail(`signed manifest is ${payload.version}, expected ${version}`);
console.log(`[release-publish] signed ${out}: installers=${Object.keys(payload.installers || {}).join(",") || "none"}`);

if (dryRun) {
  console.log("[release-publish] dry run — signed manifest written, nothing uploaded or published.");
  process.exit(0);
}

// --- upload before publish, then flip --------------------------------------
console.log("[release-publish] uploading stable.json to the draft…");
run("gh", ["release", "upload", tag, out, "--clobber"]);
if (publish) {
  console.log("[release-publish] publishing the release…");
  run("gh", ["release", "edit", tag, "--draft=false"]);
}

const manifestUrl = `https://github.com/${repo}/releases/${publish ? "latest/download" : `download/${tag}`}/stable.json`;
console.log(`[release-publish] warming ${manifestUrl}…`);
run(process.execPath, [
  "-e",
  `fetch(${JSON.stringify(`${manifestUrl}?ts=${Date.now()}`)}, { cache: "no-store" })
     .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
     .then((j) => console.log("[release-publish] live manifest ok, schema", j.schema))
     .catch((e) => { console.error("[release-publish] warm failed:", e.message); process.exit(1); });`,
]);

if (publish) {
  console.log("[release-publish] verifying with the updater…");
  const check = run(process.execPath, [path.join(__dirname, "update.js"), "--check"], {
    stdio: "pipe",
    allowFailure: true,
  });
  const text = `${check.stdout || ""}${check.stderr || ""}`;
  process.stdout.write(text);
  if (!text.includes(`v${version}`)) fail(`update check does not report v${version}`);
  console.log(`\n[release-publish] ${tag} is live and the signed manifest is serving.`);
} else {
  console.log(`\n[release-publish] ${tag} is a draft with a signed manifest; publish it when ready.`);
}

function findTrainRun(commit) {
  console.log("[release-publish] waiting for the release train to finish HEAD…");
  const deadline = Date.now() + timeoutMin * 60_000;
  while (Date.now() < deadline) {
    const runs = JSON.parse(
      gh([
        "run", "list", "--workflow", "release-train.yml", "--branch", "main", "--limit", "20",
        "--json", "databaseId,headSha,status,conclusion,createdAt",
      ]).stdout,
    );
    const mine = runs
      .filter((item) => item.headSha === commit)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    if (mine.length > 0) {
      const latest = mine[0];
      if (latest.status === "completed") {
        if (latest.conclusion === "success") return latest.databaseId;
        fail(`the release train for ${commit.slice(0, 8)} finished ${latest.conclusion}`);
      }
      console.log(`[release-publish] train ${latest.databaseId} is ${latest.status}…`);
    } else {
      console.log("[release-publish] no train run for this commit yet…");
    }
    sleep(20_000);
  }
  fail(`no successful release train for ${commit.slice(0, 8)} within ${timeoutMin} minutes`);
}
