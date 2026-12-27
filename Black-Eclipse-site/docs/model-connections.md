---
title: Model connections — how an LLM provider is connected
status: Current
last-verified: 2026-12-12
---

# Model connections

**Who this is for:** anyone changing the AI-provider UI, the provider vault, the
model runtime, or the onboarding AI step.

## Why this exists

Before this module, connecting a provider had three hidden ordering rules:

1. choose a provider,
2. save its key in the vault,
3. choose the provider **again** so the selection was persisted.

Step 1 was rejected by `setLLMConfig` whenever the key was not stored yet, so the
UI changed but the server did not. Step 3 only happened if the operator thought
to press **Use** after saving the key. The result was a screen that said
"Connected" while chat ran on the previous provider. On top of that, every test
used `Authorization: Bearer`, so a valid Anthropic or Gemini key was reported as
rejected.

The connection module removes the ordering problem and uses each provider's real
auth style.

## The one registry

`src/lib/providers/registry.ts` is the single source of truth for the providers
the UI can connect. Each descriptor declares:

| Field | Meaning |
|---|---|
| `id` | Matches `python/harness/models.py` `PROVIDER_CATALOG` and `LLMConfig.provider`. |
| `protocol` | `openai` (chat-completions), `anthropic` (`/v1/messages`), `google` (`generateContent`). |
| `authStyle` | `bearer`, `x-api-key`, `x-goog-api-key`, or `none`. Test/probe code must use it. |
| `baseUrl` / `model` | Safe defaults. Kept stable so an existing saved config still matches after an upgrade. |
| `envVar` | Vault entry for the key. |
| `keyless` / `local` | No credential needed / runs on this machine. |
| `keyPrefixes` | Unambiguous prefixes for paste-detection. A shared `sk-` never guesses. |

`src/lib/agent/presets.ts` derives `LLM_PRESETS` from the registry; it is no
longer a second table. `src/lib/providers/registry.test.ts` fails if a UI
provider has no row in the Python catalog.

**Adding a provider:** add one descriptor, make sure the id exists in
`PROVIDER_CATALOG` (and, when it needs a vault entry, in `PROVIDER_KEYS`), then
add it to the connect form automatically. No component change is required.

## Connection lifecycle

```
paste key ──▶ detect provider ──▶ probe (correct auth) ──▶ discover models
                                                              │
                                       ┌──────────────────────┘
                                       ▼
                          save key in vault + activate config
```

Server pieces:

- `src/lib/agent/connection.ts`
  - `probeModels` — lists models using the provider's protocol and auth.
  - `probeChat` — one minimal real request (retries once without probe-only
    parameters such as `max_tokens`/`temperature` when a reasoning model rejects
    them).
  - `testConnection` — models + chat; never persists. When the operator gave no
    model, the probe prefers the provider's declared default if the live list
    contains it, then the first chat-like id (never an embedding/audio/image
    model), then the declared default.
  - `connectProvider` — **atomic**: a failed probe writes nothing. On success it
    stores the key under the same env var `getLLMConfig` reads, then persists the
    active provider/base URL/model, then records the models the probe found into
    the durable snapshot (`lib/agent/discovered-models`) so the composer and the
    Settings picker can show the provider's real catalog immediately. A `custom`
    endpoint is marked `keyless` because a key is optional, but a key the
    operator pasted is still stored (under `CUSTOM_LLM_API_KEY`).
  - `setActiveModel` — switch models for a connected provider.
- Routes:
  - `POST /api/llm/connect` — `{ providerId, connectionId?, name?, baseUrl?, model?, apiKey?, authStyle?, apiKeyHeader?, apiKeyPrefix? }`
  - `DELETE /api/llm/connect?providerId=…` — remove a fixed provider key + deactivate when active
  - `POST /api/llm/test` — probe a draft (nothing persisted)
  - `POST /api/llm/active` — `{ providerId, model, baseUrl?, connectionId? }`
  - `GET /api/llm/connections` — named custom connections (never their keys)
  - `POST /api/llm/connections` — create/edit a named connection (`id` edits in place)
  - `DELETE /api/llm/connections?id=…` — remove the record and its vault key
  - `POST /api/agent/test` — compatibility wrapper used by Settings and setup check

