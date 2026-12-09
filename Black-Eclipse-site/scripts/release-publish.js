#!/usr/bin/env node
/**
 * Publish a tagged release in the one order that cannot 404 users.
 *
 * The workflow builds and attaches the installers, but it never holds the
 * signing key. The manifest must therefore be signed LOCALLY and uploaded to
 * the DRAFT before the release is published — `releases/latest/download/
 * stable.json` only starts serving it once `draft:false` flips.
 *
 * This script performs the whole tail of the release:
 *
 *   1. wait for the tag workflow's draft release (and its assets)
 *   2. download the exact attached assets
 *   3. sign stable.json for win32-x64, and darwin-arm64 when a .dmg exists
 *      (private key stays on this machine; already signed platforms are merged)
 *   4. upload stable.json while the release is still a draft
 *   5. warm the manifest URL, publish, then verify the live check
 *
 * Usage (from Black-Eclipse-site/, with the offline key in place):
 *
 *   node scripts/release-publish.js --version 0.4.37
 *   node scripts/release-publish.js --version 0.4.37 --no-publish   # draft only
 *   node scripts/release-publish.js --version 0.4.37 --dry-run      # verify, sign, no upload
 *
 * The fast path assumes the release train (`.github/workflows/release-train.yml`)
 * has already built and attached the assets to a draft for this version. The
 * tag is created by that draft; this script fetches it and refuses to publish if
 * it does not point at HEAD (pass --allow-stale to override deliberately).
 *
 * This never creates a build and never pushes a branch.
 */
"use strict";

const { spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "..");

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

function gh(args, allowFailure = false) {
  const result = run("gh", args, { stdio: "pipe", allowFailure });
  return result;
}

function ghJson(args) {
  const result = gh(args);
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail(`could not parse gh ${args.join(" ")} output:\n${result.stdout || result.stderr}`);
  }
}

function sleep(ms) {
  spawnSync(process.execPath, ["-e", `setTimeout(()=>{}, ${ms})`], { stdio: "ignore" });
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const version = String(arg("version", pkg.version)).replace(/^v/, "");
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) fail(`invalid version "${version}"`);
const channel = arg("channel", "stable");
const tag = `v${version}`;
const publish = !flag("no-publish") && !flag("dry-run");
const dryRun = flag("dry-run");
const timeoutMin = Number(arg("timeout-min", "120"));

const commit = (() => {
  // The train creates the tag on the remote when it drafts the release, so a
  // fresh publish machine may not have it yet.
  run("git", ["fetch", "origin", "--tags", "--quiet"], { allowFailure: true });
  const resolved = run("git", ["rev-parse", `${tag}^{commit}`], {
    stdio: "pipe",
    allowFailure: true,
  });
  return (resolved.stdout || "").trim();
})();
if (!/^[0-9a-f]{40}$/.test(commit)) {
  fail(
    `${tag} does not resolve to a commit. Push it, or let the release train create it ` +
      `(Actions → Release train), then retry.`,
  );
}
const head = run("git", ["rev-parse", "HEAD"], { stdio: "pipe" }).stdout.trim();
if (head !== commit && !flag("allow-stale")) {
  fail(
    `${tag} points at ${commit.slice(0, 8)}, but HEAD is ${head.slice(0, 8)}. ` +
      `Publishing would ship ${commit.slice(0, 8)}. Check out that commit, bump the ` +
      `version for a new train, or pass --allow-stale deliberately.`,
  );
}

console.log(`[release-publish] ${tag} @ ${commit.slice(0, 8)} channel=${channel}`);

// 1. Wait for the workflow's draft release. A tag build creates it only after
//    the installers and the build archive are attached.
console.log("[release-publish] waiting for the draft release and its assets…");
const deadline = Date.now() + timeoutMin * 60_000;
let release = null;
while (Date.now() < deadline) {
  const view = gh(["release", "view", tag, "--json", "isDraft,assets"], true);
  if ((view.status ?? 1) === 0) {
    release = JSON.parse(view.stdout);
    if (!release.assets || release.assets.length === 0) {
      release = null;
    } else {
      break;
    }
  }
  sleep(30_000);
}
if (!release) fail(`no release assets for ${tag} after ${timeoutMin} minutes`);

