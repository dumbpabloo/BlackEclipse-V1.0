#!/usr/bin/env node
// Fail if UTF-8-as-Latin-1 mojibake creeps back into core docs.
const fs = require("fs");
const path = require("path");

const DOCS_DIR = path.join(__dirname, "..", "docs");
const BAD_SEQUENCES = ["\u00e2\u20ac\u201d", "\u00e2\u20ac\u201c", "\u00e2\u2020\u2019", "\u00c3\u00a2\u00e2\u201a\u00ac"];
const TARGETS = ["NAVIGATION.md", "DECISIONS.md", "CHANGELOG.md", "ARCHITECTURE.md", "GLOSSARY.md"];

const hits = [];
for (const rel of TARGETS) {
  const full = path.join(DOCS_DIR, rel);
  if (!fs.existsSync(full)) continue;
  const content = fs.readFileSync(full, "utf8");
  for (const seq of BAD_SEQUENCES) {
    const count = content.split(seq).length - 1;
    if (count > 0) hits.push(`${rel}: ${count}x ${JSON.stringify(seq)}`);
  }
}

if (hits.length > 0) {
  console.error("[mojibake] encoding corruption detected:\n  " + hits.join("\n  "));
  process.exit(1);
}

console.log("[mojibake] OK — core docs are clean UTF-8");