## Named custom connections

A custom gateway is a first-class connection, not a single shared slot. Each
record in `SystemConfig` key `llm_custom_connections_v1` has an id, display name,
base URL, model, and auth style. Its key lives in the **encrypted vault** under
`CUSTOM_LLM_KEY_<ID>` — never in the record. The active `llm_config` stores only
`connectionId`, so:

- several gateways can coexist (company LiteLLM, local vLLM, an Azure-shaped
  proxy) without overwriting each other;
- switching connections does not re-enter a key;
- editing a connection keeps its id, so the key is not orphaned;
- deleting a connection removes its key and deactivates chat if it was active.

### Auth styles

| Style | Wire format |
|---|---|
| `bearer` | `Authorization: Bearer <key>` |
| `x-api-key` | `x-api-key: <key>` |
| `api-key` | `api-key: <key>` (Azure-style gateways) |
| `header` | `<apiKeyHeader>: <apiKeyPrefix><key>` |

The selected style is used by the **probe** (so Test/Connect verifies the real
handshake) and threaded to the Python runtime as `apiKeyHeader`/`apiKeyPrefix`
on `ModelSettings`. `python/harness/models.py` maps it to
`ChatOpenAI(default_headers=...)` with a placeholder `api_key`, so the real key
is not also sent as a Bearer token to a gateway that rejects it. An
`authorization` header is always treated as standard Bearer; a non-Bearer
Authorization prefix is not supported by ChatOpenAI's public API.

### Extra request headers (multiple accounts for session-header gateways)

A named connection may also carry `extraHeaders` (max 12; lowercase names;
`authorization`, `host`, `content-length` and `cookie` are rejected by
`sanitizeExtraHeaders`). They are accepted by `POST /api/llm/connections` /
`POST /api/llm/connect`, used by the probe, stored on the non-secret connection
record, resolved in `getLLMConfig()`, and sent to the Python runtime as
`ModelSettings.extraHeaders` → `ChatOpenAI(default_headers=…)`. This lets a
second OpenCode Go/Zen account be added as a **named custom connection** by
setting `baseUrl=https://opencode.ai/inference/go/openai/v1` and
`extraHeaders: {"x-opencode-session": "<any stable id>"}` (the built-in
provider keeps one vault key; the custom connection gets its own
`CUSTOM_LLM_KEY_<ID>`).

### OpenCode Go and Zen are separate connections

They are different gateways with different catalogs and limits. Go uses
`OPENCODE_GO_API_KEY`; Zen uses `OPENCODE_API_KEY`. Connecting one never marks
the other connected. A stored per-chat composer choice is dropped when its
provider has no key **or when it is a stale keyless local pick (Ollama/LM
Studio) and a different provider is now saved** — so the composer follows the
provider you actually connected instead of showing the other gateway's or the
local server's models.

### The composer follows the saved connection

`GET /api/harness/chat/models` is the composer's option source. It resolves the
ACTIVE provider's key through `llmKeyEnvVar` — the same helper `getLLMConfig`
uses — so an edited base URL or a named custom connection (whose key lives under
its own vault entry) is reported as available instead of "needs a key". It also
adds the active model and any models recorded by the connect probe/discovery.

The chat screen and the floating dock stay mounted while Settings is open, so a
mount-only fetch kept showing the boot-time catalog (often only keyless Ollama).
`lib/agent/llm-config-events.ts` broadcasts `eclipse:llm-changed`; every mounted
composer re-fetches. Connect/activate/disconnect events carry `resetChoice`, so
a stale per-chat pick is cleared and the newly connected provider becomes the
default. The hook also re-fetches when the window becomes visible again.

### Provider-required session headers