const assets = release.assets.map((asset) => asset.name);
const buildName = `BlackEclipse-Build-${version}.zip`;
const setupName = assets.includes(`BlackEclipse-Setup-${version}.exe`)
  ? `BlackEclipse-Setup-${version}.exe`
  : assets.includes("BlackEclipse-Setup.exe")
    ? "BlackEclipse-Setup.exe"
    : null;
const dmgName = assets.find((name) => /^BlackEclipse-mac-arm64\.dmg$/.test(name)) || null;
if (!assets.includes(buildName)) fail(`${buildName} is not attached to ${tag}`);
if (!setupName) fail(`no Windows installer attached to ${tag}`);
console.log(
  `[release-publish] assets: ${setupName}, ${buildName}${dmgName ? `, ${dmgName}` : " (no macOS .dmg)"}`,
);

// 2. Download exactly the assets the manifest will describe (never a re-upload).
const dlDir = path.join(ROOT, ".runtime", "release-publish", tag);
fs.mkdirSync(dlDir, { recursive: true });
for (const name of [setupName, buildName, dmgName].filter(Boolean)) {
  const dest = path.join(dlDir, name);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log(`[release-publish] using cached ${name}`);
    continue;
  }
  console.log(`[release-publish] downloading ${name}…`);
  run("gh", ["release", "download", tag, "--pattern", name, "--dir", dlDir, "--clobber"]);
}

function readZipEntry(zip, entry) {
  // The release archive stores the build under `.next/`; accept both spellings.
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

const buildId = readZipEntry(path.join(dlDir, buildName), "BUILD_ID");
if (!buildId) fail(`could not read BUILD_ID from ${buildName}`);
const lockHash = crypto
  .createHash("sha256")
  .update(fs.readFileSync(path.join(ROOT, "package-lock.json")))
  .digest("hex");

const repo = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "updates.json"), "utf8")).repository;
const assetUrl = (name) => `https://github.com/${repo}/releases/download/${tag}/${name}`;

// 3. Sign locally. Sign Windows first, then merge macOS so one manifest
//    advertises both (without --merge-existing the second run replaces the map).
const out = path.join(ROOT, "release", `${channel}.json`);
const signBase = [
  "--version", version,
  "--channel", channel,
  "--commit", commit,
  "--min-supported", "0.3.0",
  "--out", out,
];
console.log("[release-publish] signing win32-x64 + build archive…");
run(process.execPath, [
  path.join(__dirname, "update-sign.js"),
  ...signBase,
  "--installer-file", path.join(dlDir, setupName),
  "--installer-url", assetUrl(setupName),
  "--installer-platform", "win32-x64",
  "--build-file", path.join(dlDir, buildName),
  "--build-url", assetUrl(buildName),
  "--build-id", buildId,
  "--build-lock-hash", lockHash,
  "--force",
]);

if (dmgName) {
  console.log("[release-publish] merging darwin-arm64 into the same manifest…");
  run(process.execPath, [
    path.join(__dirname, "update-sign.js"),
    ...signBase,
    "--installer-file", path.join(dlDir, dmgName),
    "--installer-url", assetUrl(dmgName),
    "--installer-platform", "darwin-arm64",
    "--merge-existing",
    "--force",
  ]);
} else {
  console.log("[release-publish] no macOS dmg on this release; manifest advertises Windows only.");
}

const envelope = JSON.parse(fs.readFileSync(out, "utf8"));
const payload = JSON.parse(Buffer.from(envelope.payload, "base64url").toString("utf8"));
if (payload.version !== version) fail(`signed manifest is ${payload.version}, expected ${version}`);
console.log(
  `[release-publish] signed ${out}: installers=${Object.keys(payload.installers || {}).join(",") || "none"}`,
);

if (dryRun) {
  console.log("[release-publish] dry run — signed manifest written, nothing uploaded or published.");
  process.exit(0);
}

// 4. Upload while DRAFT, then publish. This order is the invariant that keeps
//    releases/latest/download/stable.json from 404ing.
console.log("[release-publish] uploading stable.json to the draft…");
run("gh", ["release", "upload", tag, out, "--clobber"]);
if (publish) {
  console.log("[release-publish] publishing the release…");
  run("gh", ["release", "edit", tag, "--draft=false"]);
}

// 5. Warm the manifest and verify the live check sees this version.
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
