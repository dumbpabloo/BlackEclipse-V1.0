import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getMlStackStatus,
  isValidMlStackProfile,
  readMlStackProfile,
  requirementFilesForProfile,
  writeMlStackProfile,
} from "./ml-stack";

describe("ml-stack setup helper", () => {
  it("validates profiles honestly", () => {
    expect(isValidMlStackProfile("core")).toBe(true);
    expect(isValidMlStackProfile("classical")).toBe(true);
    expect(isValidMlStackProfile("deeplearning")).toBe(true);
    expect(isValidMlStackProfile("both")).toBe(true);
    expect(isValidMlStackProfile("tensorflow")).toBe(false);
    expect(isValidMlStackProfile(null)).toBe(false);
  });

  it("maps profiles to the right requirements files", () => {
    expect(requirementFilesForProfile("core")).toEqual([]);
    expect(requirementFilesForProfile("classical")).toEqual([
      "python/requirements-ml.txt",
      "python/requirements-quant-ml.txt",
    ]);
    expect(requirementFilesForProfile("deeplearning")).toEqual([
      "python/requirements-train.txt",
    ]);
    expect(requirementFilesForProfile("both")).toEqual([
      "python/requirements-ml.txt",
      "python/requirements-quant-ml.txt",
      "python/requirements-train.txt",
    ]);
  });

  it("persists profile choice and reports real package presence", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "be-ml-stack-"));
    try {
      expect(readMlStackProfile(tmp)).toBe("core");
      writeMlStackProfile("both", tmp);
      expect(readMlStackProfile(tmp)).toBe("both");
      const status = getMlStackStatus(tmp);
      expect(status.profile).toBe("both");
      expect(status.classical.installed).toBe(false);
      expect(status.deeplearning.installed).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