Some gateways require more than a key. **OpenCode Go** rejects requests without
a stable `x-opencode-session` id (HTTP 400 `MissingSessionID`) and asks clients to
identify themselves with a real User-Agent. A descriptor can declare
`sessionHeader`; the probe sends a fresh opaque id for the probe, and the runtime
sends the run's `sessionId` (falling back to a process-stable id). OpenCode also
publishes its model catalog one level above the chat base, so `modelsUrl` is
declared explicitly. Adding another gateway with the same requirement is one
descriptor field, not a code path.

Verified against a live OpenCode Go key: without the header the gateway returns
400; with it, `/models` returns the live catalog and `/chat/completions`
returns 200.

## Invariants

1. **A configuration may exist before its credential.** `setLLMConfig` persists
   provider/base URL/model even when no key resolves. Chat then refuses with
   `PROVIDER_NOT_CONFIGURED` and a clear message; it never fakes a reply.
2. **A failed probe never replaces a working connection.** The key and config are
   written only after success.
3. **A named provider keeps its own key.** Editing the base URL to a regional
   endpoint or proxy still resolves `OPENAI_API_KEY`, not the custom slot. A
   `custom` provider always uses `CUSTOM_LLM_API_KEY`.
4. **Test = the real protocol.** Anthropic gets `x-api-key` + `anthropic-version`;
   Gemini gets `x-goog-api-key`; OpenAI-compatible gets Bearer.
5. **Status is evidence-based.** "Connected" requires a configured key (or a
   keyless/local provider). A local server is not marked connected merely because
   a preset exists.
6. **A public model list is not proof of a key.** OpenRouter serves `/models`
   without authentication. A keyed provider is therefore rejected with
   `MISSING_KEY` **before any request** when the key is empty — otherwise the
   public list passes, the chat probe fails with `Missing Authentication header`,
   and the UI wrongly says "key rejected". `ok: true` always means the chat probe
   succeeded, never just that the model list was reachable.
7. **Secrets stay server-side.** The browser receives `hasApiKey` and a masked
   hint only. The probe uses the key in memory and never logs it.
