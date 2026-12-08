---
title: Latency — measured bottlenecks and the plan to fix them
status: Proposed
last-verified: 2026-12-07
---

# Latency: what is actually slow, and how to fix it

This is a plan grounded in measurements from the live app on 2026-12-07
(desktop Stable, Next 3100, Python 8767, 3.77 GB `agent-memory.db`). It replaces
the earlier transport-first draft: the transport is **not** where the time goes.
Per-token delivery is already sub-frame; the cost is the **prompt and tool
surface**, the **number of sequential model calls**, and **tool/retrieval waits**.

Read with [`architecture.md`](./architecture.md) § "Live streaming (SSE)",
[`multi-session-concurrency.md`](./multi-session-concurrency.md),
[`../environments.md`](../environments.md) and
[`../model-connections.md`](../model-connections.md).

---

## 0. Implemented (2026-12-07)

Shipped in this pass; Python changes apply on the next runtime start:

- **One warm HTTP pool** (`python/harness/bridge.py`): the data bridge and
  `post_json` reuse a process-owned `httpx.AsyncClient` (loop-aware, closed by
  the lifespan in `boot.py`). One construction instead of one per fetch.
- **Bounded retrieval** (`python/harness/retrieval/layer.py`): 10 s per source
  attempt, 20 s per sequential plan, one retry, and a 30 s per-run negative memo
  that skips a source that just timed out. Overrides:
  `HARNESS_RETRIEVAL_SOURCE_TIMEOUT_S`, `HARNESS_RETRIEVAL_PLAN_BUDGET_S`,
  `HARNESS_RETRIEVAL_NEGATIVE_TTL_S`.
- **Replay filters in SQL** (`persistence.py`, `service.py`, `run_stream.py`):
  `list_events(run_id, since=…)` uses `WHERE seq > ?`.
- **Recovery arms from the minted run id** (`src/lib/agent/registry.ts`), so a
  stream that dies before the first frame still recovers instead of throwing.
- **Final fetch is bounded to 5 s** (`chat/stream/route.ts`,
  `python-client.ts`); a slow run summary can no longer hold a finished answer
  for the old 180 s.
- **Recovery reads retry a transient transport failure** (`registry.ts`,
  `fetchWithRetry`), so one dead keep-alive socket does not fail the turn.
- **`run.timings` gained `modelMs`, `retrievalMs`, `retrievalAttempts`**
  (`run_timings.py`), so the next audit can separate model from tools directly.
- **A hard bound-schema budget** (`tool_disclosure.py`,
  `HARNESS_BOUND_SCHEMA_BUDGET_TOKENS` = 20k): discretionary read-only tools are
  removed until the bound schema fits; effectful/interactive/core tools are never
  removed. Live probe: bound schema **29,319 → 19,987 tokens**, advertised
  **202 → 111**, `budgetRemoved: 41`.
- **Execution verify loop no longer reuses stale bytecode**
  (`execution/runtimes/python_rt.py`): build/test run with
  `PYTHONDONTWRITEBYTECODE=1` and `compileall -f`, so a same-size/same-second
  fix (`a - b` → `a + b`) is actually re-tested. The sandboxed strategy runtime
  now has its `-I` dependencies (pytest/PyYAML/pydantic/jsonschema/httpx) in the
  vendored interpreter's own site-packages.

Verification: targeted pytest (retrieval, bridge, events, timings, graph) and
the agent Vitest suite pass; `npx tsc --noEmit` is clean. The hedged fallback
(racing the next source) and the prompt/tool-surface diet remain open — they are
the next two levers, not done.

---

## 1. Executive summary

Measured over the 40 newest `run.timings` records and a full trace
decomposition of the 8 longest recent runs (2 536 s of wall time):

| Where the time goes | Share | Evidence |
|---|---|---|
| Model calls (TTFT + output, per step) | **65 %** | 1 645 s of 2 536 s |
| Between-step work (tools + retrieval) | **34 %** | 858 s |
| — retrieval sources in flight | 10 % | 250 s |
| — `tool_code` execution | 10 % | 261 s |
| Setup before the first model call | ~1–8 s per run | `setupMs` p50 1 148 ms, p95 8 140 ms |
| SSE/relay per-token tax | ~0 | delta gap p50 **31 ms** (≈two animation frames) |

