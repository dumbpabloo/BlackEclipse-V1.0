// ── Provider API-key vault ───────────────────────────────────────────────────
// A single, honest registry of every credential BlackEclipse can accept, plus
// encrypted at-rest storage for the ones an operator pastes in the UI.
//
// WHY A VAULT AND NOT JUST `process.env`:
// Environment variables are the right mechanism for a deployment, but they are
// useless to someone running a zero-config local install — they would have to
// edit a file and restart. This lets the same key be entered in Settings,
// stored encrypted in JDDS, and used immediately, while keeping the env var as
// the authoritative override (a real deployment's env always wins).
//
// HONESTY RULES (these are the whole point of the module):
//   1. A stored key is never returned to the browser — only `hasKey: boolean`.
//   2. "Configured" is derived from the real resolution order, never guessed.
//   3. A key that is stored but not yet applied on this process is reported as
//      stored-but-inactive, not as working.
//   4. Encryption is the existing AES-256-GCM path (`connectors/secrets`); keys
//      are never written to `SystemConfig` in plaintext.
//
// `applyStoredKeysToEnv()` copies stored keys into `process.env` (without
// clobbering real env vars) so every existing consumer — which reads
// `process.env` directly — keeps working with no per-provider change.

import { prisma } from '@/lib/db';
import { encryptSecret, decryptSecret, isEncryptedPayload } from '@/lib/connectors/secrets';
import { isCustomConnectionKeyEnvVar } from '@/lib/agent/custom-key';

/** Where the encrypted key values live in `SystemConfig`. */
export const PROVIDER_KEYS_CONFIG_KEY = 'provider_keys_v1';

export type KeyCategory = 'ai' | 'market' | 'crypto' | 'economics';

export interface ProviderKeyDef {
  /** The env var this key maps to. This is the identity. */
  envVar: string;
  label: string;
  provider: string;
  category: KeyCategory;
  /** What the key unlocks, shown under the field. */
  description: string;
  /** Where to obtain it. */
  docsUrl?: string;
  /** True when the value is not secret (e.g. a base URL). */
  publicValue?: boolean;
  /**
   * A real endpoint used by "Test". Only declared where a cheap, safe request
   * exists; a provider without one shows no test button rather than a fake
   * success.
   */
  test?: {
    url: string;
    /** How the key is presented to that endpoint. */
    auth: { kind: 'header'; name: string; prefix?: string } | { kind: 'query'; name: string };
  };
}

export const CATEGORY_LABELS: Record<KeyCategory, string> = {
  ai: 'AI & LLM',
  market: 'Market Data',
  crypto: 'Crypto',
  economics: 'Economics & Macro',
};

/**
 * Every credential the app can consume. Kept in one list so the vault, the
 * catalog and `/api/settings` cannot disagree about what a key means.
 */
