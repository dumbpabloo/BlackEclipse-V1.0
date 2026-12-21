// Runs once when the Next.js server starts.
// Starts the price_scraper scheduler and pre-warms every market's universe so
// users get instant, fully-priced tables the moment they click a country.

const globalForBoot = globalThis as unknown as {
  __beInstrumentationRan?: boolean;
  __beBootBackgroundRan?: boolean;
};

export async function register() {
  console.log("[startup] instrumentation register() running");
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Next.js can invoke register() more than once in the same process (the app
    // server and the router worker both load instrumentation). Without this
    // guard that meant TWO schedulers, TWO `seedUniverse` passes and two boot
    // warm-ups all writing to the same SQLite file at once — the lock contention
    // produced P1008 timeouts and starved the event loop for minutes, so page
    // loads timed out during startup. Run the boot pipeline exactly once.
    if (globalForBoot.__beInstrumentationRan) {
      console.log("[startup] instrumentation already ran — skipping duplicate boot");
      return;
    }
    globalForBoot.__beInstrumentationRan = true;

    // ── Critical path (kept fast; this is awaited before the server listens) ──
    // `register()` is awaited by Next during startup, so anything awaited here
    // delays the moment the app can answer its FIRST request. Only the work a
    // request actually depends on belongs here (the deployment-exposure log and
    // the LLM-config flag the client reads). Every DB seed, cron, warm-up and
    // ingest yields to the request path anyway, so it is deferred to
    // `runBackgroundBootTasks()` below instead of blocking readiness.
    //
    // Deployment guard: this app is single-user local with no authentication or
    // tenancy isolation. Log the exposure assessment at boot so a public bind or
    // a missing CRON_SECRET is visible rather than silently mistaken as secure.
    try {
      const { warnOnDeploymentExposure } = await import("@/lib/api-guard");
      warnOnDeploymentExposure();
    } catch (err) {
      console.error("[startup] deployment exposure check failed:", err);
    }
    // Hydrate the operator's privacy choice (Settings › AI) before anything can
    // build a model call. `ECLIPSE_PRIVACY` is only the machine default now, so
    // the running app must know the saved override even when the env var is set.
    try {
      const { ensurePrivacyConfigLoaded } = await import("@/lib/privacy-store");
      await ensurePrivacyConfigLoaded();
    } catch (err) {
      console.error("[startup] privacy config load failed (env default applies):", err);
    }
    // Expose whether a real LLM provider is configured so the client registry
    // (which cannot read server env from a bundled build) can pick the right
    // provider without shipping server code to the browser.
    const llmConfigured =
      Boolean(process.env.OPENAI_API_KEY) ||
      Boolean(process.env.OLLAMA_BASE_URL) ||
      Boolean(process.env.ANTHROPIC_API_KEY);
    if (llmConfigured) {
      process.env.NEXT_PUBLIC_LLM_CONFIGURED = "1";
    } else {
      // No env key — but the settings vault may hold one, and a keyless local
      // server (Ollama/LM Studio) is a valid provider. Resolve the real config
      // so a provider configured in the UI is not hidden from the chat UI.
      try {
        const { getLLMConfig } = await import("@/lib/settings");
        const { isLocalBaseUrl, resolveLLMProviderId } = await import("@/lib/agent/presets");
        const cfg = await getLLMConfig();
        // `auto`/`mock` are sentinels: resolve the provider the runtime will
        // actually use, so a configured local endpoint is not reported as
        // "no LLM" merely because the saved provider was never made explicit.
        const usable =
          resolveLLMProviderId(cfg) !== "mock" &&
          (Boolean(cfg.apiKey) || isLocalBaseUrl(cfg.baseUrl));
        process.env.NEXT_PUBLIC_LLM_CONFIGURED = usable ? "1" : "0";
        if (usable) {
          console.log(`[startup] LLM configured (${cfg.provider}) — chat uses the real provider`);
        }
      } catch {
        process.env.NEXT_PUBLIC_LLM_CONFIGURED = "0";
      }
    }

    // Everything else — DB seeding, crons, warm-up, ingests, the Python runtime
    // — runs AFTER register() resolves, so the server binds and serves without
    // waiting on the heavy boot pipeline. Not awaited; a failure is logged and
    // never crashes boot.
    void runBackgroundBootTasks().catch((err) =>
      console.error("[startup] background boot pipeline failed:", err)
    );
  }
}

