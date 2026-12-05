/**
 * Front-door runner for the live case-memory A/B.
 *
 * The Python service is deliberately not allowed to read the JDdS settings
 * vault. This script is the front door: it resolves the app's configured
 * provider/model from `SystemConfig`, decrypts the stored key with the SAME
 * `decryptSecret` the app uses, and passes the result to the Python benchmark
 * through process env. The key is never printed and never written to disk.
 *
 * Usage:
 *   npx tsx scripts/case-memory-benchmark-live.ts
 *   npx tsx scripts/case-memory-benchmark-live.ts --dry-run
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { prisma } from "../src/lib/db";
import { decryptSecret, isEncryptedPayload } from "../src/lib/connectors/secrets";

const require = createRequire(import.meta.url);
const { resolvePython, pythonPathEnv, pythonDir } = require("./python-runner.js");

/** Provider id (as stored in `llm_config`) → the vault env-var identity. */
const PROVIDER_KEY_ENV: Record<string, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GEMINI_API_KEY",
  mistral: "MISTRAL_API_KEY",
  groq: "GROQ_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  opencode: "OPENCODE_API_KEY",
  "opencode-go": "OPENCODE_GO_API_KEY",
  together: "TOGETHER_API_KEY",
  perplexity: "PERPLEXITY_API_KEY",
  fireworks: "FIREWORKS_API_KEY",
  ollama: "OLLAMA_API_KEY",
  "ollama-cloud": "OLLAMA_API_KEY",
  custom: "CUSTOM_LLM_API_KEY",
};

function isLocalBaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

async function resolveSettings(): Promise<{
  provider: string;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  keySource: string;
}> {
  const row = await prisma.systemConfig.findUnique({ where: { key: "llm_config" } });
  if (!row) throw new Error("no llm_config row: configure a model in Settings › AI first");
  const cfg = JSON.parse(row.value) as {
    provider?: string;
    model?: string;
    baseUrl?: string;
    connectionId?: string;
  };
  const provider = String(cfg.provider || "").trim();
  const model = String(cfg.model || "").trim();
  if (!provider || !model || provider === "mock") {
    throw new Error(`no usable model configured (provider=${provider || "?"}, model=${model || "?"})`);
  }

  // The env var remains the authoritative override (the app's own rule).
  const keyEnv = PROVIDER_KEY_ENV[provider];
  let apiKey = keyEnv ? process.env[keyEnv] : undefined;
  let keySource = apiKey ? `env:${keyEnv}` : "none";

  if (!apiKey && keyEnv) {
    const keyRow = await prisma.systemConfig.findUnique({
      where: { key: "provider_keys_v1" },
    });
    if (keyRow) {
      try {
        const vault = JSON.parse(keyRow.value) as { keys?: Record<string, string> };
        const payload = vault.keys?.[keyEnv];
        if (payload && isEncryptedPayload(payload)) {
          apiKey = decryptSecret(payload);
          keySource = `vault:${keyEnv}`;
        }
      } catch (error) {
        throw new Error(`stored ${keyEnv} could not be decrypted: ${(error as Error).message}`);
      }
    }
  }

  if (!apiKey && !isLocalBaseUrl(cfg.baseUrl)) {
    throw new Error(
      `no credential for ${provider}: set ${keyEnv ?? "a provider key"} in Settings › AI`,
    );
  }
  return { provider, model, baseUrl: cfg.baseUrl, apiKey, keySource };
}

async function main(): Promise<number> {
  const dryRun = process.argv.includes("--dry-run");
  let settings;
  try {
    settings = await resolveSettings();
  } catch (error) {
    console.error(`[case-memory-live] ${(error as Error).message}`);
    return 2;
  }
  console.log(
    `[case-memory-live] model=${settings.provider}:${settings.model} ` +
      `base=${settings.baseUrl || "default"} key=${settings.keySource}`,
  );
  if (dryRun) return 0;

  const py = resolvePython("import langgraph, pytest, pydantic");
  if (!py) {
    console.error("[case-memory-live] no Python interpreter with the agent stack was found");
    return 2;
  }
  // The vendored interpreter ships a `python312._pth` that ignores PYTHONPATH,
  // so inject the package path explicitly (the same launcher shape as
  // scripts/test-python.js) instead of relying on `-m`.
  const launcher = [
    "import sys",
    `sys.path.insert(0, ${JSON.stringify(pythonDir)})`,
    "from harness.evaluation.case_memory_benchmark import _main",
    "sys.exit(_main())",
  ].join("; ");
  const result = spawnSync(
    py,
    ["-c", launcher, "--live"],
    {
      cwd: pythonDir,
      stdio: "inherit",
      env: {
        ...process.env,
        PYTHONPATH: pythonPathEnv(),
        ECLIPSE_SKILL_EVAL_MODEL: `${settings.provider}:${settings.model}`,
        ...(settings.apiKey ? { ECLIPSE_SKILL_EVAL_API_KEY: settings.apiKey } : {}),
        ...(settings.baseUrl ? { ECLIPSE_SKILL_EVAL_BASE_URL: settings.baseUrl } : {}),
      },
    },
  );
  return result.status ?? 1;
}

main()
  .then(async (code) => {
    await prisma.$disconnect();
    process.exit(code);
  })
  .catch(async (error) => {
    console.error(`[case-memory-live] ${(error as Error).message}`);
    await prisma.$disconnect();
    process.exit(1);
  });
