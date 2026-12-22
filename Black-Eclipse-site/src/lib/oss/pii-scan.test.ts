import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCANNER = path.resolve(__dirname, "../../../scripts/scan-secrets.js");

function makeStagedRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "be-pii-scan-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
    execFileSync("git", ["add", rel], { cwd: dir });
  }
  return dir;
}

function scanStaged(dir: string) {
  return spawnSync(process.execPath, [SCANNER, "--staged"], {
    cwd: dir,
    encoding: "utf8",
  });
}

describe("scan-secrets personal-information gate", () => {
  it("blocks a staged absolute Windows home path", () => {
    // Built from parts so this test file does not itself trip the scanner.
    const sample = "see " + ["C:", "Users", "Realer", "secret.txt"].join("\\");
    const dir = makeStagedRepo({ "notes.md": sample });
    try {
      const res = scanStaged(dir);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("personal home path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks a staged personal consumer email", () => {
    const sample = "mail " + "someone.real" + "@" + "gmail.com";
    const dir = makeStagedRepo({ "notes.md": sample });
    try {
      const res = scanStaged(dir);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("personal email address");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows neutral placeholders and ordinary content", () => {
    const dir = makeStagedRepo({
      "notes.md": "placeholder path C:/Users/user/project and C:/Users/<name>/x",
    });
    try {
      const res = scanStaged(dir);
      expect(res.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks tracked local-only folders", () => {
    const dir = makeStagedRepo({ "design-preview/scratch.md": "hello" });
    try {
      const res = scanStaged(dir);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("local-only folder");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
