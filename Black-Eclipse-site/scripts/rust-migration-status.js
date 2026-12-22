#!/usr/bin/env node
// Rust/Next migration burn-down report.
//
// Reads the single source of truth `rust/route-parity.json` (used by be-proxy)
// plus the native Rust route declarations under `rust/crates/*/src`, then
// compares them with every Next.js API route under `src/app/api/**/route.ts`.
// This is the retirement gate: it tells us exactly how many API routes are
// already served without Node/Next, and which groups still fall back.

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const API_ROOT = path.join(ROOT, "src", "app", "api");
const RUST_ROOT = path.join(ROOT, "rust");
const PARITY_FILE = path.join(RUST_ROOT, "route-parity.json");

function readParity() {
  return JSON.parse(fs.readFileSync(PARITY_FILE, "utf8"));
}

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function nextRoutePattern(file) {
  const rel = path.relative(API_ROOT, file).replace(/\\/g, "/");
  const parts = rel.split("/");
  parts.pop(); // route.ts
  const urlParts = [];
  let catchAll = false;
  for (const raw of parts) {
    if (/^\[\[\.\.\..+\]\]$/.test(raw) || /^\[\.\.\..+\]$/.test(raw)) {
      catchAll = true;
      break;
    }
    if (/^\[.+\]$/.test(raw)) urlParts.push("[*]");
    else urlParts.push(raw);
  }
  return { pattern: `/api/${urlParts.join("/")}`, catchAll, group: parts[0] };
}

function rustNativePatterns() {
  const files = walk(RUST_ROOT).filter(
    (f) =>
      f.endsWith(".rs") &&
      f.includes(`${path.sep}crates${path.sep}`) &&
      !f.includes(`${path.sep}target${path.sep}`),
  );
  const patterns = new Set();
  const routeRe = /\.route\(\s*"([^"]+)"/g;
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    let m;
    while ((m = routeRe.exec(text))) {
      if (m[1].startsWith("/api/")) patterns.add(m[1]);
    }
  }
  return [...patterns];
}

function rustPatternToRegex(pattern) {
  const escaped = pattern
    .split("/")
    .map((seg) => {
      if (/^\{.+\}$/.test(seg)) return "[^/]+";
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return new RegExp(`^${escaped}/?$`);
}

function matchesRule(rule, pattern, catchAll) {
  const matchesPath = (p) => {
    if (p.includes("*")) {
      const a = p.split("/");
      const b = pattern.split("/");
      return a.length === b.length && a.every((seg, i) => seg === "*" || seg === b[i]);
    }
    if (p.endsWith("/*")) {
      const base = p.slice(0, -2);
      return pattern === base || pattern.startsWith(`${base}/`);
    }
    return pattern === p;
  };
  const excluded = (rule.exclude || []).some(matchesPath);
  if (excluded) return false;
  const prefix = rule.prefix;
  if (catchAll) return pattern === prefix || pattern.startsWith(`${prefix}/`);
  return pattern === prefix || pattern.startsWith(`${prefix}/`);
}

function main() {
  const parity = readParity();
  const rules = parity.python || [];
  const native = rustNativePatterns();
  const nativeRegex = native.map((p) => ({ pattern: p, regex: rustPatternToRegex(p) }));

  const files = walk(API_ROOT).filter(
    (f) =>
      (f.endsWith(`${path.sep}route.ts`) || f.endsWith("/route.ts")) &&
      // Transitional compatibility catch-all that replays these parity rules
      // while the Next server still runs; not a route to port.
      !f.endsWith(`${path.sep}api${path.sep}[...path]${path.sep}route.ts`),
  );
  const routes = files.map((file) => {
    const parsed = nextRoutePattern(file);
    return { ...parsed, file: path.relative(ROOT, file).replace(/\\/g, "/") };
  });

  const byGroup = new Map();
  const uncovered = [];
  const coveredRoutes = [];
  const coveredFiles = [];
  let covered = 0;

  for (const route of routes) {
    let status = null;
    if (rules.some((r) => matchesRule(r, route.pattern, route.catchAll))) {
      status = "python-proxy";
    } else if (!route.catchAll && nativeRegex.some((r) => r.regex.test(route.pattern))) {
      status = "rust-native";
    } else if (route.catchAll) {
      // A catch-all is covered by native routes only when a native route has the
      // same prefix (the catch-all would otherwise claim unknown subpaths).
      status = null;
    }
    const group = byGroup.get(route.group) || { total: 0, rus: 0 };
    group.total += 1;
    if (status) {
      covered += 1;
      coveredRoutes.push(route.pattern + (route.catchAll ? "/*" : ""));
      coveredFiles.push(route.file);
      group.rus += 1;
    } else {
      uncovered.push(route.pattern + (route.catchAll ? "/*" : ""));
    }
    byGroup.set(route.group, group);
  }

  const total = routes.length;
  const pct = total ? ((covered / total) * 100).toFixed(1) : "0.0";
  console.log(
    `Rust/Next API parity: ${covered}/${total} routes covered (${pct}%) — ` +
      `${native.length} native Rust patterns, ${rules.length} Python proxy rules.`,
  );
  console.log("\nTop groups still on Next.js:");
  const remaining = [...byGroup.entries()]
    .map(([name, g]) => ({ name, left: g.total - g.rus, total: g.total }))
    .filter((g) => g.left > 0)
    .sort((a, b) => b.left - a.left)
    .slice(0, 25);
  for (const g of remaining) {
    console.log(`  ${String(g.left).padStart(3)} / ${String(g.total).padEnd(3)}  ${g.name}`);
  }
  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify(
        { total, covered, pct: Number(pct), nativePatterns: native, rules: rules.length, remaining, uncovered, coveredRoutes, coveredFiles },
        null,
        2,
      ),
    );
  }
}

main();
