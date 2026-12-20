// ── ML & Deep Learning Stack Installer (Classical + PyTorch) ────────────────
//
// Supports installing and inspecting both optional Python ML stacks:
//   * `classical`    — scikit-learn, LightGBM, XGBoost, CatBoost, Optuna, SHAP
//                      (`python/requirements-ml.txt` + `requirements-quant-ml.txt`)
//   * `deeplearning` — PyTorch + safetensors (`python/requirements-train.txt`)
//   * `both`         — Both stacks together
//   * `core`         — Lightweight pure-NumPy baseline (no extra install)
//
// Server-only: inspects `scripts/vendor/python/Lib/site-packages`, persists the
// user's onboarding selection in `.black-eclipse/ml-stack.json`, and runs pip in
// the background when explicitly requested.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type MlStackProfile = "core" | "classical" | "deeplearning" | "both";

export interface MlStackJob {
  profile: MlStackProfile;
  phase: "idle" | "installing" | "done" | "error";
  message: string;
  startedAt: string;
  finishedAt?: string;
}

export interface MlStackStatus {
  profile: MlStackProfile;
  pythonFound: boolean;
  classical: {
    installed: boolean;
    packages: Record<string, boolean>;
  };
  deeplearning: {
    installed: boolean;
    packages: Record<string, boolean>;
  };
  job: MlStackJob | null;
}

const VALID_PROFILES: readonly MlStackProfile[] = [
  "core",
  "classical",
  "deeplearning",
  "both",
];

const CLASSICAL_PKGS = [
  "sklearn",
  "lightgbm",
  "xgboost",
  "catboost",
  "optuna",
  "shap",
] as const;

const DEEP_LEARNING_PKGS = ["torch", "safetensors"] as const;

let currentJob: MlStackJob | null = null;

export function isValidMlStackProfile(value: unknown): value is MlStackProfile {
  return (
    typeof value === "string" &&
    (VALID_PROFILES as readonly string[]).includes(value)
  );
}

function appRoot(): string {
  return process.env.BE_APP_ROOT ? path.resolve(process.env.BE_APP_ROOT) : process.cwd();
}

function vendorPython(root: string): string {
  if (process.platform === "win32") {
    return path.join(root, "scripts", "vendor", "python", "python.exe");
  }
  return path.join(root, "scripts", "vendor", "python", "bin", "python3");
}

function sitePackagesDir(root: string): string {
  if (process.platform === "win32") {
    return path.join(root, "scripts", "vendor", "python", "Lib", "site-packages");
  }
  const libDir = path.join(root, "scripts", "vendor", "python", "lib");
  try {
    const pyDir = fs.readdirSync(libDir).find((entry) => entry.startsWith("python3"));
    if (pyDir) return path.join(libDir, pyDir, "site-packages");
  } catch {
    /* fall through */
  }
  return path.join(libDir, "python3", "site-packages");
}

function prefFile(root: string): string {
  return path.join(root, ".black-eclipse", "ml-stack.json");
}

export function readMlStackProfile(root = appRoot()): MlStackProfile {
  try {
    const raw = JSON.parse(fs.readFileSync(prefFile(root), "utf8")) as {
      profile?: unknown;
    };
    if (isValidMlStackProfile(raw.profile)) return raw.profile;
  } catch {
    /* not yet chosen */
  }
  return "core";
}

export function writeMlStackProfile(profile: MlStackProfile, root = appRoot()): void {
  const file = prefFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ profile, updatedAt: new Date().toISOString() }, null, 2),
    "utf8",
  );
}

function checkPackage(spDir: string, pkg: string): boolean {
  try {
    return (
      fs.existsSync(path.join(spDir, pkg)) ||
      fs.existsSync(path.join(spDir, `${pkg}.py`))
    );
  } catch {
    return false;
  }
}

export function getMlStackStatus(root = appRoot()): MlStackStatus {
  const py = vendorPython(root);
  const sp = sitePackagesDir(root);
  const classicalPkgs: Record<string, boolean> = {};
  for (const pkg of CLASSICAL_PKGS) {
    classicalPkgs[pkg] = checkPackage(sp, pkg);
  }
  const dlPkgs: Record<string, boolean> = {};
  for (const pkg of DEEP_LEARNING_PKGS) {
    dlPkgs[pkg] = checkPackage(sp, pkg);
  }
  return {
    profile: readMlStackProfile(root),
    pythonFound: fs.existsSync(py),
    classical: {
      installed: CLASSICAL_PKGS.every((p) => classicalPkgs[p]),
      packages: classicalPkgs,
    },
    deeplearning: {
      installed: DEEP_LEARNING_PKGS.every((p) => dlPkgs[p]),
      packages: dlPkgs,
    },
    job: currentJob,
  };
}

export function requirementFilesForProfile(profile: MlStackProfile): string[] {
  const files: string[] = [];
  if (profile === "classical" || profile === "both") {
    files.push("python/requirements-ml.txt", "python/requirements-quant-ml.txt");
  }
  if (profile === "deeplearning" || profile === "both") {
    files.push("python/requirements-train.txt");
  }
  return files;
}

export function startMlStackInstall(
  profile: MlStackProfile,
  root = appRoot(),
): MlStackJob {
  writeMlStackProfile(profile, root);

  if (profile === "core") {
    currentJob = {
      profile,
      phase: "done",
      message: "Core NumPy ML baseline is ready (no extra download needed).",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
    return currentJob;
  }

  if (currentJob && currentJob.phase === "installing") {
    return currentJob;
  }

  const py = vendorPython(root);
  if (!fs.existsSync(py)) {
    currentJob = {
      profile,
      phase: "error",
      message: `Bundled Python interpreter not found at ${py}. Run setup-python first.`,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
    return currentJob;
  }

  const reqFiles = requirementFilesForProfile(profile)
    .map((rel) => path.join(root, rel))
    .filter((abs) => fs.existsSync(abs));

  if (reqFiles.length === 0) {
    currentJob = {
      profile,
      phase: "error",
      message: "No matching requirements files found for the selected ML stack.",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
    return currentJob;
  }

  const args = ["-m", "pip", "install", "--no-warn-script-location"];
  for (const file of reqFiles) {
    args.push("-r", file);
  }

  const job: MlStackJob = {
    profile,
    phase: "installing",
    message: `Installing ${profile} packages in the background…`,
    startedAt: new Date().toISOString(),
  };
  currentJob = job;

  let tail = "";
  try {
    const child = spawn(py, args, {
      cwd: root,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const capture = (chunk: Buffer) => {
      tail = (tail + chunk.toString("utf8")).slice(-600);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.on("error", (err) => {
      currentJob = {
        ...job,
        phase: "error",
        message: `Install failed to start: ${err.message}`,
        finishedAt: new Date().toISOString(),
      };
    });
    child.on("close", (code) => {
      if (code === 0) {
        currentJob = {
          ...job,
          phase: "done",
          message: `Installed ${profile} stack successfully. Restart the Python runtime to load new wheels.`,
          finishedAt: new Date().toISOString(),
        };
      } else {
        currentJob = {
          ...job,
          phase: "error",
          message: `pip exited with code ${code}: ${tail.trim() || "see logs for details"}`,
          finishedAt: new Date().toISOString(),
        };
      }
    });
  } catch (err) {
    currentJob = {
      ...job,
      phase: "error",
      message: err instanceof Error ? err.message : "Failed to launch pip install",
      finishedAt: new Date().toISOString(),
    };
  }

  return job;
}