The two biggest *fixable* facts:

1. **A simple chat sends ~35 k input tokens, and an agent run advertises
   96–151 tools.** The `prompt.plan` trace records `system_policy` at
   **52 974–55 631 characters** (≈14 k tokens). The eager tool surface costs
   **49 147–115 689 schema tokens**; progressive disclosure saves 27 k–88 k of
   that, but the **bound** schema is still ~**20–27 k tokens** because every
   effectful/interactive tool must stay bound (`tool_disclosure.py::_must_bind`).
   Every model call pays for that prefill. It is the main reason a **cold simple
   chat takes ~5 s to first token** (35 k prompt, 0 cached); cached multi-step
   calls still cost 1.0–2.8 s. Overall TTFT is p50 **3.0 s**, p95 **6.5 s**.
2. **Retrieval fallback is sequential with 15–20 s timeouts and up to 2
   retries.** In one run, `retrieval.source_unavailable` arrived at +0.5 s,
   +29 s, +32 s, +49 s and +59.6 s — each a different source tried in order,
   each burning its full budget (`DEFAULT_MAX_RETRIES = 2`). A single run spent
   **132 s** inside retrieval.

Two cheap wins sit beside those:

3. **The data bridge builds a new `httpx.AsyncClient` per fetch.** Measured on
   this machine: client construction p50 **114 ms**, per-request fetch p50
   **255 ms**, shared-client fetch p50 **4.9 ms** — **258 ms of avoidable
   overhead per fetch**. One run made **55** bridge fetches.
4. **Reconnects and late subscribers replay every event in Python before
   filtering.** A 1 293-event run takes **16.8–21.3 ms** to load and filter in
   Python versus **0.1–0.2 ms** for `WHERE seq > ?`. This is a correctness-adjacent
   latency bug on the live-stream path, not a token-path cost.

---

## 2. Method (re-runnable)

The numbers below came from three probes. No code was changed.

**A. Run summaries (`run.timings`, already written once per run).**
Read-only SQLite against `agent-memory.db`, newest 40 records with a
`run.timings` event, percentiles over `totalMs`, `setupMs`, `ttftMs`,
`firstDeltaMs`, `deltaGap*`, `modelCalls`.

**B. Trace decomposition.** For the 8 newest runs over 60 s: model time
(`model.requested` → `model.completed`), between-step time (`model.completed` →
next `model.requested`), retrieval in-flight intervals (`retrieval.source_start`
→ `source_ok|source_unavailable`), and `tool.completed.durationMs`.

**C. Live transport probes.** Direct runtime stream versus relayed stream for a
completed 633-event run; `/health/live` TTFB; `httpx` client reuse benchmark
against the local Next server.

Key raw results:

```
run.timings (40 runs)        p50        p95        max
totalMs                    164 781    673 832    679 703
setupMs                      1 148      8 140     17 984
ttftMs                       3 031      6 529     10 829
firstDeltaMs                36 539    653 322    660 656
deltaGapP50Ms                   31         31         32
deltaGapP95Ms                   47         94        106
modelCalls                      12         32         35

8 long runs, 2 536 s total: model 1 645 s (65%), gap 858 s (34%),
retrieval 250 s (10%), tool_code 261 s (10%).

one run (619 s): model 362 s, gap 256 s, retrieval 133 s, tool_code 159 s.

transport: Python SSE TTFB  9.7 ms   relayed TTFB 33.6 ms
           633 frames / 243 863 bytes, identical through both paths
           no Content-Encoding even with Accept-Encoding: gzip
           (Cache-Control: no-transform is honoured by Next's compression)

httpx on this host (loopback HTTP): construct p50 114 ms / p95 251 ms
           per-request client p50 255 ms
           shared client       p50   4.9 ms

bridge fetches in recent runs: 1, 2, 2, 3, 4, 13, 32, 40, 51, 55, 55

TTFT vs cache (autorun 8941): step 1 3 125 ms (25 788 prompt, 0 cached)
            steps 2-25 1 046-2 781 ms (25 k-66 k prompt, cached)
short chat (run_a8da): 35 345 prompt, 0 cached, TTFT 4 843 ms, 43 out
```

