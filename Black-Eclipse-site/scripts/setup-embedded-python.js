#!/usr/bin/env node
// Downloads and installs an embedded (portable) Python into the repo so the
// yfinance/scrapling bridges work for new users WITHOUT requiring a system
// Python install. Uses the official Windows "embeddable" zip + get-pip.
//
//   node scripts/setup-embedded-python.js   → install into scripts/vendor/python
//   node scripts/setup-embedded-python.js --check → exit 0 if usable, 1 if not
//
// Only runs on Windows (the embed zip is Windows-specific). On macOS/Linux it
// falls back to the system python3 (no vendoring needed).

const { execSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const https = require("https");

const VERSION = "3.12.8";
const EMBED_URL = `https://www.python.org/ftp/python/${VERSION}/python-${VERSION}-embed-amd64.zip`;
const GET_PIP_URL = "https://bootstrap.pypa.io/get-pip.py";
const VENDOR_DIR = path.join(__dirname, "vendor", "python");
const PYTHON_EXE = path.join(VENDOR_DIR, "python.exe");
const MARKER = path.join(VENDOR_DIR, ".ready");
const MAX_REDIRECTS = 5;

const log = (m) => console.log(`[py] ${m}`);

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function verifyChecksum(filePath, expectedHex, label) {
  const actual = sha256File(filePath);
  if (!expectedHex) {
    return actual;
  }
  const normalized = expectedHex.trim().toLowerCase();
  if (actual !== normalized) {
    try { fs.unlinkSync(filePath); } catch { /* ignore */ }
    throw new Error(`SHA-256 mismatch for ${label}: expected ${normalized}, got ${actual}`);
  }
  log(`verified SHA-256 for ${label} (${actual.slice(0, 12)}...)`);
  return actual;
}

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      reject(new Error(`Refusing non-HTTPS download URL: ${url}`));
      return;
    }
    const req = https.get(parsed, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects >= MAX_REDIRECTS) {
          reject(new Error(`Too many redirects while downloading ${url}`));
          return;
        }
        const nextUrl = new URL(res.headers.location, parsed).toString();
        download(nextUrl, dest, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on("finish", () => file.close(() => resolve(dest)));
      file.on("error", (err) => {
        file.close();
        try { fs.unlinkSync(dest); } catch { /* ignore */ }
        reject(err);
      });
    });
    req.on("error", (err) => {
      try { fs.unlinkSync(dest); } catch { /* ignore */ }
      reject(err);
    });
  });
}

function run(cmd, opts = {}) {
  return execSync(cmd, { stdio: opts.stdio ?? "pipe", timeout: opts.timeout ?? 300000, ...opts });
}

function ready() {
  return fs.existsSync(PYTHON_EXE) && fs.existsSync(MARKER);
}

async function install() {
  if (process.platform !== "win32") {
    log("non-Windows — rely on system python3, nothing to vendor");
    return;
  }
  if (ready()) {
    log(`embedded Python already installed at ${VENDOR_DIR}`);
    return;
  }
  log(`downloading embedded Python ${VERSION}...`);
  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  const zip = path.join(VENDOR_DIR, "embed.zip");
  await download(EMBED_URL, zip);
  const expectedEmbedSha = process.env.BE_PYTHON_EMBED_SHA256 || "";
  if (expectedEmbedSha) {
    verifyChecksum(zip, expectedEmbedSha, path.basename(EMBED_URL));
  } else {
    // Verify against the official SPDX sidecar published alongside the zip.
    const spdxPath = path.join(VENDOR_DIR, "embed.spdx.json");
    try {
      await download(`${EMBED_URL}.spdx.json`, spdxPath);
      const spdx = JSON.parse(fs.readFileSync(spdxPath, "utf8"));
      const pkg = (spdx.packages || []).find((p) =>
        (p.downloadLocation || "").includes(`python-${VERSION}-embed-amd64.zip`)
      );
      const checksum = ((pkg && pkg.checksums) || []).find(
        (c) => String(c.algorithm || "").toUpperCase() === "SHA256"
      );
      if (checksum && checksum.checksumValue) {
        verifyChecksum(zip, checksum.checksumValue, path.basename(EMBED_URL));
      } else {
        throw new Error("Official SPDX metadata did not contain a SHA256 checksum");
      }
    } finally {
      try { fs.unlinkSync(spdxPath); } catch { /* ignore */ }
    }
  }

  log("extracting...");
  // tar (libarchive, ships with Windows 10+ / macOS / Linux) extracts the zip.
  try {
    run(`tar -xf "${zip}" -C "${VENDOR_DIR}"`);
  } catch {
    // Fallback: PowerShell Expand-Archive.
    run(`powershell -NoProfile -Command "Expand-Archive -Force -Path '${zip}' -DestinationPath '${VENDOR_DIR}'"`);
  }
  fs.unlinkSync(zip);

  // Enable site-packages so pip-installed packages (yfinance, scrapling) load.
  const pthFiles = fs.readdirSync(VENDOR_DIR).filter((f) => f.endsWith("._pth"));
  if (pthFiles.length === 0) {
    throw new Error(`No ._pth file found after extraction in ${VENDOR_DIR}`);
  }
  const pthFile = path.join(VENDOR_DIR, pthFiles[0]);
  let contents = fs.readFileSync(pthFile, "utf8");
  if (!/^\s*import site/m.test(contents)) {
    contents = contents.replace(/^#import site/m, "import site");
    fs.writeFileSync(pthFile, contents);
  }

  log("bootstrapping pip...");
  const pipScript = path.join(VENDOR_DIR, "get-pip.py");
  await download(GET_PIP_URL, pipScript);
  run(`"${PYTHON_EXE}" "${pipScript}" --no-warn-script-location`, { stdio: "inherit" });
  fs.unlinkSync(pipScript);

  log("installing yfinance (live prices)...");
  run(`"${PYTHON_EXE}" -m pip install --disable-pip-version-check --quiet yfinance`, { stdio: "inherit" });

  // The SANDBOX runs in THIS interpreter, so the numerical stack it needs must
  // be installed here — not only in the harness process. Without numpy/pandas
  // an `analysis_run` program cannot compute, and without matplotlib a figure
  // recipe cannot draw.
  const analysisReq = path.join(path.dirname(VENDOR_DIR), "..", "..", "python", "analysis-requirements.txt");
  if (fs.existsSync(analysisReq)) {
    log("installing the analysis and chart stack (numpy, pandas, matplotlib, plotly)...");
    run(`"${PYTHON_EXE}" -m pip install --disable-pip-version-check --quiet -r "${analysisReq}"`, {
      stdio: "inherit",
    });
  }

  fs.writeFileSync(MARKER, `${VERSION}\n${new Date().toISOString()}\n`);
  log(`embedded Python ready at ${VENDOR_DIR}`);
}

(async () => {
  if (process.argv.includes("--check")) {
    process.exit(ready() ? 0 : 1);
  }
  try {
    await install();
  } catch (err) {
    console.error(`[py] failed: ${err.message || err}`);
    process.exit(1);
  }
})();