8. **HTTP 401 and HTTP 403 are not the same failure.** A 401 is a rejected
   credential (`KEY_REJECTED`). A 403 can mean the key authenticated but the
   account may not use it — OpenCode Go answers a valid key from a workspace
   without the Go plan with 403 `permission_error` ("This workspace doesn't
   have OpenCode Go"), and gateways use 403 for plan/workspace/quota limits.
   When the error body carries that reason, the probe reports `NOT_ENTITLED`
   with the provider's own sentence (plus a link to its page), never "copy the
   key again". A bare 403 with no explanation stays `KEY_REJECTED`, and 402 /
   monthly-cap 429 also report `NOT_ENTITLED`. The provider message is parsed
   from `{error:{message}}`, `{error:"..."}` or `{message}` and the key is
   redacted if a provider echoes it.
9. **A refused credential is not a cooling one.** At runtime the credential pool
   (`model_runtime/credential_pool.py`) records a 401/403 as **rejected** and
   keeps the provider's own sentence. The run fails with
   `the provider rejected this credential (HTTP 403): …` and no wake time, so a
   goal blocks with the remedy instead of parking for an hour. Saving or
   clearing a key — or changing the model, or the **Retry now** button in
   Settings › AI — calls `POST /model-runtime/credentials/reset`, which forgets
   every parked pool, so a fixed key is usable immediately rather than after the
   old cooldown.

## Scheduled runs (goals, loops, automations)

Interactive chat carries the credential in the run request. A **scheduled** run
(a goal turn, loop tick, or a bot/automation with a pinned model) has no such
request, so `python/harness/model_credentials.py` asks the front door at turn
time: `GET /api/harness/model-settings?provider=…` returns the pinned provider's
current credential from the vault. The route is operator-token guarded (loopback
only when no token is configured) and answers `no-store`; Python caches it in
memory for a few seconds.

This exists because the alternative — `HARNESS_TASK_API_KEY` /
`HARNESS_JOB_API_KEY` in the child env — is a spawn-time snapshot. A key saved
after the runtime started never reached it, so the second goal turn failed with
"not configured". `ModelSettings.key_status` now separates `absent` (no key in
the vault) from `undelivered` (a key exists but the worker could not obtain it),
so the error names the real remedy. Both remain non-retryable.

The **goal judge** resolves through the same helper, and the vault is asked
*before* the env snapshot. The judge runs inside the long-lived Python process;
when it trusted `HARNESS_TASK_API_KEY` it kept using the key that was current at
spawn time, so a turn that succeeded with a freshly saved key was immediately
judged by a call that failed `401 Invalid credential`, and the goal blocked.
Env remains the fallback when the vault has no key or the front door is
unreachable.

**Fabric jobs** (conversation room bots and agent workers) use the same
selected default: `fabric/builtin_workers._default_model_settings()` resolves
`resolve_active_model_settings()` before the `HARNESS_FABRIC_*` /
`HARNESS_JOB_*` env fallback. Previously it fell back to `ollama/llama3.1`, so
group-chat bot replies failed with `PROVIDER_ERROR` while chat used the
operator's model.

## UI

`src/components/providers/provider-connect.tsx` is the one connect experience,
used by:

- Onboarding › AI & Chat (`src/components/setup/steps/ai-step.tsx`)
- Settings › AI (`src/components/screens/ai-provider-settings.tsx`)

It is paste-first: a key is detected from its prefix, the provider card is
selected, Connect tests and saves in one click, and the model list is discovered
and selectable. Errors are plain language with a "get a key" link; an
entitlement/credit refusal (`NOT_ENTITLED`) instead points at the provider's page
and repeats the provider's reason, because rotating the key cannot fix it.
Advanced fields (base URL, model) are collapsed and only shown on request.

The Model Control Center's Usage pane also shows **Allowance left** per
provider. The runtime never scrapes a vendor billing console: a provider that
exposes no quota signal is reported as **Not reported** with `remaining: null`
and `limit: null` (never a fabricated number); a disabled provider is **Off**.
The rows come from `GET /api/harness/model-runtime/usage` → `quotas`
(`ModelRuntime.quota_status()`). Cross-provider fallback follows
`HARNESS_MODEL_FALLBACK`, requires a credential for the fallback provider and
passes the declared-quality guard; same-provider fallbacks always come first.

The same Usage surface (sidebar **Analytics** and Model Control Center › Usage)
charts the persisted `ModelRequest` ledger through `GET
/api/harness/model-runtime/usage?days=7|30|90` → `analytics`
(`ModelRuntimeStore.usage_analytics`). Charts: tokens per day (fresh input /
cache read / output), requests per day (worked vs failed), typical response
time, estimated API cost per day, response-time spread, token share grouped by
model/provider/task, and requests by UTC hour; below them sit per-model rows
(success, cache reuse, latency, cost), errors, budgets, allowances and recent
requests. Unknown pricing stays `null` and renders **Not priced** — the cost
chart never plots a fabricated `$0`. Percentiles and daily buckets are computed
from the same ledger; missing days are zero-filled on the time axis.

Choosing **Custom / other** reveals the named-connection fields: connection
name, required base URL, auth style (Bearer / x-api-key / api-key / custom
header+prefix), optional model. Settings lists every named connection with
**Use / Edit / Delete**; editing keeps the id (and therefore the key) and
deleting removes both the record and its vault entry.

## Verification

- `src/lib/providers/registry.test.ts` — key detection, URL normalisation, auth
  headers, Python-catalog parity.
- `src/lib/agent/connection.test.ts` — Anthropic/Gemini auth, honest failures
  (401 vs 403-entitlement vs 402), atomic connect (no write on failure).
- `src/lib/settings.test.ts` — persist-before-key, named-provider key resolution.

## Native Responses API and reasoning traces (W13)

An OpenAI connection does not have to speak chat-completions. It is a
per-connection option, not a second provider row: a duplicate base URL would make
`providerForBaseUrl` ambiguous and break the preset uniqueness guard. Settings
shows an **OpenAI API** control (chat completions | Responses) for OpenAI-protocol
connections; the value is saved as `LLMConfig.apiStyle` and sent to the runtime as
`ModelSettings.apiStyle`. `ResponsesAdapter`
(`model_runtime/providers/responses.py`) selects the wire protocol.

- **Reasoning dial.** `ModelSettings.reasoningEffort` (`minimal|low|medium|high`)
  is passed to the client as `reasoning_effort`. Each adapter maps the runtime's
  normalized request to its own knob (Anthropic thinking budget, Gemini thinking
  budget); a provider without the knob ignores it instead of failing.
- **Trace preservation.** `ModelSettings.preserveReasoning` adds
  `include: ["reasoning.encrypted_content"]`, so the API returns encrypted
  reasoning items. `model_runtime/providers/thinking.py` keeps those items and
  Anthropic signed `thinking` blocks as opaque records, replays them only to a
  target with the same wire style, and otherwise drops them with a named reason
  (`provider_mismatch`, `unsupported_target`, `missing_payload`) for telemetry.
  Eclipse never reads or rewrites the blob.
- **Five context layers + real breakpoints (2026-11-30).** The assembled prompt
  is ordered L0 static (policy + tool schemas) → L1 project (profile/repo map) →
  L2 capability (skills, lessons, memory hints) → L3 history → L4 runtime
  context + user. Anthropic's up-to-four breakpoints land on the ends of the
  leading system run (L0-L2) and on the history tail (L3); the volatile turn is
  never marked. `prompt.plan` carries `layers` with per-layer token estimates.
  OpenAI-compatible endpoints receive the plan's `cacheKey` as
  `prompt_cache_key` via `extra_body`; a 400/422 rejection drops the hint once,
  emits `prompt.cache.degraded`, and retries without it. Google explicit caching
  is opt-in (`HARNESS_GOOGLE_EXPLICIT_CACHE=1`), above an 8k-char prefix, and
  falls back to implicit on any failure (`prompt.cache.explicit` carries the
  reason).
- **Prompt-cache points (2026-11-29).** The cache plan names every point the
  provider exposes and the trace carries them (`cachePoints`): Anthropic gets up
  to four `cache_control` breakpoints across the stable head and run-frozen
  blocks (the request applies them just before the call), OpenAI-compatible rows
  report `prefix` (automatic prefix caching), and Google reports `implicit`
  (Gemini's implicit caching; explicit cached content is not created). No marker
  is invented for an unknown provider.
- **Graph replay (2026-11-29).** `model_runtime/reasoning_replay.py` persists each
  response's opaque items per session + provider + wire style on the runtime DB
  (`HarnessReasoningTrace`) and, before the next turn, merges the latest trace
  into the last assistant history message when the style matches. A mismatch is
  dropped with a named reason, never coerced; only a session with an id is
  persisted, so a trace cannot cross chats. `HARNESS_REASONING_REPLAY=off` disables
  saving and replay; an oversized trace is dropped rather than truncated.
- **Runtime-context channel (2026-11-29).** The per-run context block keeps its
  cache-safe slot but its ROLE follows the provider (`model_runtime/context_channel.py`):
  `developer` for OpenAI and the native Responses API, `system` for
  Anthropic/GLM, `user` for an unknown OpenAI-compatible gateway. A catalog read
  failure falls back to `system`, never a new role.
- **Not built yet.** Subscription sign-in (Claude Code / ChatGPT OAuth) is
  declared on `ProviderSpec.subscription` but not implemented: token custody,
  refresh/revoke and the terms-of-service decision are open.

Tests: `python/tests/test_w13_native_models.py` covers the catalog row, adapter
selection, the wire flags, the reasoning dial, validation refusals, and
extract/replay/drop/serialize behaviour.