The 55-fetch run is ~14 s of pure client construction at 258 ms each.

**What the transport does *not* cost.** The 31 ms p50 delta gap is consistent
with `run-manager.ts`'s `requestAnimationFrame` coalescing (`publish()`) plus the
provider's chunk cadence, not a network bottleneck. The Next relay adds ~24 ms **once** at TTFB and then passes
bytes through; `pipe-readable.js` flushes every write and honours backpressure.
So token-cadence micro-optimisation (Nagle, gzip, batching, HTTP/2) has almost
no perceived headroom left. Do not spend weeks there.

---

## 3. The latency equation

```
latency = setup
        + Σ over steps (prefill + TTFT + output + tool_wait)
        + settle (final fetch / render)

prefill ≈ f(prompt tokens)         ← tool schemas + system policy + history
TTFT    ≈ provider floor + prefill  ← measured 3.0 s p50
output  ≈ completion tokens / tok/s ← 140–558 tokens on tool steps
tool_wait ≈ retrieval + tool_code   ← 34 % of long runs
```

Every lever below maps to one term. The largest term for interactive chat is
prefill; for agent runs it is `steps × per-call time` plus tool waits.

---

## 4. Findings, ranked by expected impact

### F1 — The default surface and prompt are enormous (affects every call)

`HarnessRun.surface` for three recent runs:

| Run | allowed | advertised | hidden | eager schema | saved | bound schema* | `system_policy` |
|---|---|---|---|---|---|---|---|
| `autorun_8941…` | 352 | 96 | 256 | 49 147 tok | 27 379 | ≈19 787 tok | 55 631 chars |
| `run_a8da…` (simple chat) | 902 | 151 | 751 | 115 689 tok | 88 420 | ≈27 216 tok | 52 974 chars |
| `run_2fda…` (simple chat) | 902 | 150 | 752 | 115 689 tok | 88 582 | ≈27 054 tok | 52 974 chars |

\* `toolSchemaTokens` measures the **eager** surface; disclosure hides read-only
tools, so the bound cost is `eager − saved − catalogue` (`saved_tokens` in
`tool_disclosure.py`). Effectful and interactive tools are always bound, which is
why 50–150 remain.

A short chat (`run_a8da`, query 32 chars) sent **35 345 prompt tokens with 0
cached** and took **4.8 s TTFT to produce 43 output tokens**. That is almost pure
prefill, and it is the clearest single number in this audit. Industry guidance is
the opposite: keep the tool set to 1–10 per agent and trim instruction text;
prompt size is paid on every call (OpenAI latency guide § "Use fewer input
tokens"; Oracle/FusionCoe "1–10 tools per agent"; Anthropic: cache reads still
cost time, cache misses cost much more).

`HARNESS_TOOL_DISCLOSURE=auto` is active (tier 3, 751 hidden) and saves a lot,
but **151 advertised tools is still an order of magnitude above a sane chat
surface (1–10 tools)**. The `system_policy` is 53–56 k characters — roughly 14 k
tokens of instructions before any tool or user text.

**Do:** a hard advertised-tool cap for ordinary chat (start at 20–24, with
`tool_search`/`tool_invoke` for the long tail), and a prompt diet that removes
duplicated tool guidance from `system_policy`. Track `toolSchemaTokens` and
`systemPolicyChars` in `run.timings` with budgets. This is the single highest
leverage change for interactive latency.

### F2 — Sequential retrieval fallback burns 15–20 s per dead source

`retrieval/layer.py::_execute_single` tries `plan.sources` **in order** and only
moves on after `HttpDataBridge`'s 15 s (structured) or 20 s (network) timeout,
and `retrieve_with_retry` may try it up to **three times** (`DEFAULT_MAX_RETRIES
= 2`, 0.4 s + 0.8 s backoff). The trace confirms the pattern: 33
`source_unavailable` events for 61 planned retrievals in one run, with gaps of
28–60 s.