/**
 * The heavy, non-critical half of boot: the daily DB backup, US universe
 * seed, provider-key apply, journal demo seed, the four cron registrations,
 * the production warm-up, the Python runtime pre-start, the alert monitor and
 * the one-shot news / Investor-Eye ingests.
 *
 * Runs once, AFTER `register()` resolves, so it never delays the server's
 * readiness (and therefore the first page load). Each step is independently
 * guarded and logged, so one failure cannot abort the rest. The heavy jobs
 * already yield to user-triggered work and to each other via the scheduler's
 * busy flags; deferring them keeps the whole pipeline off the critical path.
 *
 * IMPORTANT — this module is compiled for BOTH the Node and Edge runtimes (the
 * app ships a middleware). The dynamic imports below reach server-only native
 * modules (`@/lib/investor-eye/scheduler` → `@/lib/db` → `better-sqlite3` →
 * `fs`), which the Edge bundle cannot resolve. Physically wrapping every import
 * in the constant `process.env.NEXT_RUNTIME === "nodejs"` condition is what lets
 * webpack's ConstPlugin drop that import graph from the edge build. Do NOT hoist
 * these imports out of the block (e.g. into a helper the edge build still parses)
 * — that reintroduces `Module not found: Can't resolve 'fs'`.
 */
async function runBackgroundBootTasks(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (globalForBoot.__beBootBackgroundRan) return;
    globalForBoot.__beBootBackgroundRan = true;

    // Pre-start the Python agent runtime FIRST, in parallel with the DB seeds
    // below. Waiting on `seedUniverse` / `applyStoredKeysToEnv` / `seedJournalDemo`
    // against the 480 MB `jdds.db` delayed Python spawn by ~3.6 s; `python-runtime.ts`
    // already calls `applyStoredKeysToEnv()` itself before spawning uvicorn.
    // Use a generous wait budget on the background pre-warmer so it waits for
    // the cold import instead of firing a spurious 3 s retry warning.
    void import("@/lib/harness/python-runtime")
      .then(async (m) => {
        const backoffMs = [0, 20_000, 45_000, 90_000];
        for (let attempt = 0; attempt < backoffMs.length; attempt++) {
          if (backoffMs[attempt] > 0) {
            await new Promise((r) => setTimeout(r, backoffMs[attempt]));
          }
          if (await m.ensurePythonRuntime({ waitMs: 120_000 })) {
            if (attempt > 0) {
              console.log(`[startup] Python runtime ready after ${attempt + 1} attempt(s)`);
            }
            return true;
          }
          if (attempt < backoffMs.length - 1) {
            console.warn(
              `[startup] Python runtime not ready — retrying (attempt ${attempt + 2}/${backoffMs.length})`
            );
          }
        }
        console.error(
          "[startup] Python runtime unavailable after retries — agent runs will 503 until restarted"
        );
        return false;
      })
      .catch((err) => console.error("[startup] python runtime warm-up failed:", err));

    // Two cheap, idempotent essentials run BEFORE the first-run wait, because
    // the first screen after setup depends on them: the US market universe (so
    // /api/markets is not empty when the app mounts) and the stored provider
    // keys copied into the process env.
    try {
      const { seedUniverse } = await import("@/lib/scraper/price-scraper");
      await seedUniverse(["US"]);
    } catch (err) {
      console.error("[startup] seedUniverse failed:", err);
    }
    try {
      const { applyStoredKeysToEnv } = await import("@/lib/provider-keys");
      const applied = await applyStoredKeysToEnv();
      if (applied > 0) console.log(`[startup] applied ${applied} stored provider key(s)`);
    } catch (err) {
      console.error("[startup] provider-key apply failed:", err);
    }
    // The journal is DB-backed, so a fresh install shows an empty journal on
    // every tab without this. One-time, conservative, and one of the screens a
    // new user opens first after setup; it stays on the fast side of the wait.
    try {
      const { seedJournalDemo } = await import("@/lib/journal/demo");
      const res = await seedJournalDemo();
      if (res.seeded) console.log(`[startup] seeded ${res.trades} demo journal trades`);
    } catch (err) {
      console.error("[startup] journal demo seed failed:", err);
    }

    // A first run must do ONE thing: show the setup wizard.
    //
    // The rest of this pipeline (market warm-up, news and event ingests,
    // schedules, backups) is expensive and competes for the same CPU, SQLite
    // write path and network as the wizard — on exactly the machine where setup
    // already felt slow. None of it is visible before setup completes, so wait
    // for the first-run flag and start it then. (The Python warm-up above is
    // deliberately NOT deferred: it is what makes the first chat after setup
    // responsive instead of a three-minute cold import.)
    //
    // Polling is deliberate: `register()` runs once per process, so there is no
    // second chance to call this after the wizard finishes without coupling the
    // API route to the boot module. A cheap indexed read every 2 s is nothing;
    // the 30-minute cap keeps a corrupt flag from leaving the app un-warmed.
    {
      const { isOnboardingComplete } = await import("@/lib/setup/state");
      const deadline = Date.now() + 30 * 60_000;
      let announced = false;
      for (;;) {
        let complete = true;
        try {
          complete = await isOnboardingComplete();
        } catch {
          // The DB is not readable (yet). Boot anyway: a broken install must
          // not also lose its scheduler.
          break;
        }
        if (complete) break;
        if (Date.now() > deadline) {
          console.warn("[startup] setup still open after 30 min — starting background boot tasks");
          break;
        }
        if (!announced) {
          announced = true;
          console.log("[startup] first-run setup is open — deferring background boot tasks until it finishes");
        }
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }

    // Graph Studio workflow schedules: start this FIRST (after the Python
    // warm-up kick-off), not at the end of the boot pipeline. The pipeline
    // below can take minutes on a cold boot, and a schedule must not miss its
    // first fire because a universe sync was running. One 60 s timer, never
    // storms on boot (missed fires follow catch-up), and only the DB-claimed
    // winner of a due fire starts a run.
    try {
      const { runDueSchedules } = await import("@/lib/graph-studio/schedule-tick");
      const tick = () => {
        void runDueSchedules().catch((err) =>
          console.error("[startup] workflow schedule tick failed:", err),
        );
      };
      // One grace-period tick after boot, then every minute.
      setTimeout(tick, 90_000);
      const timer = setInterval(tick, 60_000);
      if (typeof timer.unref === "function") timer.unref();
    } catch (err) {
      console.error("[startup] workflow schedule timer start failed:", err);
    }

    // Dynamic import keeps these out of the client bundle.
    const { startScheduler, warmUpAllMarkets, startUniverseSync } = await import("@/lib/scraper/scheduler");

      // DB durability guard: ensure WAL + synchronous=NORMAL are set on the
      // live connection and schedule a rolling local backup, so a crash or kill
      // mid-write can never silently corrupt the b-trees. Best-effort — never
      // blocks or fails the boot.
      try {
        const { execFile } = await import("child_process");
        const { promisify } = await import("util");
        const execFileP = promisify(execFile);
        const path = await import("path");
        const fs = await import("fs");
        const guardScript = path.join(process.cwd(), "scripts", "db-guard.js");
        // Under the desktop shell, `scripts/desktop-server.js` already runs
        // `db-guard.js` in the background with a 12-hour stamp. Skip the
        // duplicate check here so we never contend on SQLite twice at boot.
        if (process.env.BE_DESKTOP_SHELL !== "1") {
          void execFileP(process.execPath, [guardScript, "check"]).catch((err) =>
            console.error("[db-guard] durability check failed:", err?.message)
          );
        }
        // Rolling local backup ONCE per day, deferred past the boot quiet window.
        // The backup does `VACUUM INTO` on the whole DB (hundreds of MB); running
        // it right after boot contended for SQLite and starved the event loop
        // while the first page loads and Python runtime were starting.
        const BACKUP_MIN_AGE_MS = 20 * 60 * 60 * 1000;
        const BACKUP_BOOT_GRACE_MS = 2 * 60 * 1000;
        const backupsDir = path.join(process.cwd(), "backups");
        let backupDue = true;
        try {
          const stamps = fs
            .readdirSync(backupsDir)
            .filter((f) => /^jdds-.*\.db$/.test(f))
            .map((f) => fs.statSync(path.join(backupsDir, f)).mtimeMs);
          if (stamps.length > 0 && Date.now() - Math.max(...stamps) < BACKUP_MIN_AGE_MS) {
            backupDue = false;
          }
        } catch {
          // No backups dir yet → back up after the boot grace window.
        }
        if (backupDue) {
          const backupTimer = setTimeout(() => {
            void execFileP(process.execPath, [guardScript, "backup"]).catch((err) =>
              console.error("[db-guard] daily backup failed:", err?.message)
            );
          }, BACKUP_BOOT_GRACE_MS);
          if (typeof backupTimer.unref === "function") backupTimer.unref();
        }
      } catch (err) {
        console.error("[db-guard] failed to schedule:", err);
      }

    // Journal ↔ broker auto-sync. Opt-in per link; one timer, cheap when no
    // link has autoSync enabled. It only reads the broker mirror and projects
    // trades — never a broker mutation.
    try {
      const { startJournalBrokerSync } = await import("@/lib/journal/broker/scheduler");
      startJournalBrokerSync();
    } catch (err) {
      console.error("[startup] journal broker auto-sync failed to start:", err);
    }

    try {
      await startScheduler();
    } catch (err) {
      console.error("[startup] scheduler start failed:", err);
    }

    // Daily universe-sync cron: auto-adds new listings to JDDS and keeps the
    // full universe + prices current for all TradingView-covered markets.
    try {
      await startUniverseSync();
    } catch (err) {
      console.error("[startup] universe-sync start failed:", err);
    }

    // News-refresh cron: ingests RSS feeds into JDDS on an interval so the
    // news page reads from the DB instead of fetching feeds per request.
    try {
      const { startNewsRefresh } = await import("@/lib/scraper/scheduler");
      await startNewsRefresh();
      // Kick one ingestion after the first-minute boot quiet window so 74 RSS
      // fetches + 1,000+ SQLite writes never stutter initial use.
      const newsTimer = setTimeout(() => {
        void import("@/lib/scraper/scheduler").then((m) => m.triggerNewsIngest());
      }, 60_000);
      if (typeof newsTimer.unref === "function") newsTimer.unref();
    } catch (err) {
      console.error("[startup] news-refresh start failed:", err);
    }

    // Background bulk warm-up: price all markets' full universes after a short
    // boot quiet window so it never contends with initial page hydration,
    // WebView2 fetches, or Python's cold start.
    const WARMUP_BOOT_GRACE_MS = 45_000;
    const warmUpTimer = setTimeout(() => {
      try {
        void warmUpAllMarkets();
      } catch (err) {
        console.error("[startup] warm-up failed:", err);
      }
    }, WARMUP_BOOT_GRACE_MS);
    if (typeof warmUpTimer.unref === "function") warmUpTimer.unref();

    // Price & condition alert monitor — starts exactly once, after the
    // scraper scheduler. Skipped in headless self-test runs.
    try {
      const { startAlertMonitor } = await import("@/lib/alerts/alertMonitor");
      await startAlertMonitor();
    } catch (err) {
      console.error("[startup] alert monitor start failed:", err);
    }

    // Operator data-source refresh. Runs on its own cron and yields to the
    // scraper's whole-market jobs (it skips a tick while they hold the write
    // path), so custom datasets stay current without competing for SQLite.
    try {
      const { startDatasetRefresh } = await import("@/lib/connectors/refresh-scheduler");
      await startDatasetRefresh();
    } catch (err) {
      console.error("[startup] dataset refresh start failed:", err);
    }

    // Investor Eye world-state ingestion (GDELT/USGS). Same discipline: one
    // cron, boot grace, and it skips a tick while the scraper holds the write
    // path. One refresh shortly after boot so the globe is not empty.
    try {
      const { startInvestorEyeIngest, runInvestorEyeIngest } = await import("@/lib/investor-eye/scheduler");
      await startInvestorEyeIngest();
      const investorEyeTimer = setTimeout(() => {
        void runInvestorEyeIngest();
      }, 90_000);
      if (typeof investorEyeTimer.unref === "function") investorEyeTimer.unref();
    } catch (err) {
      console.error("[startup] investor-eye ingest start failed:", err);
    }

    // Orderflow collector (opt-in): Binance public trade + depth streams into
    // JDdS, the data the Charts page's footprint/profile/DOM panes read. Off by
    // default — a user enables it with BE_ORDERFLOW_COLLECTOR=1 and an optional
    // BE_ORDERFLOW_SYMBOLS list. Never fabricated: no rows, no panes.
    if (process.env.BE_ORDERFLOW_COLLECTOR === "1") {
      try {
        const { startBinanceCollector } = await import("@/lib/orderflow/binance-collector");
        const symbols = (process.env.BE_ORDERFLOW_SYMBOLS ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        startBinanceCollector(symbols.length > 0 ? { symbols } : {});
        console.log("[startup] orderflow collector started");
      } catch (err) {
        console.error("[startup] orderflow collector start failed:", err);
      }
    }

  }
}
