"use strict";

// `black artifacts` - list and download files from the Artifact Center.
//
// Same rule as `black run`: this is a thin client over the front door the app
// uses. It does not read the artifact store directly, so permissions, owner
// scoping and the checksum contract stay in one place.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_SERVER = process.env.BE_CLI_SERVER || "http://127.0.0.1:3100";

const EXIT = Object.freeze({
  OK: 0,
  FAILED: 1,
  REFUSED: 2,
  UNAVAILABLE: 3,
});

function parseArgs(argv) {
  const options = {
    action: "list",
    target: "",
    server: DEFAULT_SERVER,
    out: "",
    limit: 20,
    json: false,
    help: false,
  };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith("-")) {
    options.action = rest.shift();
  }
  for (let index = 0; index < rest.length; index += 1) {
    let arg = rest[index];
    let value = null;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq !== -1) {
      value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (arg === "--server" || arg === "--out" || arg === "--limit") {
      if (value === null) {
        index += 1;
        value = rest[index];
      }
      if (!value) throw new Error(`${arg} needs a value`);
      if (arg === "--server") options.server = value.replace(/\/+$/, "");
      else if (arg === "--out") options.out = path.resolve(value);
      else {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) throw new Error("--limit must be positive");
        options.limit = Math.floor(n);
      }
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
    if (!options.target) options.target = arg;
  }
  return options;
}

async function jsonRequest(fetchImpl, url, init = {}) {
  const response = await fetchImpl(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error || body.detail?.message || `HTTP ${response.status}`);
    error.status = response.status;
    error.code = body.code;
    throw error;
  }
  return body;
}

async function listArtifacts(options, fetchImpl) {
  const query = new URLSearchParams({ limit: String(options.limit) });
  const body = await jsonRequest(fetchImpl, `${options.server}/api/artifacts?${query.toString()}`);
  return Array.isArray(body.artifacts) ? body.artifacts : [];
}

async function resolveArtifact(options, fetchImpl) {
  const target = options.target.trim();
  if (!target) {
    const error = new Error("an artifact id or name is required");
    error.status = 400;
    throw error;
  }
  if (target.startsWith("art_")) {
    const body = await jsonRequest(
      fetchImpl,
      `${options.server}/api/artifacts/${encodeURIComponent(target)}`,
    );
    return body.artifact;
  }
  const query = new URLSearchParams({ q: target, limit: "50" });
  const body = await jsonRequest(fetchImpl, `${options.server}/api/artifacts?${query.toString()}`);
  const artifacts = Array.isArray(body.artifacts) ? body.artifacts : [];
  const exact = artifacts.filter((artifact) => artifact.name === target);
  const matches = exact.length ? exact : artifacts.filter((artifact) => String(artifact.name).includes(target));
  if (matches.length === 0) {
    const error = new Error(`no artifact matches ${target}`);
    error.status = 404;
    throw error;
  }
  if (matches.length > 1) {
    const names = matches.slice(0, 8).map((artifact) => `${artifact.id}  ${artifact.name}`);
    const error = new Error(`"${target}" matches more than one artifact:\n${names.join("\n")}`);
    error.status = 400;
    throw error;
  }
  return matches[0];
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function downloadArtifact(options, fetchImpl) {
  const artifact = await resolveArtifact(options, fetchImpl);
  const response = await fetchImpl(
    `${options.server}/api/artifacts/${encodeURIComponent(artifact.id)}/download`,
    { headers: { accept: "*/*" } },
  );
  if (!response.ok) {
    const error = new Error(`download failed (HTTP ${response.status})`);
    error.status = response.status;
    throw error;
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const digest = sha256(buffer);
  if (artifact.checksum && artifact.checksum !== digest) {
    const error = new Error(
      `checksum mismatch for ${artifact.name}: expected ${artifact.checksum}, got ${digest}`,
    );
    error.code = "CHECKSUM_MISMATCH";
    throw error;
  }
  const safeName = path.basename(String(artifact.name || `${artifact.id}.bin`));
  const fileName = safeName && safeName !== "." && safeName !== ".." ? safeName : `${artifact.id}.bin`;
  let destination = options.out;
  if (!destination) destination = path.resolve(fileName);
  else if (fs.existsSync(destination) && fs.statSync(destination).isDirectory()) {
    destination = path.join(destination, fileName);
  } else if (options.out.endsWith(path.sep)) {
    fs.mkdirSync(destination, { recursive: true });
    destination = path.join(destination, fileName);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, buffer);
  return { artifact, path: destination, bytes: buffer.length, sha256: digest };
}

function helpText() {
  return `Usage: black artifacts [list|get] [options]

List or download from the Artifact Center. The app's front door must be running.

  black artifacts list [--limit 20] [--json]
  black artifacts get <artifactId|name> [--out <file|dir>]

Options:
  --server <url>   Front door base URL (default ${DEFAULT_SERVER})
  --out <path>     Destination file or directory (default: the artifact name in cwd)
  --limit <n>      Rows for list (default 20)
  --json           Machine-readable output
  -h, --help       This help

Exit codes: 0 ok, 1 failed, 2 refused/invalid, 3 runtime unavailable
`;
}

async function main(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  const fetchImpl = deps.fetchImpl || fetch;
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    stderr.write(`[black] ${err.message}\n`);
    return EXIT.REFUSED;
  }
  if (options.help) {
    stdout.write(helpText());
    return EXIT.OK;
  }
  try {
    if (options.action === "list") {
      const artifacts = await listArtifacts(options, fetchImpl);
      if (options.json) {
        stdout.write(`${JSON.stringify({ artifacts })}\n`);
      } else if (artifacts.length === 0) {
        stdout.write("no artifacts\n");
      } else {
        for (const artifact of artifacts) {
          const size = Number(artifact.sizeBytes || 0);
          stdout.write(
            `${artifact.id}  ${(artifact.category || "?").padEnd(12)}  ${String(size).padStart(9)}  ${artifact.name}\n`,
          );
        }
      }
      return EXIT.OK;
    }
    if (options.action === "get") {
      const result = await downloadArtifact(options, fetchImpl);
      if (options.json) {
        stdout.write(
          `${JSON.stringify({
            id: result.artifact.id,
            name: result.artifact.name,
            path: result.path,
            bytes: result.bytes,
            sha256: result.sha256,
          })}\n`,
        );
      } else {
        stdout.write(`${result.path}\n`);
        stderr.write(
          `[black] ${result.artifact.name} (${result.bytes} bytes, sha256 ${result.sha256})\n`,
        );
      }
      return EXIT.OK;
    }
    stderr.write(`[black] unknown artifacts action "${options.action}" - try "black artifacts --help"\n`);
    return EXIT.REFUSED;
  } catch (err) {
    const status = Number(err.status || 0);
    const exit =
      err.code === "CHECKSUM_MISMATCH"
        ? EXIT.FAILED
        : status === 400 || status === 404 || status === 422
          ? EXIT.REFUSED
          : status >= 500 || status === 0
            ? EXIT.UNAVAILABLE
            : EXIT.FAILED;
    stderr.write(`[black] ${err.message}\n`);
    if (exit === EXIT.UNAVAILABLE) stderr.write('[black] is the app running? check "black status"\n');
    return exit;
  }
}

module.exports = {
  EXIT,
  DEFAULT_SERVER,
  parseArgs,
  listArtifacts,
  resolveArtifact,
  downloadArtifact,
  sha256,
  helpText,
  main,
};