**Do (partly shipped):** a hard per-source ceiling (now 10 s, measured against
the 8.6 s slowest legitimate read), a per-plan budget (20 s), one retry, and a
per-run negative memo are in place. The remaining win is a *hedge* — start the
next source after a short delay (p95 of observed latency) and take the first OK,
cancelling losers (Dean & Barroso, "The Tail at Scale"; gRPC hedging). This is
worth **tens of seconds per tool-heavy run** and is the largest tool-side win.

### F3 — A new `httpx.AsyncClient` per fetch costs ~258 ms

`HttpDataBridge.fetch` (and `post_json`, and many provider/channel clients) uses
`async with httpx.AsyncClient(...)` inside the request. httpx's own docs warn
against this; on this Windows host client construction alone is p50 **114 ms**
(it builds an SSL context/trust store). Measured end-to-end: per-request
**255 ms** vs shared **4.9 ms**.

**Do:** one process-owned `httpx.AsyncClient` per upstream (lifespan-owned,
closed on shutdown), with explicit `httpx.Limits` sized to run concurrency.
Expected saving: `fetches × ~250 ms` — up to **~14 s** in the heaviest run,
plus far fewer ephemeral ports/TIME_WAIT sockets.

### F4 — 29 sequential model calls cost 362 s

One 619 s run made **29** model calls totalling **362 s** (58 %). Completion
tokens per call were tiny to moderate (123–2 209; the final call 4 826); the cost
is per-call TTFT + decode repeated 29 times. Caching is working — step 1 (25 788
prompt tokens, 0 cached) had TTFT **3 125 ms**, while later steps (25 k–66 k
cached) ran **1.0–2.5 s** — so cache is not the problem. **Call count and
per-call output** are.

**Do:**
- Encourage **parallel tool calls**: the runtime already dispatches contiguous
  read-only batches concurrently (`HARNESS_PARALLEL_TOOLS=on`, concurrency 6),
  but the model emits ~1 call per step (30 tool calls across 28 tool batches).
  State the batching rule in the
  prompt and keep schemas stable so the cache still hits.
- **No narration on tool turns**: ask for tool calls only, with prose reserved
  for the final step. That cuts the 5 s decode on every intermediate call.
- **Per-step routing/effort**: a fast low-effort model for tool selection and
  the configured strong model for synthesis. Measure with the eval harness
  before changing defaults.
- **Bound the loop**: revisit `maxSteps`/replan budgets; two `run.replanned`
  events added steps in the traced run.

### F5 — The first visible text can be minutes away

`firstDeltaMs` p50 **36.5 s**, p95 **653 s**. Tool-heavy steps emit `model.delta`
only when the model writes text; a run that calls tools for 10 minutes shows
tool statuses but no answer text. The user cannot tell progress from a hang.

**Do:** stream a deterministic one-line plan within a second of `run.started`,
show the current source/tool with elapsed time, and keep a heartbeat. For
scheduled bots, make the run a background job with a notification instead of a
held-open chat bubble. This does not reduce wall time; it removes the *feeling*
of a broken connection, which is half the complaint.

### F6 — Setup is 1.1 s typical, 8.1 s at p95

Measured `run.started` → first `model.requested`. The pre-model path runs
memory recall, case memory, profile build (`persist=True`, a DB write), skill and
lesson manifests, memory-intent detection, surface resolution, prompt planning,
response-mode classification — mostly **synchronous SQLite work on the event
loop**, with a durable event (and commit) between each.

**Do:** add a `setup.breakdown` timing event (one per run), cache the profile
snapshot per session, batch the setup event writes, and move genuinely blocking
reads off the loop only when profiling proves them. Do not guess which of the
six builders is slow.

### F7 — Replay scans every event (17–21 ms per open/reconnect)

`list_events(runId)` loads the whole trace and `iter_run_events` filters `seq`
in Python. Measured: 1 250–1 293 rows in **16.8–21.3 ms**; the same query with
`AND seq > ?` is **0.1–0.2 ms**. This runs on the event loop for every new
subscriber and every reconnect.

