// Connect an LLM provider through the app's own atomic connect flow (probe ->
// save key to the encrypted vault -> persist active config). The key is read
// from the QA_LLM_KEY environment variable and never printed.
//
// Usage (from Black-Eclipse-site):
//   $env:QA_LLM_KEY="..."; npx tsx scripts/connect-llm.ts [providerId] [model]
import { connectProvider } from "../src/lib/agent/connection";

async function main() {
  const providerId = process.argv[2] || "opencode-go";
  const model = process.argv[3] || undefined;
  const apiKey = process.env.QA_LLM_KEY || "";
  if (!apiKey) {
    console.error("QA_LLM_KEY env var is required");
    process.exit(2);
  }
  const res = await connectProvider({ providerId, apiKey, ...(model ? { model } : {}) });
  const safe = {
    ok: res.ok,
    code: res.code,
    message: res.message,
    providerId: res.providerId,
    providerName: res.providerName,
    baseUrl: res.baseUrl,
    model: res.model,
    models: (res.models || []).slice(0, 8),
  };
  console.log(JSON.stringify(safe, null, 2));
  process.exit(res.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
