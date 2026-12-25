#!/usr/bin/env node
// Enforce single-version truth across package.json, tauri.conf.json, and Cargo.toml.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const tauriVersion = JSON.parse(
  fs.readFileSync(path.join(ROOT, "desktop", "src-tauri", "tauri.conf.json"), "utf8")
).version;
const cargoRaw = fs.readFileSync(path.join(ROOT, "desktop", "src-tauri", "Cargo.toml"), "utf8");
const cargoMatch = cargoRaw.match(/^version\s*=\s*"([^"]+)"/m);
const cargoVersion = cargoMatch ? cargoMatch[1] : null;

const mismatches = [];
if (tauriVersion !== pkgVersion) {
  mismatches.push(`desktop/src-tauri/tauri.conf.json (${tauriVersion}) != package.json (${pkgVersion})`);
}
if (cargoVersion !== pkgVersion) {
  mismatches.push(`desktop/src-tauri/Cargo.toml (${cargoVersion}) != package.json (${pkgVersion})`);
}

if (mismatches.length > 0) {
  console.error("[versions] version mismatch:\n  " + mismatches.join("\n  "));
  process.exit(1);
}

console.log(`[versions] OK — all desktop manifests at ${pkgVersion}`);