**Do:** add `since` to the store query (`WHERE runId=? AND seq>? ORDER BY seq`)
and keep the Python filter as a safety net. Then make a reconnect cheap enough
to prefer over polling.

### F8 — Transport and connection resilience (small latency, real breakage)

The token path is healthy, but the *failure* path still has three bugs:

1. `chatStreaming()` only arms recovery after a frame supplies `runId`, even
   though the client minted it in `buildPayload()` — a stream that dies before
   the first frame cannot recover.
2. After the terminal frame, `chat/stream/route.ts` calls
   `getRunFromRuntime()` with a **180 s** default timeout before sending
   `client.final`; a slow runtime makes a finished answer look hung for up to
   45 s (idle watchdog) and re-fetches what the browser already has.
3. Recovery polls every 1.5 s instead of resuming `GET /runs/{id}/stream?after=`
   — the runtime already supports replay and `Last-Event-ID`.

Plus the structural one: **HTTP/1.1 allows six connections per origin**, and we
saw 5 established on the app port while idle-ish. Multiple chat streams + UI
stream + pollers will starve navigation (documented in `src/app/page.tsx` and
confirmed by Chromium and the MCP Inspector fix, which consolidated three SSE
streams into one per tab). Fix: one tab-level event spine, or strict stream
budget + hidden-tab suspension.

**Do:** seed `streamRunId`; bound the final fetch to ~5 s and send the final
frame regardless; resume SSE with `after` + jittered backoff; filter the replay
query; then consolidate streams.

---

## 5. The plan

### Phase 0 — Instrument the four terms (0.5 day)

Extend `run.timings` (`python/harness/run_timings.py`) with:
`systemPolicyChars`, `toolSchemaTokens`, `advertisedTools`, `retrievalMs`,
`retrievalAttempts`, `toolCodeMs`, `bridgeFetches`, `bridgeClientMs`,
`modelCallP50Ms`, `outputTokensPerCall`, `setupBreakdown`.
Add a `setup.breakdown` event with per-builder ms. No behaviour change.

### Phase 1 — Prompt and surface diet (2–4 days, highest impact)

1. Cap ordinary-chat advertised tools at ~20–24; keep progressive disclosure and
   the catalogue for the long tail. A coding/quant preset may raise the cap
   deliberately.
2. Audit `system_policy` (53–56 k chars): remove duplicated tool guidance,
   move rarely used rules behind `tool_search` docs, keep the cache-stable
   prefix byte-identical.
3. Add budgets: **bound** schema `< 10 000` tokens (not the eager number),
   `systemPolicyChars < 25 000` for ordinary chat; surface both in
   Settings › Diagnostics. Also reduce the always-bound effectful set per
   profile — that is what keeps the bound cost above the 20 k trigger.
4. Keep the cache key stable; verify cached-token ratio stays >90 % on multi-step
   runs and rises on repeated simple chats (pre-warm the prefix if needed).

**Gate:** a one-word chat prompt drops from ~35 k to <15 k tokens; TTFT p50
falls by ≥40 % with no eval-score regression.

### Phase 2 — Tool wait (2–3 days)

1. Shared, lifespan-owned `httpx.AsyncClient` (with `Limits`) for the data
   bridge, `post_json`, and the hot research/browser fetch paths. **Shipped for
   the bridge/`post_json`; the other clients are still per-request.**
2. Per-source and per-plan deadlines. **Shipped:** 10 s source, 20 s plan, one
   retry, 30 s negative memo (env-overridable). Hedged racing and loser
   cancellation are still open — this is the next tool-side change.
3. Negative-result memo per run; skip sources in cooldown. **Shipped** (memo);
   cooldown was already in the rate-limit layer.
4. `tool_code`: measure spawn vs execution (`spawnMs`, `bridgedToolMs`); batch
   more work per program; consider a warm local sandbox only if spawn dominates.

**Gate:** the traced 619 s run's 256 s gap falls below 120 s; retrieval p95 per
plan < 8 s.

### Phase 3 — Model calls (1–2 weeks, run in parallel)