export const PROVIDER_KEYS: ProviderKeyDef[] = [
  // ── AI & LLM ──────────────────────────────────────────────────────────────
  { envVar: 'OPENAI_API_KEY', label: 'OpenAI', provider: 'OpenAI', category: 'ai', description: 'Powers chat, research and the Investor Eye analyst.', docsUrl: 'https://platform.openai.com/api-keys',
    test: { url: 'https://api.openai.com/v1/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'ANTHROPIC_API_KEY', label: 'Anthropic', provider: 'Anthropic', category: 'ai', description: 'Claude models for the AI agent.', docsUrl: 'https://console.anthropic.com/settings/keys',
    test: { url: 'https://api.anthropic.com/v1/models', auth: { kind: 'header', name: 'x-api-key' } } },
  { envVar: 'OLLAMA_BASE_URL', label: 'Ollama base URL', provider: 'Ollama', category: 'ai', description: 'Local models. No key — the base URL, e.g. http://localhost:11434/v1.', docsUrl: 'https://ollama.com/download', publicValue: true },
  // Cloud models through ollama.com (or a local server signed in to Ollama) need a
  // key; the local endpoint itself never does.
  // No `test`: ollama.com lists its models publicly, so a 2xx there proves nothing
  // about the key. The honest check is a real chat run.
  { envVar: 'HARNESS_RUNTIME_OPERATOR_TOKEN', label: 'Always-on host token', provider: 'Eclipse host', category: 'ai', description: 'Shared secret the desktop sends as the operator token when it talks to a self-hosted always-on host. Falls back to CRON_SECRET / HARNESS_AUTH_SECRET when unset.', docsUrl: 'https://github.com/dumbpabloo/BlackEclipse-V1.0/blob/main/Black-Eclipse-site/docs/harness/headless-host.md' },
  { envVar: 'OLLAMA_API_KEY', label: 'Ollama Cloud', provider: 'Ollama', category: 'ai', description: 'Key for ollama.com hosted models (the "Ollama Cloud" provider). Local models need none.', docsUrl: 'https://ollama.com/settings/keys' },
  { envVar: 'GROQ_API_KEY', label: 'Groq', provider: 'Groq', category: 'ai', description: 'Fast OpenAI-compatible inference.', docsUrl: 'https://console.groq.com/keys',
    test: { url: 'https://api.groq.com/openai/v1/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'DEEPSEEK_API_KEY', label: 'DeepSeek', provider: 'DeepSeek', category: 'ai', description: 'OpenAI-compatible endpoint.', docsUrl: 'https://platform.deepseek.com/api_keys',
    test: { url: 'https://api.deepseek.com/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'MISTRAL_API_KEY', label: 'Mistral', provider: 'Mistral AI', category: 'ai', description: 'OpenAI-compatible endpoint.', docsUrl: 'https://console.mistral.ai/api-keys/',
    test: { url: 'https://api.mistral.ai/v1/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'GEMINI_API_KEY', label: 'Google Gemini', provider: 'Google', category: 'ai', description: 'Gemini models.', docsUrl: 'https://aistudio.google.com/app/apikey' },
  { envVar: 'XAI_API_KEY', label: 'xAI Grok', provider: 'xAI', category: 'ai', description: 'Grok models.', docsUrl: 'https://console.x.ai/',
    test: { url: 'https://api.x.ai/v1/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'OPENROUTER_API_KEY', label: 'OpenRouter', provider: 'OpenRouter', category: 'ai', description: 'Router across many models.', docsUrl: 'https://openrouter.ai/keys',
    // `/models` is PUBLIC on OpenRouter, so it cannot prove a key. The key-info
    // endpoint requires the credential and returns 401 for an invalid one.
    test: { url: 'https://openrouter.ai/api/v1/auth/key', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'OPENCODE_API_KEY', label: 'OpenCode Zen', provider: 'OpenCode', category: 'ai', description: 'Zen pay-as-you-go gateway key (separate from the Go subscription key).', docsUrl: 'https://opencode.ai/console' },
  { envVar: 'OPENCODE_GO_API_KEY', label: 'OpenCode Go', provider: 'OpenCode', category: 'ai', description: 'Go subscription gateway key (separate from the Zen pay-as-you-go key).', docsUrl: 'https://opencode.ai/console' },
  { envVar: 'TOGETHER_API_KEY', label: 'Together AI', provider: 'Together', category: 'ai', description: 'Open-model inference.', docsUrl: 'https://api.together.xyz/settings/api-keys',
    test: { url: 'https://api.together.xyz/v1/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'PERPLEXITY_API_KEY', label: 'Perplexity', provider: 'Perplexity', category: 'ai', description: 'Search-augmented models.', docsUrl: 'https://www.perplexity.ai/settings/api',
    test: { url: 'https://api.perplexity.ai/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'FIREWORKS_API_KEY', label: 'Fireworks AI', provider: 'Fireworks', category: 'ai', description: 'Open-model inference.', docsUrl: 'https://fireworks.ai/account/api-keys',
    test: { url: 'https://api.fireworks.ai/inference/v1/models', auth: { kind: 'header', name: 'authorization', prefix: 'Bearer ' } } },
  { envVar: 'CUSTOM_LLM_API_KEY', label: 'Custom LLM endpoint key', provider: 'Custom endpoint', category: 'ai',
    description: 'Optional key for a custom OpenAI-compatible endpoint (setup stores it in the encrypted vault).',
    docsUrl: 'https://platform.openai.com/docs/api-reference/authentication' },
  { envVar: 'TRANSCRIBE_API_KEY', label: 'Custom transcription key', provider: 'Voice input', category: 'ai',
    description: 'Optional bearer key for a custom OpenAI-compatible /audio/transcriptions endpoint. Local whisper.cpp needs none.',
    docsUrl: 'https://platform.openai.com/docs/guides/speech-to-text' },

  // ── Market Data ───────────────────────────────────────────────────────────
  { envVar: 'FINNHUB_API_KEY', label: 'Finnhub', provider: 'Finnhub', category: 'market', description: 'Real-time quotes, fundamentals and news.', docsUrl: 'https://finnhub.io/dashboard',
    test: { url: 'https://finnhub.io/api/v1/quote?symbol=AAPL', auth: { kind: 'query', name: 'token' } } },
  { envVar: 'POLYGON_API_KEY', label: 'Polygon.io', provider: 'Polygon', category: 'market', description: 'US equities, FX and aggregates.', docsUrl: 'https://polygon.io/dashboard/api-keys',
    test: { url: 'https://api.polygon.io/v2/aggs/ticker/AAPL/prev', auth: { kind: 'query', name: 'apiKey' } } },
  { envVar: 'ALPHAVANTAGE_API_KEY', label: 'Alpha Vantage', provider: 'Alpha Vantage', category: 'market', description: 'Equities, FX and technical series.', docsUrl: 'https://www.alphavantage.co/support/#api-key',
    test: { url: 'https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=AAPL', auth: { kind: 'query', name: 'apikey' } } },
  { envVar: 'TWELVE_DATA_API_KEY', label: 'Twelve Data', provider: 'Twelve Data', category: 'market', description: 'Equities, FX, crypto and indices.', docsUrl: 'https://twelvedata.com/account/api-keys',
    test: { url: 'https://api.twelvedata.com/price?symbol=AAPL', auth: { kind: 'query', name: 'apikey' } } },
  { envVar: 'MARKETSTACK_API_KEY', label: 'Marketstack', provider: 'Marketstack', category: 'market', description: 'End-of-day and intraday prices.', docsUrl: 'https://marketstack.com/dashboard',
    test: { url: 'https://api.marketstack.com/v1/tickers', auth: { kind: 'query', name: 'access_key' } } },
  { envVar: 'FINANCIALMODELINGPREP_API_KEY', label: 'Financial Modeling Prep', provider: 'Financial Modeling Prep', category: 'market', description: 'Normalized fundamentals, ratios and analyst estimates for the Fundamentals page.', docsUrl: 'https://site.financialmodelingprep.com/developer/docs',
    test: { url: 'https://financialmodelingprep.com/api/v3/quote/AAPL', auth: { kind: 'query', name: 'apikey' } } },
  // ── Research web search (operator-configurable second provider) ────────────
  // The keyless DuckDuckGo HTML provider is always present; these two entries let
  // an operator add ANY JSON search API as an independent second route without a
  // code change. The config is public (a URL + field mapping); the key is secret.
  { envVar: 'SEARCH_API_CONFIG', label: 'Custom search API config', provider: 'Web Search', category: 'market', publicValue: true,
    description:
      'JSON config for an additional web-search provider used by research. Shape: {"url":"https://api.example.com/search?q={query}&count={limit}","authKind":"query|bearer|header","authParam":"key","resultsPath":"results","titlePath":"title","urlPath":"link","snippetPath":"snippet"}. Absent → only the keyless default search is used.' },
  { envVar: 'SEARCH_API_KEY', label: 'Custom search API key', provider: 'Web Search', category: 'market', docsUrl: 'https://duckduckgo.com/',
    description: 'Secret for the advanced search-API config above. Sent per its authKind (query/bearer/header). Not needed for keyless endpoints.' },

  // ── Research search providers (add ONE key to enable a dependable engine) ──
  // Each named provider has its own vault key, so a user can add/remove it in
  // Settings with no JSON. The first configured one is preferred over the keyless
  // HTML chain; `SEARCH_API_CONFIG` (advanced) still overrides when set.
  { envVar: 'TAVILY_API_KEY', label: 'Tavily', provider: 'Web Search', category: 'market', docsUrl: 'https://tavily.com',
    description: 'Dependable search API for research. Add this key to prefer Tavily over the keyless chain.' },
  { envVar: 'BRAVE_API_KEY', label: 'Brave Search', provider: 'Web Search', category: 'market', docsUrl: 'https://brave.com/search/api/',
    description: 'Independent web index. Add this key to prefer Brave over the keyless chain.' },
  { envVar: 'EXA_API_KEY', label: 'Exa', provider: 'Web Search', category: 'market', docsUrl: 'https://exa.ai',
    description: 'Semantic/embeddings web search. Add this key to prefer Exa over the keyless chain.' },
  { envVar: 'SERPER_API_KEY', label: 'Serper (Google)', provider: 'Web Search', category: 'market', docsUrl: 'https://serper.dev',
    description: 'Google-shaped results via serper.dev. Add this key to prefer Serper over the keyless chain.' },
  { envVar: 'SERPAPI_API_KEY', label: 'SerpApi', provider: 'Web Search', category: 'market', docsUrl: 'https://serpapi.com',
    description: 'Multi-engine search API. Add this key to prefer SerpApi over the keyless chain.' },
  { envVar: 'BING_SEARCH_API_KEY', label: 'Bing Web Search (Azure)', provider: 'Web Search', category: 'market', docsUrl: 'https://www.microsoft.com/en-us/bing/apis/bing-web-search-api',
    description: 'Azure Bing Web Search. Add this key to prefer Bing over the keyless chain.' },
  { envVar: 'GOOGLE_CSE_API_KEY', label: 'Google Custom Search', provider: 'Web Search', category: 'market', docsUrl: 'https://developers.google.com/custom-search/v1/overview',
    description: 'Google Custom Search JSON API key (pair with a `cx` via the advanced config).' },
  { envVar: 'SEARXNG_URL', label: 'SearXNG base URL', provider: 'Web Search', category: 'market', publicValue: true, docsUrl: 'https://docs.searxng.org',
    description: 'Base URL of a self-hosted SearXNG instance, e.g. https://searx.example. Keyless.' },
  // ── Firecrawl (strict split: FREE self-hosted scraping vs PAID Alexandria) ─
  { envVar: 'FIRECRAWL_SELF_HOSTED_URL', label: 'Firecrawl (self-hosted, free)', provider: 'Firecrawl Self-Hosted', category: 'market', publicValue: true, docsUrl: 'https://docs.firecrawl.dev/contributing/self-host',
    description: 'FREE open-source Firecrawl Docker URL (e.g. http://localhost:3002) for general web scraping & mapping. Zero credits, no API key sent to Firecrawl Cloud.' },
  { envVar: 'FIRECRAWL_API_KEY', label: 'Firecrawl Alexandria (paid credits)', provider: 'Firecrawl Alexandria', category: 'market', docsUrl: 'https://www.firecrawl.dev/alexandria',
    description: 'PAID credit-based key for Firecrawl Alexandria structured financial data (SEC EDGAR, Fiscal.ai, EODHD, FINRA, FRED). Discovery is 0 credits; execution consumes credits. Does not affect free self-hosted scraping.' },
  { envVar: 'FIRECRAWL_ALEXANDRIA_MAX_CREDITS_PER_RUN', label: 'Alexandria max credits per run', provider: 'Firecrawl Alexandria', category: 'market', publicValue: true,
    description: 'Optional safety cap on Firecrawl Alexandria credits consumed in a single research run (default: 25).' },

  // ── Crypto ────────────────────────────────────────────────────────────────
  { envVar: 'COINGECKO_API_KEY', label: 'CoinGecko', provider: 'CoinGecko', category: 'crypto', description: 'Higher rate limits for crypto market data.', docsUrl: 'https://www.coingecko.com/en/developers/dashboard',
    test: { url: 'https://api.coingecko.com/api/v3/ping', auth: { kind: 'header', name: 'x-cg-demo-api-key' } } },
  { envVar: 'COINMARKETCAP_API_KEY', label: 'CoinMarketCap', provider: 'CoinMarketCap', category: 'crypto', description: 'Crypto listings and quotes.', docsUrl: 'https://pro.coinmarketcap.com/account',
    test: { url: 'https://pro-api.coinmarketcap.com/v1/cryptocurrency/listings/latest?limit=1', auth: { kind: 'header', name: 'X-CMC_PRO_API_KEY' } } },
  { envVar: 'ETHERSCAN_API_KEY', label: 'Etherscan', provider: 'Etherscan', category: 'crypto', description: 'On-chain balances, transactions and contract data (Etherscan V2 multichain).', docsUrl: 'https://etherscan.io/myapikey',
    test: { url: 'https://api.etherscan.io/v2/api?chainid=1&module=stats&action=ethsupply', auth: { kind: 'query', name: 'apikey' } } },
  { envVar: 'COINGLASS_API_KEY', label: 'CoinGlass', provider: 'CoinGlass', category: 'crypto', description: 'Liquidations, open interest, funding and long/short ratios. Catalogued; no native adapter yet.', docsUrl: 'https://www.coinglass.com/pricing' },
  { envVar: 'AISSTREAM_API_KEY', label: 'AISStream (live vessels)', provider: 'AISStream', category: 'market', description: 'Live AIS vessel positions near key chokepoints and ports. Free key required; used only by the Investor Eye live-vessel layer.', docsUrl: 'https://aisstream.io' },
  { envVar: 'SOLSCAN_API_KEY', label: 'Solscan', provider: 'Solscan', category: 'crypto', description: 'Solana accounts, tokens and transactions. Catalogued; no native adapter yet.', docsUrl: 'https://pro-api.solscan.io/' },

  // ── Economics & Macro ─────────────────────────────────────────────────────
  { envVar: 'FRED_API_KEY', label: 'FRED', provider: 'St. Louis Fed', category: 'economics', description: 'Full macro series access (public CSV works without a key).', docsUrl: 'https://fredaccount.stlouisfed.org/apikeys',
    test: { url: 'https://api.stlouisfed.org/fred/series?series_id=GDP&file_type=json', auth: { kind: 'query', name: 'api_key' } } },
  { envVar: 'BEA_API_KEY', label: 'BEA', provider: 'U.S. Bureau of Economic Analysis', category: 'economics', description: 'GDP and national accounts.', docsUrl: 'https://apps.bea.gov/api/signup/' },
  { envVar: 'BLS_API_KEY', label: 'BLS', provider: 'U.S. Bureau of Labor Statistics', category: 'economics', description: 'Employment and inflation releases.', docsUrl: 'https://data.bls.gov/registrationEngine/' },
  { envVar: 'TRADING_ECONOMICS_API_KEY', label: 'Trading Economics', provider: 'Trading Economics', category: 'economics', description: 'Global macro indicators and calendars.', docsUrl: 'https://tradingeconomics.com/api/' },
  { envVar: 'AKSHARE_API_KEY', label: 'AKShare', provider: 'AKShare', category: 'economics', description: 'China market and macro data.', docsUrl: 'https://akshare.akfamily.xyz/' },
];

const BY_ENV = new Map(PROVIDER_KEYS.map((d) => [d.envVar, d]));

/** Synthetic definition for a named custom connection's per-connection key. */
function dynamicKeyDef(envVar: string): ProviderKeyDef {
  return {
    envVar,
    label: 'Custom connection key',
    provider: 'Custom endpoint',
    category: 'ai',
    description:
      'Key for a named custom LLM connection. Stored encrypted; the connection record only references it.',
    publicValue: false,
  };
}

export function providerKeyDef(envVar: string): ProviderKeyDef | undefined {
  return BY_ENV.get(envVar) ?? (isCustomConnectionKeyEnvVar(envVar) ? dynamicKeyDef(envVar) : undefined);
}

/**
 * Which env vars THIS process populated from the vault.
 *
 * This is the memory that makes "remove" safe: only variables we ourselves set
 * may be cleared. A real deployment env var is never in this set, so removing a
 * stored key can never destroy it.
 */
const vaultApplied = new Set<string>();

/**
 * Serialize read-modify-write cycles on the vault. Without this, two saves that
 * overlap (two provider cards, a double click, chat tabs adding keys at once)
 * both read the pre-write map and the last write wins — silently dropping every
 * key the other request had just added. That is the "I added a second key and
 * the first disappeared" failure.
 */
let vaultMutation: Promise<unknown> = Promise.resolve();
function withVaultLock<T>(work: () => Promise<T>): Promise<T> {
  const run = vaultMutation.then(work, work);
  vaultMutation = run.catch(() => undefined);
  return run;
}

/** Test seam. */
export function resetVaultApplied(): void {
  vaultApplied.clear();
}

// ── Encrypted storage ────────────────────────────────────────────────────────

interface VaultRecord {
  /** envVar → encrypted payload. */
  keys: Record<string, string>;
  updatedAt: string;
}

async function readVault(): Promise<VaultRecord> {
  try {
    const row = await prisma.systemConfig.findUnique({ where: { key: PROVIDER_KEYS_CONFIG_KEY } });
    if (!row?.value) return { keys: {}, updatedAt: new Date(0).toISOString() };
    const parsed = JSON.parse(row.value) as Partial<VaultRecord>;
    return { keys: parsed.keys ?? {}, updatedAt: parsed.updatedAt ?? new Date(0).toISOString() };
  } catch {
    return { keys: {}, updatedAt: new Date(0).toISOString() };
  }
}

async function writeVault(record: VaultRecord): Promise<void> {
  const value = JSON.stringify(record);
  await prisma.systemConfig.upsert({
    where: { key: PROVIDER_KEYS_CONFIG_KEY },
    update: { value },
    create: { key: PROVIDER_KEYS_CONFIG_KEY, value },
  });
}

/** Decrypt one vault payload, or null when it is absent / unreadable. */
function decryptVaultPayload(payload: string | undefined): string | null {
  if (!payload || !isEncryptedPayload(payload)) return null;
  try {
    return decryptSecret(payload);
  } catch {
    // A key encrypted under a different machine key cannot be recovered — report
    // it as absent rather than crashing the resolution path.
    return null;
  }
}

/**
 * Remove a key from this process's env after it leaves the vault.
 *
 * `vaultApplied` is only reliable within one module instance. Next.js can load
 * this module more than once (instrumentation vs. a route handler, or after a
 * dev HMR reload), so the process that applied a key at boot may not be the one
 * handling the delete. We therefore also clear the live value when it is
 * byte-for-byte the value that was stored in the vault — that proves *this*
 * process is not serving a real deployment variable.
 */
function clearAppliedKey(envVar: string, previousValue: string | null): void {
  const applied = vaultApplied.has(envVar);
  const live = process.env[envVar];
  if (live !== undefined && (applied || (previousValue !== null && live === previousValue))) {
    delete process.env[envVar];
  }
  vaultApplied.delete(envVar);
}

/** Persist a key (encrypted). An empty value removes it. */
export async function saveProviderKey(envVar: string, plaintext: string): Promise<void> {
  if (!BY_ENV.has(envVar) && !isCustomConnectionKeyEnvVar(envVar)) {
    throw new Error(`Unknown provider key: ${envVar}`);
  }
  await withVaultLock(async () => {
    const vault = await readVault();
    const trimmed = plaintext.trim();
    const previous = vault.keys[envVar];
    if (!trimmed) {
      delete vault.keys[envVar];
    } else {
      vault.keys[envVar] = encryptSecret(trimmed);
    }
    vault.updatedAt = new Date().toISOString();
    await writeVault(vault);
    // Clearing through the POST ("save an empty value") must clear the live
    // process variable too, otherwise the key keeps working and keeps showing as
    // configured until a restart.
    if (!trimmed) clearAppliedKey(envVar, decryptVaultPayload(previous));
    // Rotating a key must take effect in THIS process immediately. `vaultApplied`
    // is per module instance and Next can load this module more than once, so a
    // fresh instance handling the save sees the boot-applied old value in
    // process.env and `applyStoredKeysToEnv` (which never overwrites a var it did
    // not apply) would keep serving the old key until a restart. The operator
    // explicitly saved this value, so write it live.
    else {
      process.env[envVar] = trimmed;
      vaultApplied.add(envVar);
    }
    await applyStoredKeysToEnv();
  });
}

export async function deleteProviderKey(envVar: string): Promise<void> {
  await withVaultLock(async () => {
    const vault = await readVault();
    const previous = vault.keys[envVar];
    if (previous !== undefined) {
      delete vault.keys[envVar];
      vault.updatedAt = new Date().toISOString();
      await writeVault(vault);
    }
    // Even when the vault entry is already gone, an earlier partial clear may
    // have left the value in process.env. Clear it so a second "Remove" is not a
    // no-op.
    clearAppliedKey(envVar, decryptVaultPayload(previous));
    await applyStoredKeysToEnv();
  });
}

/** Decrypt one stored key, or null when none is stored / it fails to decrypt. */
export async function storedProviderKey(envVar: string): Promise<string | null> {
  const vault = await readVault();
  return decryptVaultPayload(vault.keys[envVar]);
}

/**
 * The effective value of a key, in precedence order:
 *   1. a real environment variable (deployment wins),
 *   2. the encrypted vault.
 * Returns null when neither is present.
 */
export async function resolveProviderKey(envVar: string): Promise<string | null> {
  const fromEnv = process.env[envVar];
  if (fromEnv && fromEnv.trim() !== '') return fromEnv;
  return storedProviderKey(envVar);
}

/**
 * Copy stored keys into `process.env` so existing consumers (which read env
 * vars directly) use them without a per-provider refactor.
 *
 * - A REAL env var is never overwritten — a deployment's configuration is
 *   authoritative, and the vault is a convenience for local installs.
 * - Values are never logged.
 * - Idempotent; safe to call at boot and after each save.
 */
export async function applyStoredKeysToEnv(): Promise<number> {
  const vault = await readVault();
  let applied = 0;

  // Prune variables THIS instance applied that have since left the vault. A
  // delete in another module instance cannot update this Set directly, so
  // without this a removed key can linger in process.env.
  for (const envVar of [...vaultApplied]) {
    if (envVar in vault.keys) continue;
    if (process.env[envVar] !== undefined) delete process.env[envVar];
    vaultApplied.delete(envVar);
  }

  for (const [envVar, payload] of Object.entries(vault.keys)) {
    // Track which vars this process itself populated, so a later save/delete can
    // update them without ever touching a real deployment variable.
    if (vaultApplied.has(envVar)) {
      const stored = decryptVaultPayload(payload);
      if (stored) {
        process.env[envVar] = stored;
        applied++;
      } else {
        delete process.env[envVar];
        vaultApplied.delete(envVar);
      }
      continue;
    }
    if (process.env[envVar] && process.env[envVar]!.trim() !== '') continue; // real env wins
    const stored = decryptVaultPayload(payload);
    if (!stored) continue;
    process.env[envVar] = stored;
    vaultApplied.add(envVar);
    applied++;
  }
  return applied;
}

/**
 * Non-secret status for every provider key. This is what the UI renders — the
 * key itself never crosses this boundary.
 */
export interface ProviderKeyStatus {
  envVar: string;
  label: string;
  provider: string;
  category: KeyCategory;
  description: string;
  docsUrl?: string;
  publicValue: boolean;
  testable: boolean;
  /** A real environment variable is set — authoritative, not editable here. */
  fromEnv: boolean;
  /** An encrypted value is stored in the vault. */
  stored: boolean;
  /** Effective resolution: env or vault. */
  configured: boolean;
  /** Masked hint, e.g. "sk-…AB12". Never the full key. */
  hint?: string;
}

/** A masked hint that reveals at most the last 4 characters. */
function maskHint(value: string): string {
  const v = value.trim();
  if (v.length <= 4) return '••••';
  return `••••${v.slice(-4)}`;
}

export async function listProviderKeyStatus(): Promise<ProviderKeyStatus[]> {
  const vault = await readVault();
  const out: ProviderKeyStatus[] = [];
  for (const def of PROVIDER_KEYS) {
    const fromEnv = Boolean(process.env[def.envVar] && process.env[def.envVar]!.trim() !== '');
    const stored = Boolean(vault.keys[def.envVar]);
    let hint: string | undefined;
    if (fromEnv && !def.publicValue) hint = maskHint(process.env[def.envVar]!);
    else if (stored && !def.publicValue) {
      const decrypted = await storedProviderKey(def.envVar);
      if (decrypted) hint = maskHint(decrypted);
    }
    out.push({
      envVar: def.envVar,
      label: def.label,
      provider: def.provider,
      category: def.category,
      description: def.description,
      docsUrl: def.docsUrl,
      publicValue: Boolean(def.publicValue),
      testable: Boolean(def.test),
      fromEnv,
      stored,
      configured: fromEnv || stored,
      hint,
    });
  }

  // Named custom connections own a dynamic vault entry. They are not in the
  // static PROVIDER_KEYS catalog, so add their (still masked) status here.
  for (const envVar of Object.keys(vault.keys)) {
    if (BY_ENV.has(envVar) || !isCustomConnectionKeyEnvVar(envVar)) continue;
    const def = dynamicKeyDef(envVar);
    const fromEnv = Boolean(process.env[envVar] && process.env[envVar]!.trim() !== '');
    const decrypted = await storedProviderKey(envVar);
    out.push({
      envVar,
      label: def.label,
      provider: def.provider,
      category: def.category,
      description: def.description,
      publicValue: false,
      testable: false,
      fromEnv,
      stored: true,
      configured: true,
      hint: decrypted ? maskHint(decrypted) : undefined,
    });
  }
  return out;
}