1. Prompt rule + schema support for batching independent read tools.
2. Tool-turn output budget (call-only; prose only on the final step).
3. Per-step model/effort routing behind a flag; validate with `npm run
   eval:live` / the harness scorecard before enabling.
4. Revisit `maxSteps`, replan budget, and stop conditions (enough evidence).

**Gate:** median model calls per bot run fall from 12 to ≤8; p95 from 32 to ≤18;
no drop in task success.

### Phase 4 — Setup (1–2 days)

Cache the profile snapshot per session; batch setup event commits; add the
breakdown, then fix only what the breakdown proves. Target `setupMs` p95 < 2 s.

### Phase 5 — Transport and connection (2–4 days)

1. Seed `streamRunId` from the minted id. **Shipped.**
2. `client.final` from streamed state; 5 s bound on the authoritative fetch.
   **Shipped.**
3. Resume with `after`; jittered backoff; `Last-Event-ID`. **Open.**
4. `WHERE seq > ?` replay. **Shipped.**
5. One tab-level event spine (ADR) or a hard stream budget; suspend hidden-tab
   pollers; retry idempotent GETs once on a dead keep-alive socket. **Open.**

**Gate:** killing the runtime mid-stream resumes the same run in ≤1.5 s with no
duplicate prompt; an idle tab holds ≤2 long-lived connections.

### Phase 6 — Perceived latency (2–3 days)

Plan line at t=0, per-source/tool progress with elapsed time, honest ETA, and
background bot runs with notifications. Never show a generic "connection lost"
for a run that is still executing.

---

## 6. Expected impact (projection, to be validated)

| Change | Term | Projected saving |
|---|---|---|
| Prompt/surface diet | prefill, every call | 40–70 % of TTFT on cold prefixes |
| Shared httpx client | tool wait | ~0.25 s × fetches → up to ~14 s/run |
| Retrieval cap + hedging | tool wait | 40–120 s on retrieval-heavy runs |
| Batched calls + call-only tool turns | steps × call time | 30–50 % of the 65 % model share |
| Transport fixes | settle/reconnect | 10–45 s on a broken stream |

Bottom-up on the measured distribution: long-run p50 **165 s → ~70–90 s**,
p95 **674 s → ~300 s**. Treat those as hypotheses; Phase 0 and the gates exist
to falsify them.

---

## 7. Why the old gate would not catch this

`python/harness/observability/probe.py` synthesizes its workload: latency is
hard-coded at 800–1 880 ms and TTFT at 120–300 ms. `slo-budgets.json` sets
`run_p95_latency` at 120 000 ms. The measured live p95 is **673 832 ms** — 5.6×
the budget — yet the gate passes because it never reads real runs. Add a
`--from-runs` mode that builds the report from `run.timings` (and the Phase 0
fields), and add budgets for setup, tool-schema tokens, retrieval, and model
calls. A regression in any of those should fail a gate.

---

## 8. Non-goals / cautions

- **Do not rewrite the transport.** 31 ms cadence and 9.7 ms Python TTFB are
  already below two frames; SSE is the right mechanism and the UI coalesces at rAF.
- **Do not compress SSE.** `no-transform` already prevents it; forcing gzip
  would only add CPU and buffer risk.
- **Do not race writes.** Hedging is for read-only sources; mutations stay
  sequential and approved.
- **Do not cut tools blindly.** A smaller surface must keep `tool_search`/
  `tool_invoke` reachability and be validated by the eval harness; a quality
  regression is a failed optimisation.
- **Do not fake speed.** Coalescing must stay ≤50 ms and preserve order and the
  final answer; never drop content to look smooth.

---

## 9. References

- OpenAI, *Latency optimization* — fewer tokens/requests, parallelize, measure
  TTFT per model/tier: https://developers.openai.com/api/docs/guides/latency-optimization
- OpenAI, *Prompt caching* — cache reads reduce prefill; verify cached tokens:
  https://developers.openai.com/api/docs/guides/prompt-caching
- Anthropic, *Prompt caching* — up to ~85 % lower TTFT on long prompts; 84–95 %
  cache-read share is the healthy range: https://www.anthropic.com/news/prompt-caching
- Anthropic cookbook, *Latency optimization* — calls × TTFT + output tokens:
  https://platform.claude.com/cookbook/latency-optimization-latency-optimization
- Dean & Barroso, *The Tail at Scale* (CACM 2013) — hedged requests; a 10 ms
  hedge cut p99.9 from 1 800 ms to 74 ms for +2 % load:
  https://cacm.acm.org/research/the-tail-at-scale
- gRPC, *Request hedging* — policy knobs and cancellation:
  https://grpc.io/docs/guides/request-hedging
- Harvard Systems, *Workload characterization of agentic workloads* — tool
  acceleration gives the largest session speedup (1.38×), 84.5 % of tool turns
  issue one call: https://systems.seas.harvard.edu/blog/agentic-traces-freeinference
- Chromium, *six long-lived HTTP/1.1 fetches per origin*:
  https://issues.chromium.org/issues/576783759
- MCP Inspector, *one held connection per tab* (the same fix we need):
  https://github.com/modelcontextprotocol/inspector/pull/3108
- httpx, *Async client / connection pooling* — do not instantiate per request:
  https://www.python-httpx.org/async/
- httpx reuse measurement (1 client → 1 TCP connection vs 20):
  https://honestkit.github.io/guides/httpx-asyncclient-connection-pool-limits
- AWS Well-Architected, *Optimize agent execution paths* — concurrency, warm
  connections, cold starts, dedupe:
  https://docs.aws.amazon.com/wellarchitected/latest/agentic-ai-lens/agentperf02-bp03.html
- Oracle FusionCoe, *Practical ways to improve agent performance* — 1–10 tools
  per agent, parallel independent reads:
  https://blogs.oracle.com/fusioncoe/practical-ways-to-improve-agent-performance
- Next.js, *Streaming* — compression/flush caveats; `no-transform`:
  https://nextjs.org/docs/app/guides/streaming

---

## Appendix — reproduce the numbers

All probes are read-only. Run them from `Black-Eclipse-site/` with the vendored
interpreter (`scripts/vendor/python/python.exe`) or any Python 3.12 with the
standard library.

**Run summaries (A)**

```python
import json, sqlite3
c = sqlite3.connect("file:agent-memory.db?mode=ro", uri=True, timeout=10)
rows = c.execute(
    "SELECT data FROM HarnessEvent WHERE type='run.timings' ORDER BY rowid DESC LIMIT 40"
).fetchall()
vals = [json.loads(r[0] or "{}") for r in rows]
for k in ("totalMs", "setupMs", "ttftMs", "firstDeltaMs", "modelCalls"):
    xs = sorted(d[k] for d in vals if isinstance(d.get(k), (int, float)))
    if xs:
        p = lambda q: xs[min(len(xs) - 1, int((len(xs) - 1) * q))]
        print(k, "p50", p(.5), "p95", p(.95), "max", max(xs))
```

**Trace decomposition (B)** — pair `model.requested`→`model.completed` and
`model.completed`→next `model.requested`; pair `retrieval.source_start` with the
next `source_ok|source_unavailable` of the same source. Compare the sums.

**Transport (C)**

```bash
curl -N -D - -o NUL -H "Accept-Encoding: gzip" \
  http://127.0.0.1:8767/runs/<id>/stream
curl -N -D - -o NUL -H "Accept-Encoding: gzip" \
  http://127.0.0.1:3100/api/harness/runs/<id>/stream
```

**httpx client cost (C)**

```python
import asyncio, time, httpx
URL = "http://127.0.0.1:3100/favicon.ico"
async def bench(shared):
    c = httpx.AsyncClient(timeout=15.0)
    for _ in range(30):
        t = time.perf_counter()
        if shared:
            await c.get(URL)
        else:
            async with httpx.AsyncClient(timeout=15.0) as one:
                await one.get(URL)
        print(round((time.perf_counter() - t) * 1000, 1))
    await c.aclose()
asyncio.run(bench(False)); asyncio.run(bench(True))
```

