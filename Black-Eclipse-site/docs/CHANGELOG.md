# Change Log

Older entries are **moved, never deleted** into [`docs/changelog/`](./changelog/)
— one file per month. This file keeps the newest seven dated sections;
`npm run rotate:changelog -- --write` performs the move.

## 2026-12-02

- **fix(python): use the vendored interpreter on macOS/Linux, not the system
  one.** `setup-python.js` hardcoded `vendor/python/python.exe`, so on a
  macOS/Linux host (and the new macOS release lane) it never saw the portable
  runtime installed by `setup-portable-python.js` and fell through to the
  runner's Homebrew `python3`. That interpreter is PEP 668 "externally
  managed", so pip refused the installs, the chart stack stayed missing, and
  the release job exited 1. The vendored path is now platform-aware
  (`python.exe` on Windows, `bin/python3` elsewhere), matching `doctor.js` and
  `setup-portable-python.js`, and a non-Windows host with no vendored runtime
  provisions the portable one instead of silently using the system Python.
  docs updated: `docs/UPDATES.md`, `docs/CHANGELOG.md`.
- **release: v0.4.34.** Version bumped in `package.json` and
  `package-lock.json`; the `v0.4.34` tag drives `desktop-release.yml`. Ships
  the trade-turn execution guard (`TRADE_NOT_ATTEMPTED`), the code-first trade
  surface fix, the quant SPY/QQQ + stale-data regressions, macOS releases on
  every tag, clickable chat links, dashboard shortcuts, and the browser-version
  download buttons. Signed manifest uploaded while the release was a draft
  (order: sign → upload → publish). docs updated: `docs/UPDATES.md` (release
  state), `docs/CHANGELOG.md`.
- **docs(download): make the browser-version buttons the macOS/Linux path.**
  Linux desktop remains opt-in and is not a supported installer path, so both
  Browser Version buttons open the latest GitHub Release in the browser — they
  work from macOS, Linux, ChromeOS, a phone or any other device and never point
  at a `.deb` that a tag release may not carry. The redundant direct macOS
  installer button was removed from the README and the Pages landing page (the
  `.dmg` is still attached to every release and reachable from the browser
  button). The README install table and Pages install section now list Windows
  plus the two browser buttons, and `download-linux.svg` was widened/relabelled
  while a matching `download-macos-browser.svg` was added. docs updated:
  `README.md`, `site/index.html`, `docs/CHANGELOG.md`.
- **fix(trading): a trade turn on a code-first agent advertises the whole trade
  surface, not only the three effect tools.** `bound_surface` collapses a
  `code_first` run's read-only schemas behind `tool_code` / `tool_search` +
  `tool_invoke`, but the trade surface (`TRADE_SURFACE_TOOLS`) contains none of
  those bridges. The result was exactly `order_submit`, `position_close` and
  `position_modify` in the model's schema while the run's published surface still
  said 18 allowed: the model could not see `broker_quote`, `broker_bars` or
  `order_preview` and refused a trade it was able to execute (runs
  `run_bae712ca…` / `run_59b82d97…`, 2026-12-03, 0 tool calls). `bound_surface`
  now skips collapsing when the surface keeps none of the reachability bridges,
  so the read-only tools stay visible; `CODE_FIRST_REACHABILITY` names the
  contract. A second guard covers the model-behavior half: a trade/close/modify
  turn that answers with **zero tool calls** now gets one bounded recovery
  directive from `final_answer.maybe_recover` (`trade_recovery_instruction`),
  naming only tools already bound and telling it an earlier surface claim is not
  evidence. Previously the generic recovery skipped this case because it
  required at least one tool to have run. If the bound is spent and the turn
  still made no tool call, the run now ends as a named
  `TRADE_NOT_ATTEMPTED` failure instead of accepting the prose as the answer.
  Tests:
  `test_bound_surface_never_hides_reads_the_surface_cannot_reach`,
  `test_trade_recovery.py`, `test_trading_intent.py`. docs updated:
  `docs/trading.md`, `docs/CHANGELOG.md`.
- **fix(quant): make the strategy-finder pipeline resolve, validate and refuse
  stale data instead of failing on SPY/QQQ and silently accepting a 2023 series.**
  Four independent breaks were reproduced: (1) the instrument registry shipped
  no liquid US ETFs and identity resolution required a live quote, so
  `SPY`/`QQQ` were `SYMBOL_NOT_FOUND` for `get_historical_prices`,
  `get_market_data` and `run_backtest` while the provider served bars; (2) the
  `create_strategy` schema documented a flat `rules.entry` the validator
  rejected; (3) float `commission`/`slippage` were rejected as non-dicts; (4)
  the backtest loader accepted a series that ended years before the requested
  window. Fixes: the shipped `MARKET_SEEDS` registry now includes SPY/QQQ/IWM/
  DIA (+VTI/VOO), is merged into identity resolution by `(market, symbol)`, and
  `market_snapshot` can return a registry identity with `price: null` so history
  can proceed; the schema example is a real parsed spec and flat entry/exit is
  normalised to `rules.entry.long`; cost models accept a float as fixed-cost
  shorthand; `quant/datasets.py` raises `DATA_STALE` when the newest bar is
  older than the window (default 7 days). Tests:
  `python/tests/test_quant_pipeline_regressions.py`,
  `src/lib/scraper/markets.test.ts`. docs updated:
  `docs/quant-engine.md`, `docs/harness/market-data.md`, `docs/CHANGELOG.md`.
- **feat(release): macOS is published, with a download button and install
  instructions.** Mac users had no release asset (a tag built Windows only) and,
  if they found a `.dmg`, Gatekeeper blocked the first launch with no explanation.
  Every tag now builds `windows-latest` + `macos-latest`, the release body and
  README carry a `BlackEclipse-mac-arm64.dmg` button, and both spell out the
  right-click -> Open (or `xattr -dr com.apple.quarantine`) step. The release
  job fails a tag when the macOS job went green but uploaded no `.dmg` (a 404
  button), and warns rather than blocking when the macOS job failed, so a red
  Mac runner cannot withhold a Windows fix. `check:downloads` now treats the
  `.dmg` as an advertised asset. Notarisation (C5) is still off until Apple
  secrets exist; Intel Macs remain unsupported (arm64 only).
  docs updated: `docs/install.md`, `docs/UPDATES.md`,
  `docs/desktop-cross-platform-plan.md`, `docs/CHANGELOG.md`.

- **fix(runtime): stop the code index from indexing generated build/release
  trees, which wedged the Python runtime.** The CIUE walker only ignored exact
  `.next`/`.next-dev` names, so it descended into `.runtime/` (staged releases +
  `deps-previous`, ~14.7k files) and every `.next-*` desktop/live build. One
  workspace's index had grown to 2.6 GB (6.7M references, 2.4M call edges), and
  `_delete_file_rows` did a full table scan of `call_edges` per changed file,
  holding the index lock long enough that `/health` never answered and every chat
  turn reported "Python agent runtime is not available". Fix: a reusable
  `is_ignored_dir` prunes `.runtime` and all `.next-*` variants at the directory
  level; the schema now has the `(project_id, rel)` / `(project_id, source)`
  indexes those deletes and `/health` counts need; a full scan yields the GIL
  every 32 files. Rebuilt the (generated, disposable) workspace index cleanly.
  no doc change — bug fix; the ignore set and index schema are internal.
- **docs(trading): design + ADR for multi-account Prop Desk baskets.** Prop-fund
  traders run several funded/evaluation accounts and expect one decision to
  reach all of them. The design defines a `TradeBasket` over existing
  `BrokerConnection`s (allocation selectable per basket, `equal_volume` default),
  one single-use `trade_basket` approval, per-leg sizing from each broker's own
  contract, sequential fan-out into normal `BrokerOrder` rows (parent
  `basketId`), all-or-nothing by default, group risk/margin budgets, and basket
  arm/kill. Manual picker + per-leg preview and agent tools
  (`basket_list`/`basket_preview`/`basket_submit`, demo-only unattended) are
  scoped; no code exists yet. docs updated: `docs/trading-prop-desk.md` (new),
  `docs/trading.md`, `docs/NAVIGATION.md`, `docs/DECISIONS.md`,
  `skills/ARCHITECT.md` (ADR-086), `docs/CHANGELOG.md`.

- **fix(chat): links in an assistant answer are clickable, and a link-only line
  renders as a card.** Models often write `https://…`, `www.…` or
  `<https://…>` as plain text, which the chat Markdown parser left as dead
  text; only `[label](url)` became an anchor. The inline parser now autolinks
  bare and angle-bracket URLs (trimming prose punctuation and keeping balanced
  brackets), accepts a CommonMark title after the destination
  (`[x](url "Title")`), gives a scheme-less web destination an `https:` origin,
  and refuses non-web schemes. A paragraph that contains nothing but links is
  rendered as a frosted-glass link card (host + destination + external icon)
  so sources are visibly openable; ordinary prose keeps inline links.
  docs updated: `docs/CHANGELOG.md`.

- **fix(shortcuts): `/` no longer opens global search from another screen, and
  the desktop tab strip gains management chords.** The Dashboard's single-key
  handler stayed live after its first visit, so `/` opened the command center
  while the Eclipse Agent tab was in front; it is now gated on the visible
  screen and no longer owns `/` (that chord belongs to the chat composer).
  **Ctrl/Cmd+N** now opens a fresh agent tab, with **Ctrl/Cmd+Alt+N** kept as an
  alias; the strip also handles **Ctrl/Cmd+T**, **Ctrl/Cmd+W**,
  **Ctrl/Cmd+Tab / Shift+Tab**, **Ctrl/Cmd+1…8 / 9** and Ctrl+Page Up/Down.
  docs updated: `docs/OVERVIEW.md`, `docs/CHANGELOG.md`.

- **fix(chat): stop rendering generic tool-result cards.** When a tool matched
  no known shape the runtime still projected a `generic` card — a dump of
  whatever scalars/rows came back (`MATCHCOUNT 155`, `RETURNED 12`, a payload
  sha) — and the transcript put it under the answer. That is tool diagnostics,
  not a figure the user asked for. `isDisplayableToolCard` drops `generic` at
  render time, so existing threads lose them too; the typed cards (quote, price
  history, screener, options, filing, web search) are unchanged, and the runtime
  still builds the card. docs updated: `docs/interactive-response-engine.md`
  (Deterministic tool cards), `docs/CHANGELOG.md`.

- **fix(updates): never send `cache-control: no-cache` when fetching the
  manifest.** GitHub answers 302 to a signed
  `release-assets.githubusercontent.com` URL, and that URL returns **404** when
  the request carries this header — same asset, 200 without it (measured twice
  each way). A 404 is indistinguishable from "no update available", so the
  desktop and `black update` could silently report up to date forever.
  `scripts/lib/update-verify.js` and its mirror `src/lib/updates/core.ts` now
  rely on the existing `?ts=` cache-buster (plus `cache: "no-store"`) alone.
  docs updated: `docs/UPDATES.md` (check path + release state),
  `docs/CHANGELOG.md`.

- **fix(release): build the release archive with webpack and refuse a tag
  release without it.** `release-build` used `next build --turbopack` and on the
  hosted runner that **hangs**: v0.4.33 sat at "Creating an optimized production
  build…" for the entire ceiling, twice (60 then 120 minutes), while the
  `payload` job compiled the same tree with plain `next build` in ~4 minutes. The
  job now sets `BE_BUILD_WEBPACK=1`, so the archive a checkout promotes is the
  same bundler a packaged install runs. Added a tag-only guard in the release job
  that fails when no `BlackEclipse-Build-*.zip` is among the artifacts — the
  v0.4.33 run went green while shipping exactly that gap. docs updated:
  `.github/workflows/desktop-release.yml` (comments), `docs/UPDATES.md`,
  `docs/CHANGELOG.md`.

- **chore(repo): ignore one-off `.tmp-*` scratch scripts.** Only
  `.tmp-globe*.cjs` was ignored, so the ten throwaway diagnostics/screenshot
  scripts beside the app made `git status` dirty. The in-app updater's
  checkout+build fallback refuses a dirty tree, so every update on this machine
  failed with "10 uncommitted change(s)" for files that are not source.
  `.tmp-*.cjs`, `.tmp-*.py` and `.tmp-*.png` are now ignored. no doc change —
  ignore rules only, no contract or workflow change.

- **release: v0.4.33 published (installer manifest).** The tag run cancelled
  `release build artifact` at its old 60-minute ceiling, so the draft had only
  the installers. `stable.json` was signed offline (key id `47e545f302249385`)
  against `BlackEclipse-Setup-0.4.33.exe` (197,359,113 bytes, sha256
  `72d3a243…`), uploaded to the draft and published; `update.js --check` reports
  `latest signed release: v0.4.33` and the live desktop `/api/updates` answers
  `available: true`. **No `builds` entry yet** — a checkout falls back to
  checkout + build until the archive is attached and the manifest is re-signed
  with `--build-*`. docs updated: `docs/UPDATES.md` (release state),
  `docs/CHANGELOG.md`.

- **fix(release): raise the `release-build` job ceiling to 120 minutes.** The
  v0.4.33 tag run cancelled that job at the 60-minute timeout mid
  `next build --turbopack`, so the draft carried the Windows installer but no
  `BlackEclipse-Build-0.4.33.zip`. The build archive is the update path for a
  checkout (verified download + promote), and a release without it silently
  degrades every user to checkout + build — which a dirty tree blocks. The
  artifact is now rebuilt and attached before the manifest is signed.
  docs updated: `.github/workflows/desktop-release.yml` (comment),
  `docs/UPDATES.md` (release state), `docs/CHANGELOG.md`.

## 2026-12-01

- **release: v0.4.33.** Ships the authorization-code OAuth sign-in (Robinhood
  Agentic Trading), the neutral chart background and Chart Workspace removal, the
  TradingView/Pine removal across the app, SDK and notices, the dark-Earth globe
  recalibration, the desktop channel-env fix that restored the local Python
  runtime, the tab-strip density fix and the square chat activity rows. Versions
  bumped in `package.json`, `pyproject.toml`, `python/harness/__init__.py` and
  `docs/harness/benchmarks.md`; `README.md`, `sbom.cdx.json` and
  `THIRD-PARTY-NOTICES.md` regenerated. The tag drives `desktop-release.yml`
  (Windows installer + `BlackEclipse-Build-0.4.33.zip`), and `stable.json` is
  signed offline with key id `47e545f302249385` and uploaded to the draft before
  publishing. docs updated: `docs/CHANGELOG.md`, `docs/UPDATES.md` (release
  state).

- **fix(desktop): stop exporting `HARNESS_PY_URL` from the channel env.** Each
  desktop channel exported its own loopback harness URL, but
  `shouldSpawnLocalRuntime()` reads any explicit URL as an operator-declared
  remote target and refuses to spawn — so the desktop never started Python and
  every request answered `RUNTIME_UNAVAILABLE`. Host + port already resolve to
  the same target, and leaving the variable unset lets a real remote override
  survive. Covered by `channels.contract.test.ts` and a new
  `src/lib/harness/channel-env.test.ts`. no doc change — bug fix, env contract
  unchanged.

- **test(oss): keep the SBOM notice check in sync with the licence set.** The
  notices test still required `AGPL-3.0-only`, but the only AGPL component was
  the Pine/TradingView runtime removed in `542f5274`, so the assertion failed on
  every run. It now requires `LGPL-3.0-or-later` as the copyleft family that
  must stay listed. no doc change — test-only fix.

- **style(chat): square off the activity rows and inline diff cards.** The
  chat activity feed's step rows, expandable code block and diff/diagnostics
  panels carried `rounded-*` corners; they are now square so long diffs read as
  a plain terminal block instead of a floating card. Visual only — the activity
  data contract is unchanged. no doc change — styling only.

- **fix(tabs): shrink the desktop tab strip instead of overflowing.** Tabs were
  `shrink-0` at a fixed 220px, so once the row filled (around ten tabs on a
  normal window) the later tabs were pushed out of view. Tabs now flex-shrink
  toward a readable minimum, the strip switches to tighter gaps/padding above
  ten tabs, labels truncate inside the smaller pills, and the active tab is
  scrolled back into view when the row does have to scroll. no doc change — UI
  density bug fix, tab data contract unchanged.

- **feat(mcp): authorization-code OAuth sign-in (Robinhood Agentic Trading).**
  `Sign in` was device-code-only, so servers that advertise just
  `authorization_code` (Robinhood's trading MCP) failed with
  `mcp_oauth_device_unsupported`. The login mixin now selects the grant from
  discovery metadata and, for auth-code, runs PKCE + dynamic client
  registration, opens the system browser, receives the callback on a loopback
  listener, validates `state`, exchanges the code, and writes the token only to
  the encrypted vault. Added a `robinhood_trading` preset (scope `internal`,
  dedicated-account warning, order tools hinted `external_action`) and taught
  the effect hint that `place_*`/`cancel_*` are external actions. Docs:
  `docs/harness/architecture.md` (OAuth grants + module table),
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(charts): remove the TradingView chart and Pine runtime.** Deleted the
  TradingView embed (`embedded-chart.tsx`), provider (`tradingview-provider.ts`),
  dashboard widget, provider option and `getTradingViewSymbol`; renamed the
  company detail overlay to `asset-detail-chart.tsx` / `AssetDetailChart`
  (it already rendered the native chart). Removed `pine-engine/`, its npm setup
  script, the Python `quant/pine*` runner/repair/report/tools, `/quant/pine`
  router, the `run_pine_script`/`grade_pine_script` tools, the Pine strategy
  venue and its tests. `docs/pine.md` is marked Stale. The TradingView
  **market-scan data source** remains (it feeds prices, not charts).
  docs updated: `docs/NAVIGATION.md`, `docs/ARCHITECTURE.md`,
  `docs/charting-and-orderflow.md`, `docs/pine.md`, `docs/CHANGELOG.md`.

- **fix(charts): neutral chart background and remove the old Chart Workspace.**
  The Charts page no longer tints the canvas green/blue: both the page sheen and
  the chart-glass sheen are neutral white-on-black, so only the price action has
  colour. Removed the redundant **Chart Workspace** surface (`market-workspace`
  tab, panel engine, nav/search/deep-link/SDK entries and i18n keys); the Charts
  tab is the market terminal. Default sidebar shortcuts shift up by one after the
  removal (Journal F8, Alerts F12). docs updated: `docs/ARCHITECTURE.md`,
  `docs/NAVIGATION.md`, `docs/OVERVIEW.md`, `docs/GLOSSARY.md`,
  `docs/DECISIONS.md`, `docs/charting-and-orderflow.md`, `docs/CHANGELOG.md`.

- **chore(licensing): finish the Pine removal across the SDK and notices.**
  Dropped `pine`/`pine_report` from the Python SDK (`sdk/eclipse_data/__init__.py`,
  `__all__`, pyproject description) and its route test, removed `pine-engine/`
  from the desktop payload prune list and SBOM generator, and deleted the AGPL
  carve-out from `LICENSE`, `CLA.md`, `CONTRIBUTING.md`, `README.md`,
  `TRADEMARK.md`, `THIRD-PARTY-NOTICES.md`, `docs/OPEN-SOURCE-READINESS.md`,
  `docs/legal/LEGAL-COMPLIANCE-BLUEPRINT.md`, `docs/monetization.md`,
  `docs/public-readme.md`, `docs/quant-engine.md` and
  `docs/charting-and-orderflow.md`; regenerated `docs/harness/tool-registry.json`
  (1142 tools, Pine tools gone), `THIRD-PARTY-NOTICES.md` and `sbom.cdx.json`.
  docs updated: the files listed above, `docs/CHANGELOG.md`.

- **fix(globe): grey-highlight land mask instead of a photo composite.** The
  photographic relief went from too dark to too bright depending on the ocean
  and ice in frame. The surface is now a pre-rendered **grey land mask** (land +
  borders at controlled luminance) screen-blended with the VIIRS city lights,
  then desaturated so no blue can return. Ocean black, continents readable,
  STANDARD default. docs updated: `docs/investor-eye-workbench.md`,
  `docs/CHANGELOG.md`.

- **fix(globe): recalibrate the dark-Earth exposure.** The first relief composite
  read too bright on a real display. All three pre-baked textures were re-graded
  (darker land, preserved black ocean, city lights kept) and the default moved
  from BRIGHT to STANDARD; BRIGHT is now a modest lift and DIM a true low-light
  preset. No bloom or blue reintroduced. docs updated:
  `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

- **feat(mcp): authorization-code OAuth sign-in (Robinhood Agentic Trading).**
  `Sign in` was device-code-only, so servers that advertise just
  `authorization_code` (Robinhood's trading MCP) failed with
  `mcp_oauth_device_unsupported`. The login mixin now selects the grant from
  discovery metadata and, for auth-code, runs PKCE + dynamic client
  registration, opens the system browser, receives the callback on a loopback
  listener, validates `state`, exchanges the code, and writes the token only to
  the encrypted vault. Added a `robinhood_trading` preset (scope `internal`,
  dedicated-account warning, order tools hinted `external_action`) and taught
  the effect hint that `place_*`/`cancel_*` are external actions. Docs:
  `docs/harness/architecture.md` (OAuth grants + module table),
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(charts): frosted-glass chart frames, square dock.** Each chart pane now
  has the market-workspace glass recipe: a soft local aurora behind the canvas,
  a 38% translucent black tint with `backdrop-filter: blur(18px) saturate(1.35)`,
  and a 1px border, while the canvas stays transparent so the glow reads under
  the candles. The DOM/tape dock and mode selector are square (radius 0); only
  the chart frames are rounded. docs updated: `docs/CHANGELOG.md`.

- **fix(charts): square dock borders.** The DOM/tape wrapper still carried
  `rounded-xl`, and the page glass override used a 2px radius. Both are now 0;
  only the chart workspace and its panes keep rounded glass frames.
  docs updated: `docs/CHANGELOG.md`.

- **feat(investor-eye): AI Analyst in Ask, brighter dark-Earth globe.** The Ask
  overlay gains **MAP** (deterministic, instant) and **AI ANALYST** modes. AI
  uses the shared read-only agent over server-selected events (≤30), requires
  `[E#]` citations, separates observed/background/inferred, and resolves
  citations back to real event ids (invented refs dropped). 503 + Settings link
  when no provider. `OpenAICompatibleProvider` now sends the gateway's
  `x-opencode-session` header, fixing `MissingSessionID`. The globe surface is a
  monochrome VIIRS night-lights + darkened Blue Marble relief composite with
  **DIM / STANDARD / BRIGHT** presets (BRIGHT default), still black, no blue or
  bloom. Tests: `ask-ai.test.ts` (4), provider connection header. docs updated:
  `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

## 2026-11-30

- **polish(charts): quieter borders, square orderflow dock, richer search.** The
  right dock is square (no rounded corners) with a 4% border; Orderflow/Studies
  are underline tabs instead of a filled grey control. `--ct-line` is mixed at
  55% opacity, chart frames use 6% white borders and the glass inset highlight is
  removed, so edges read soft instead of bright. Symbol search now also suggests
  BTC/ETH/SOL/BNB USDC/FDUSD/WBTC pairs, so typing `BTC` returns several
  recommendations alongside the JDDS rows. Tests: 5 files / 22 targeted pass.
  docs updated: `docs/CHANGELOG.md`.

- **fix(charts): 1H panes on Binance and muted control chrome.** Chart timeframe
  `1H`/`2H`/`4H` request Yahoo's `60m`, which had no Binance mapping, so the 1H
  pane showed "No price data"; `binanceInterval('60m')` now maps to `1h` (+ test).
  The timeframe/zoom/pane-count groups lost their bright grey fill: `--ct-hover`
  is near-panel and the groups use a 3% white wash with 10% active buttons.
  Tests: full suite 641 files / 5,675 tests pass, tsc 0.
  docs updated: `docs/CHANGELOG.md`.

- **docs(readme): promote the Discord invite to a top-of-page button.** The small
  shields.io badge is replaced by `.github/assets/join-discord.svg`, a blurple
  button with the Discord mark rendered next to the Download button directly
  under the logo, so the invite is above the fold and carries the same weight as
  the primary CTA. Link unchanged: `https://discord.gg/vR6MPAYcuW`.
  no doc change — landing-page copy only.

- **style(charts): black workspace, glass frame only around the charts.**
  The chart workspace row and grid are now black, so the page aurora no longer
  shows as a blue field behind the panes. Rounded corners are reserved for the
  chart frame (main card and each multi-timeframe pane, `rounded-xl`/`rounded-lg`
  with an inset glass highlight); the header, draw strip, rails, DOM/tape and
  status bar are square. The draw strip is black like the header. Values and Liq
  are also reachable from the draw strip, not only inside the dock.
  docs updated: `docs/CHANGELOG.md`; no architecture change.

- **docs(landing): Discord community link on the GitHub landing page.** The
  GitHub Pages landing page is `site/index.html` (not the README), so the invite
  is now a `Join the Discord` hero button (Discord mark, blurple), a footer link
  and a footer sentence, plus a README badge/nav item/Open-source bullet — all
  pointing at `https://discord.gg/vR6MPAYcuW`. `pages.yml` republishes only on a
  push to `main` touching `site/**`. no doc change — landing-page copy only.

- **feat(charts): multi-timeframe workspace, Values and Liquidations panels.**
  The header now switches between 1, 2 and 4 charts (`panes` persisted in the
  layout); each extra pane has its own timeframe select and bars subscription,
  with the primary pane keeping drawings/orderflow and the shared zoom controls.
  The orderflow dock gains **Values** (POC/VAH/VAL, top HVN, LVN, buy/sell split)
  and **Liq** (public Binance futures `!forceOrder@arr` WebSocket, normalized
  live, notional summary, honest empty/error states). No key, no simulated
  events. Tests: values/liquidations 6, orderflow panel 8, layout panes.
  docs updated: `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **fix(charts): pointer-aligned crosshair, bounded pan, eased zoom, frosted panels.**
  The crosshair vertical line now sits at the pointer x (the time label still
  names the nearest bar), and drawing anchors interpolate between bars so lines
  track the pointer. Panning is clamped so the oldest view is a full screen of
  history and only 10% future space is allowed — the chart can no longer be
  dragged into an empty future or past. Zoom is an interruptible 120 ms eased
  animation (reduced-motion aware), wheel ticks accumulate against the animation
  target, and the live edge stays pinned. The viewport inverse (`indexAtX`) now
  matches `xForIndex` for non-zero offsets, so panned/future slices render their
  real candles instead of a blank plot. The DOM/tape column, draw strip, status
  bar and rails use the Eclipse frosted-glass classes again (translucent tint +
  blur) with rounded 12–14px corners, and the page is translucent over the app
  background so the frost is visible; only the canvas stays opaque for contrast.
  Tests: canvas 13, charts 22, catalog 4. docs updated:
  `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **fix(desktop): RUNTIME_UNAVAILABLE — the desktop no longer marks its own
  harness as remote.** `channelEnv()` exported `HARNESS_PY_URL` pointing at the
  channel's loopback port, but the runtime-target rule added the same day
  treats ANY explicit URL as an operator-declared target and refuses to spawn
  locally (`shouldSpawnLocalRuntime`). Result: the stable/dev desktop never
  started Python and every request answered "install the runtime". The channel
  env now sets only `HARNESS_PY_HOST`/`HARNESS_PY_PORT` (which resolve to the
  same URL), so the runtime spawns again and a real operator `HARNESS_PY_URL`
  override still survives. Verified on Stable 0.4.32: harness 8767 boots and
  serves. Tests: `src/lib/harness/channel-env.test.ts` (1) plus the updated
  `src/lib/desktop/channels.contract.test.ts` contract. no doc change — bug
  fix, contracts unchanged.

- **feat(charts): themed terminal chrome, usable drawing rail, searchable symbols.**
  The Charts page now takes its surfaces from Eclipse theme tokens
  (`--background`, `--card`, `--border`, `--foreground`, `--muted-foreground`)
  instead of fixed Tradoor hex values, so light/dark themes follow the app. The
  redundant brand/clock strip and the Crypto quick-pick group were removed. The
  draw rail is now icon-only and adds **ray, arrow, note, long position and short
  position** (2R auto-target) to trend/level/time/box/fib/measure; the canvas
  engine creates and renders all of them. +/− and wheel zoom now use fixed
  factors, keep the live edge pinned while at the live edge, show the bars-in-view
  readout, and the wheel keeps the cursor anchor when scrolled back. Symbol search
  merges JDDS with a local crypto/equity catalogue and shows popular/matches, a
  "Chart <SYM>" fallback and an empty state — so typing `BTC`, `AAPL` or an
  unknown ticker always produces recommendations. Tests: `symbol-catalog.test.ts`
  (4). docs updated: `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **feat(investor-eye): God's Eye parity pass — black surface, real night
  globe, satellites, flights, imagery, Ask the Map, header hidden.** Removes the
  blue/glow map surface and the surface toggle; the 2D fill is neutral
  `#0b0d10` with hairline borders. The globe now uses a bundled NASA VIIRS
  Earth-at-Night texture, neutral country outlines, no atmosphere/bloom and a
  slow idle rotation. Adds CelesTrak TLEs + SGP4 satellite positions (15-s
  browser updates), an OpenSky aircraft sample, NASA GIBS recent imagery, and a
  deterministic Ask-the-Map parser that enables layers/highlights from observed
  data. The app TopBar is hidden on Investor Eye; the desktop tab strip and window
  controls remain so the window can still be moved, minimised and closed.
  Deliberately excludes
  cameras, RF/SDR, cockpit, transit and sketch mode. Tests: `satellites.test.ts`
  (4), `flights.test.ts` (2), `ask-map.test.ts` (5); map-skin expectations
  updated. Adds `satellite.js`, regenerates `sbom.cdx.json` /
  `THIRD-PARTY-NOTICES.md`, and re-pins the `stock-chat` size ratchet for the
  per-page header rule. docs updated: `docs/investor-eye-workbench.md`,
  `docs/CHANGELOG.md`.

- **feat(charts): Tradoor-style DOM + tape terminal, live Binance book/tape.**
  The Charts right column is now a flat, dense terminal panel: a six-column DOM
  ladder (traded volume, bids, sold, price, bought, asks) with a footer
  (Vol / Δ / Range / Spread) and a time & sales tape underneath, 16px rows and
  1px separators. A new `/api/orderflow/live` proxies Binance's public
  `/api/v3/trades` and `/api/v3/depth` for crypto pairs, so the DOM and tape are
  populated on a fresh install without the collector (polled every 4s); stored
  prints still drive equities. The page hides the global app header, adds a
  Tradoor-style terminal strip (brand / charts / hotkeys / server / clock), and
  uses flat `#0a0b0d` panels with square corners via a page-scoped stylesheet.
  Layout and interaction are reimplemented from the Tradoor terminal's public
  UI (AGPL-3.0) — no code was copied. Also stubs satellite.js's WASM barrel in
  `next.config.ts` so the webpack build no longer pulls `node:module` /
  `node:worker_threads`; the pure-JS SGP4 path is all Investor Eye uses.
  Tests: `charts-dom.test.tsx` (4). docs updated:
  `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **feat(charts): Binance candles + a true full-window terminal page.** Crypto
  symbols (`BTC`, `BTCUSDT`, `ETH-USD`, …) now resolve through Binance's public
  `/api/v3/klines` (no key) before Yahoo, so intraday candles carry real base-
  asset volume instead of Yahoo's zero-volume rows
  (`src/lib/chart/providers/binance-klines.ts`, wired into `/api/price-history`
  and its background refresh; source label `binance` in the freshness helper).
  The Charts tab now hides the global app header and mobile bottom padding so
  the chart owns the whole window, the page chrome is tighter (1px gutters,
  smaller radii), and the header offers BTC/ETH/SOL quick picks that switch the
  market to CRYPTO. Tests: `binance-klines.test.ts` (8). docs updated:
  `docs/charting-and-orderflow.md` §8.10, `docs/CHANGELOG.md`.

- **feat(charts): flowsurface-style orderflow dock (tape/ladder/TPO/big/depth).**
  The Charts page's right column is now a two-mode panel — the orderflow dock
  (the flowsurface pane) and the indicator/study settings — inline from `lg` and
  an overlay below it. The dock reads real stored prints from the new
  `GET /api/orderflow/trades` and computes a taker tape, price ladder, 30-minute
  TPO profile (POC + 70% value area), big prints (≥ $100k notional) and a flow
  summary (delta, buy share) in the pure `src/lib/orderflow/tape.ts`. The ladder
  prefers a real book from the new `GET /api/orderflow/depth` and states when the
  venue stores none; the Depth tab is explicitly unavailable without snapshots.
  Draw-strip buttons (Tape/Ladder/TPO/Big) and the Studies rail now open the
  matching tab; every empty state names what is missing. Also: header +/− now
  keeps the live edge pinned instead of scrolling the newest bars away, and the
  Reset button resets the viewport only (it no longer wipes timeframe/studies).
  Tests: `tape.test.ts` (8). docs updated: `docs/charting-and-orderflow.md`
  §8.10, `docs/CHANGELOG.md`.

- **feat(investor-eye): opt-in live AIS, curated submarine cables, and a working
  PortWatch date query.** Adds an AISStream provider (key stored in the existing
  encrypted Settings vault; `AISSTREAM_API_KEY` also accepted) and
  `/api/investor-eye/ais`, which samples 12 chokepoint boxes for 12 seconds,
  dedupes by MMSI and labels the result as a sample. Adds a curated
  ~30-system/~70-landing submarine-cable catalogue with antimeridian-safe line
  segments (`cables-data.ts`), plus `cables` map layer and Deep-pane summary;
  deliberately not TeleGeography, which is NonCommercial. Fixes the PortWatch
  daily query: ArcGIS requires `returnGeometry=false`, lowercase `date '...'`
  literals, and rejects `orderByFields=date`; the proxy now fetches daily rows in
  chunked id queries ordered by `ObjectId DESC`, trims locally, and falls back to
  per-id queries only for missed ids. The AIS key is editable inline in
  Settings → Investor Eye (`InvestorEyeKeyProviders`), not only via env. Tests:
  `ais.test.ts` (4), `cables.test.ts` (4). docs updated:
  `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

- **test(host): prove the scheduled automation fires on the always-on host.**
  `HOST_SMOKE_SCHEDULE=1 npm run host:smoke:front-door` creates a one-time
  automation through the Next proxy, waits for the host scheduler to fire it on
  wall clock, and asserts the execution completed with a run id
  (`notification queued`) and that both the projects and automation-status
  routes return 503 after the host stops. `HOST_SMOKE_SCHEDULE_AGENT=1` schedules
  a real agent brief (provider-provisioned hosts) and fails honestly on
  `PROVIDER_TIMEOUT` when the model does not answer. Also: an explicit
  `HARNESS_PY_URL` now disables local spawn even on loopback
  (`shouldSpawnLocalRuntime`), so the 503 is a real unavailable state.
  Tests: `runtime-target.test.ts` (6). docs updated:
  `docs/harness/headless-host.md`, `docs/CHANGELOG.md`.

- **test(host): prove the Next front door against the always-on host (W27).**
  `npm run host:smoke:front-door` copies the vault to a scratch dir, starts the
  headless host on 8790 and Next on 3055 with `HARNESS_PY_URL` + the operator
  token, calls `/api/harness/projects` through the proxy (200), stops the host
  and asserts the same route returns 503 instead of spawning a local runtime.
  `HOST_SMOKE_AGENT=1` adds one real model turn through the front door:
  `status: completed`, `output: "pong"`. Also: `ensurePythonRuntime()` now
  refuses to spawn a local runtime when `HARNESS_PY_URL` is remote
  (`shouldSpawnLocalRuntime`), preventing split-brain. Tests:
  `runtime-target.test.ts` (6). docs updated: `docs/harness/headless-host.md`,
  `docs/CHANGELOG.md`.

- **test(host): add the always-on end-to-end smoke test (W27 gate).**
  `scripts/host-smoke.js` / `npm run host:smoke` starts the real headless runtime
  on an isolated temp DB, checks `/health/live`, proves the operator gate with a
  non-loopback Host header (no token 403, wrong token 403, vault-backed host
  token 200, `HARNESS_AUTH_SECRET` fallback 200), stops the host and asserts the
  call now fails ("the remote runtime did not respond."). Captured run:
  healthy ? 403/403/200/200 ? unreachable ? passed. docs updated:
  `docs/harness/headless-host.md`, `docs/CHANGELOG.md`.

- **feat(investor-eye): add maritime flow and infrastructure layers, and remove
  the glow pass.** New keyless IMF PortWatch proxy
  (`/api/investor-eye/maritime`) normalizes daily chokepoint and top-port transit
  calls, 7d vs prior 7d, status, industries and annual vessel context; a new
  Maritime rail pane pairs it with nearby observed event counts. Added a curated
  ODbL datacenter + hydro-dam catalogue, two map layers, and a Deep-pane
  infrastructure summary (TeleGeography cables deliberately omitted:
  NonCommercial). Also removed the map point/geo shadow bloom, globe critical
  rings and neon panel shadows; heat opacity is calmer. Ports/chokepoints are
  visible on the map by default, with the same no-fabrication contract.
  Verified in the actual stable desktop window after
  `npm run desktop:refresh` (release `L9LV32OtwtyKZVlt7AJKG`): Maritime pane,
  datacenter/dam map layers, and the Deep infrastructure summary all render
  with live data. PortWatch returned daily rows for only part of the 52 nodes;
  the rest show labelled nearby-event pressure, not estimated flow.
  docs updated: `docs/investor-eye-workbench.md`, `docs/CHANGELOG.md`.

- **feat(host): vault-backed remote operator token.** The desktop resolves the
  runtime operator token as `HARNESS_RUNTIME_OPERATOR_TOKEN` (real env or the
  encrypted provider-key vault, applied at boot/save) ? `CRON_SECRET` ?
  `HARNESS_AUTH_SECRET`, and the Python runtime validates the same three with
  constant-time comparison. A remote bind counts as configured with any of them.
  Tests: `runtime-auth.test.ts` (4), `runtime-target.test.ts` (+3 assertions),
  `test_operator_token_precedence_w27.py` (5). docs updated:
  `docs/harness/headless-host.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/CHANGELOG.md`.

- **feat(investor-eye): rebuild the surface as a full-bleed God's Eye HUD.**
  The previous workbench still read as a dashboard: a framed map, card panels,
  and a side column squeezing the globe. This pass replaces the page shell with
  a sensor-console grammar taken from the shipped GEV screenshots — full-bleed
  glow map, vertical icon rails, floating glass panels, HUD reticle/corner
  brackets/edge ticks, live UTC and event telemetry, and a bottom command dock
  with a real severity histogram. Panels now retire each other below 1180px so
  the map never collapses. Added the glow surface as the default, a visible
  top-signal card, layer postures (MACRO/ENERGY/TRADE/RISK/BOOK), names/field
  toggles, economic-metric control, hover coordinates, and provider-copy
  de-duplication in the ranked signal board. Added HUD screenshots under
  `docs/media/`. docs updated: `docs/investor-eye-workbench.md`,
  `docs/CHANGELOG.md`.

- **feat(context): send provider cache hints, degrade safely, show the code
  chip.** OpenAI-compatible runs receive the plan's cache key as
  `prompt_cache_key` (`extra_body`); a rejected hint is dropped once, emits
  `prompt.cache.degraded`, and the call retries without it (never after text
  streamed). Google explicit caching is opt-in above an 8k-char prefix and falls
  back to implicit, recording the reason on `prompt.cache.explicit`. The Runs
  panel shows a `code ? N tool calls` chip derived from real `codeMode` records
  (`lib/canvas/run-insights.ts`). Tests: `test_prompt_cache_hints_w25.py` (8),
  `run-insights.test.ts` (4). docs updated: `docs/model-connections.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`; size pin
  raised.

- **feat(agent): code-first execution, layered context, gallery and always-on host
  (W24-W27).** W24: `executionProfile` with a `code_first` research agent, a
  prompt directive, a collapsed read-only tool menu (dispatch keeps the full
  allowlist), a one-shot nudge after three tool calls, and
  `run.timings.codeMode`. W25: the prompt is ordered L0-L4, `prompt.plan.layers`
  reports five layers, and Anthropic breakpoints sit on the real L0-L2 ends plus
  the L3 history tail (never the turn). W26: a bundled offline gallery,
  `/plugins/registry/{id}/preview` (manifest + checksum, no install) and a
  Gallery panel with review/install-disabled states. W27: `python/harness/host/
  service.py` (Windows task + hardened systemd unit), online SQLite
  backup/verify/restore with a SHA-256 manifest, and a runtime-target resolver
  that never falls back from a remote host to local. Tests:
  `test_code_mode.py` (+4), `test_run_timings.py` (+2), `test_prompt_cache_plan.py`
  (+3), `test_context_channel.py` (+1), `test_plugin_gallery_w26.py` (4),
  `plugins-gallery.test.tsx` (5), `test_host_service_w27.py` (5),
  `test_host_backup_w27.py` (5), `runtime-target.test.ts` (5). docs updated:
  `docs/harness/headless-host.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/model-connections.md`, `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **test(context): pin the overflow-retry case to the current budget.** The
  recovery test used `threshold=17` from when the base budget kept ~20 turns;
  the current budget keeps ~15, so the first attempt fit and the retry path was
  never exercised. Threshold 14 sits between the base (~15) and tightened (~11)
  budgets, so the test again proves `context.retry` fires once and succeeds.
  No product change — test-only. docs updated: `docs/CHANGELOG.md`.

- **feat(investor-eye): rebuild the page as a geospatial investment workbench.**
  REA'd `bilawalsidhu/gods-eye-view` (v0.3.0, 34-layer manifest, pure analyst
  engine, bounded world packet, feed-state vocabulary, one-line command planner,
  versioned share codec, MCP catalog) and translated the transferable patterns
  into Eclipse rather than copying its Cesium/cockpit stack. The page now has a
  persistent vertical layer rail with group solo/search/heat intensity, a map
  that keeps the centre column, a scope-aware timeline, and a four-pane analysis
  rail (Brief / Exposure / Selection / Deep / Sources). New deterministic engines:
  country exposure rows, ranked explainable signals, six observed channel
  scenarios, portfolio-country weights, focus-radius filtering and a geodesic
  map ring. Added a ⌘K command palette over layers, countries, events, scope and
  view. No fabricated data: quiet/unavailable states remain explicit and the
  composite's inputs are printed in the table. Tests: 11 new exposure cases,
  focus-ring/heat-intensity map cases, and server-rendered component cases;
  `tsc` and the 36-file investor-eye suite (495 tests) pass.
  docs updated: `docs/investor-eye-workbench.md` (new REA + specification),
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(charts): flowsurface-style rails and settings on the Charts page.** The
  symbol rail now shows live prices and % change for every watchlist item
  (batched quotes, deduped), the header carries the market badge, and the studies
  rail exposes the active indicator's numeric inputs (period, std-dev, …) so
  indicators are configurable instead of fixed defaults. Both rails remain
  overlay drawers below `2xl`/`xl`. Tests: charts rails/header (7) still pass.
  docs updated: `docs/charting-and-orderflow.md`, `docs/CHANGELOG.md`.
- **feat(charts): footprints from stored prints (query + canvas clusters).**
  Adds `GET /api/orderflow/footprints` (symbol/timeframe/window → bucketed
  columns via the shared orderflow core, tick derived from observed prints,
  bounded at 120k trades / 400 columns) and a capability-gated **Footprint**
  toggle in the Draw strip. The canvas draws per-candle bid/ask cells split by
  side, per-column POC, length normalised to the visible max, **coalesced price
  rows** when a tick is sub-pixel (text only when the row and column are big
  enough), and fades candle bodies to keep the clusters readable. Short series
  now fit the plot width instead of hugging the right edge. Tests: footprint
  query 6, renderer cluster 1. Docs updated:
  `docs/charting-and-orderflow.md` §8.9/§8.10, `docs/CHANGELOG.md`.
- **feat(charts): visible-range volume profile + the orderflow data pipeline (P0).**
  The canvas engine now draws a visible-range **volume profile** from candle
  volume (the approximation flowsurface documents): volume spread across each
  bar's low..high, buy/sell by direction, POC + 70% value area → VAH/VAL, labelled
  `VP · candles`, with a persisted **Profile** toggle in the Draw strip. Adds the
  orderflow storage the footprint/DOM/tape panes need: `TradeTick` +
  `DepthSnapshot` Prisma models (pushed), `POST /api/orderflow/ingest` (bounded,
  deduped), `GET /api/orderflow/capabilities` (the rail's honest gate), pure
  Binance normalizers/stream framing, and an **opt-in** collector
  (`BE_ORDERFLOW_COLLECTOR=1`, `BE_ORDERFLOW_SYMBOLS=…`) that batches prints/books
  into JDdS. Tests: profile 5, orderflow normalize/stream 8. Docs updated:
  `docs/charting-and-orderflow.md` §8.9/§8.10, `docs/CHANGELOG.md`.
- **feat(charts): replace the Charts page renderer with a native canvas engine.**
  The page no longer uses ECharts. `src/lib/chart/canvas/` now owns the pixels:
  pure scales (linear/log/percent, nice ticks, precision formatting), a
  width-aware UTC time axis with day/month/year major boundaries, pane/bar
  geometry with device-pixel candle widths, a single-pass renderer (grid, axes,
  candles/OHLC/line/area, volume, indicator panes + overlays, live price line and
  pill tag, crosshair with price/time tags, hovered-bar OHLC legend) and an
  imperative engine (DPR sizing, wheel zoom anchored at the cursor, drag pan,
  double-click reset, `+ − 0 L`, viewport/pane callbacks). `CanvasChart` hosts it
  with ResizeObserver, splitters and honest loading/empty states. Tests: engine
  math 13, renderer 4, host 3. The same engine now also has a drawing layer
  (trend/ray/level/time/box/fib/measure) with hit-test select, drag-to-move,
  Delete and the shared per-symbol drawing document; the page restores the Draw
  strip. Rails become overlays below `2xl`/`xl` so the plot is never squeezed,
  the symbol combobox no longer auto-opens over the chart, the floating chat
  dock is hidden on this page, crowded time labels are thinned and the live tag
  follows the candle direction.
  docs updated: `docs/charting-and-orderflow.md` §8.9/§8.10, `docs/CHANGELOG.md`.
- **feat(charts): wire the bar-unit viewport and resizable panes (C1).**
  `EclipseChartProvider` now owns a `HorizontalWorld`: `getViewport`,
  `setViewport`, `zoomViewport`, `goToLive` and `onViewport`; every `dataZoom`
  converts percent↔world through `src/lib/chart/viewport.ts`, a **resize keeps
  px-per-bar** instead of stretching the window, and zoom is exponential. The
  page gains Live / + / − controls and `+ − 0 L` hotkeys. Panes are resizable:
  `getPaneLayout`/`setPaneHeight`/`onPanesChanged` plus a draggable splitter
  overlay in `ChartWidget`, with shared clamps and boundary maths in
  `src/lib/chart/panes.ts`. Tests: viewport 9, panes 5, header/rails 7.
  Remaining: horizontal split tree for multi-chart (C4), orderflow panes
  (C3–C5, needs P0).
  docs updated: `docs/charting-and-orderflow.md` §8.9, `docs/CHANGELOG.md`.
- **feat(charts): ship the Terminal Charts page (C0 + C1/C2 slice).** New
  `charts` tab placed directly under the Agent and above Dashboard, with a
  saved-order migration so existing navs get it in the right place. The page
  composes the existing `ChartWidget` and adds: a symbol rail (shared
  watchlist), header (search, quote, timeframes, chart type, indicators,
  templates), sticky O/H/L/C legend, drawing strip (cursor/trend/level/box/fib/
  measure/text), studies rail (indicators always; orderflow studies only when
  `/orderflow/capabilities` reports trades/depth — no dead toggles), status bar
  (source, bars, last bar, update age, errors) and `1–7` timeframe hotkeys.
  Layout persists to localStorage immediately and to JDdS via
  `GET/PUT /api/charts/layout`. Adds the bar-unit viewport maths
  (`src/lib/chart/viewport.ts`) ready to drive the provider, and the Python
  orderflow core (`python/harness/orderflow/`) mirroring the TS core. Tests:
  viewport (7), layout/store (8), header/rails SSR (7), shell migration (2), Python
  orderflow (12). Remaining: resizable pane tree + provider viewport wiring
  (C1), orderflow panes (C3+, needs the trade/depth engine).
  docs updated: `docs/charting-and-orderflow.md` §8.9, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.
- **docs(charting): plan the Terminal Charts page and the chart UX overhaul.**
  New `charts` tab in Terminal placed directly after the Agent and before
  Dashboard; a page spec (left symbol rail, resizable pane tree, studies /
  orderflow rail, honest status bar), a 13-row existing-vs-target UX table
  grounded in flowsurface methods, the exact wire-up checklist (`app-tabs`,
  `sidebar/config`, i18n, palette, deep links, keep-alive, SDK/mobile nav,
  guards), a persisted layout/template document, performance budgets, and
  phases C0–C5. C0 (tab + page skeleton + one chart) is independently shippable.
  docs updated: `docs/charting-and-orderflow.md` §8, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`.
- **docs(charting): analyse flowsurface end-to-end and specify Eclipse's
  orderflow build.** Read the whole of `flowsurface-rs/flowsurface` (221 Rust
  files, 110,672 lines: `indicator-engine` Apache-2.0, `exchange` MIT, `data`
  and `src` GPL) and recorded the transferable methods — tick-safe units,
  bar-unit viewport (`HorizontalWorld`/`XAxis`, exponential cursor zoom),
  tick-axis stride selection, trade→bucket aggregation, footprints
  (nearest-vs-side binning, per-kind cluster scaling, diagonal imbalance),
  POC/naked-POC lifecycle, volume profile/value area, TPO, historical-DOM RLE +
  grid ring, ladder/tape retention, the committed/working indicator runtime
  with static warmup, and the MIT/Apache vs GPL licence boundary. Added
  `docs/charting-and-orderflow.md` (current-state inventory, capability matrix,
  data model, HTTP/tool contracts, renderer plan, six-phase plan, module map,
  constants). Landed the executable core of the plan as
  `src/lib/chart/orderflow/` (`units.ts`, `footprint.ts`, `profile.ts` + 21
  vitest cases) so the Python engine has one definition of "identical numbers".
  docs updated: `docs/charting-and-orderflow.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; no behavioural doc change elsewhere — no existing
  contract, route or schema changed.
- **fix(canvas): use the client-safe automation client in the dock panels.**
  `dock-panels.tsx` imported `automation-client`, which pulls the server-only
  `python-runtime` → `settings` → `db` → `better-sqlite3` chain into the client
  bundle; the live desktop UI failed to compile with `Module not found: Can't
  resolve 'fs'`. It now uses `automation-browser.ts` (fetch-only), which
  unblocked the running-window verification of the inline diff rows. No doc
  change — internal import fix.

- **fix(charts): unblock the advertised `chart_annotate` tool.** The agent
  surface declared `chart_annotate` twice (one stray line) and no authorizer
  layer admitted it, so it was advertised-but-dead. Removed the duplicate and
  admitted the handler-validated local write in `_ADMIT_LOCAL_WRITES`; the
  published registry manifest was regenerated (`npm run eval:registry`).
  docs updated: `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`.

## 2026-11-29

- **feat(canvas): make the Files tab a collapsible tree with inline editing.** Flat
  relative paths are shaped into folders by `lib/canvas/file-tree.ts` (directories
  first, natural name order, aggregated size/file count, unsafe paths dropped),
  rendered as an accessible `role="tree"` with depth indentation and
  `aria-expanded` toggles. Opening a file now opens an editor: Save/Revert,
  dirty/saved state, and a truncated file stays read-only. Saves use a new
  operator-gated `POST /projects/{id}/workspace/file` that calls the SAME
  workspace writer as the agent, so the listing and disk agree. Tests:
  `file-tree.test.ts` (7), `dock-panels.test.tsx` (+3),
  `test_project_workspace_files_api.py` (+3). docs updated: `docs/canvas.md`,
  `docs/harness/langalpha-improvement-plan.md`,
  `docs/harness/langalpha-comparison.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(chat): inline edit diffs and diagnostics in the tool row.** A file
  edit now opens with its bounded red/green diff in the row that made it
  (Hermes-style), with `+N/−M`, `N errors` and the diagnostics list; the turn's
  change card is a compact summary. Every code event carries the executing
  `toolCallId` (task-local `ContextVar`), `code_edit` finally publishes its
  change as `fs.code_edit.applied`, `fs.*` previews may carry bounded redacted
  diagnostics, and `tool_detail` names the files for the edit tools. New
  preference `ChatAppearance.showDiffs` hides the code but keeps counts and
  diagnostics. docs updated: `docs/harness/architecture.md`,
  `docs/chat-ui-audit.md`, `docs/CHANGELOG.md`.

- **chore(ci): stop duplicate push runs on branches; the gate is unchanged.**
  `ci.yml` and `oss-preflight.yml` now run on a push to `main` and on every
  pull request instead of every branch push, so each Dependabot/feature branch
  stops producing two identical CI runs (one `push`, one `pull_request`) and
  therefore two sets of check marks per commit. No gate was removed and no step
  made advisory: the PR run still reports both required contexts
  (`typecheck · lint · unit · python · evals`, `python suite (windows)`) and the
  `protect-main` ruleset still enforces them, so a real failure — the size-budget
  overrun, SBOM drift, the flaky Windows test — still fails the merge. docs
  updated: `docs/DEPLOYMENT.md` (drift-watch triggers), `docs/OPEN-SOURCE-READINESS.md`,
  `docs/harness/failure-recovery.md`, `docs/CHANGELOG.md`.

- **feat(context): add provider cache points and multi-breakpoint Anthropic
  markers.** The cache plan now names every point a provider exposes
  (`cachePoints` in `prompt.plan`/`prompt.cache`): Anthropic applies up to four
  `cache_control` breakpoints across the stable head and run-frozen blocks,
  OpenAI-compatible rows report `prefix` (automatic prefix caching), and Google
  reports `implicit` (Gemini implicit caching; explicit cached content is not
  created). Unknown providers still get no marker. Tests:
  `python/tests/test_prompt_cache_plan.py` (10). docs updated:
  `docs/model-connections.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **docs(readme): logo-only header + six authored flow diagrams.** The public
  README's banner art is gone: the header is now the wordmark alone, shipped as
  two theme recolours (`logo-on-{dark,light}.png`) and selected with
  `<picture>` + `prefers-color-scheme`, because the mark is white-on-transparent
  and GitHub renders READMEs on both themes. The positioning sentence is real
  text under the logo instead of baked into a bitmap. Six generated figures
  (`loop`, `one-turn`, `math`, `governed-order`, `provenance`, `two-tiers`) replace
  the ASCII loop sketch and four blocks of prose, on one visual grammar: lime
  marks exactly one guarantee per figure, dashed outline is a scope or the
  rejected path, mono gutter annotations argue rather than label. New
  `scripts/make-readme-diagrams.js` + `npm run docs:readme-diagrams[:check]`
  author the SVG and export the PNG with sharp — never a hand-edited bitmap.
  Copy moves from the LangAlpha README: duelling convictions in "What it is",
  quoted prompts in the Use table, bold benefit-first lead-ins, alt text as the
  thesis sentence, and a Demo-vs-Armed comparison table that replaces four
  paragraphs of trading rules. Deleted `.github/assets/readme-hero.{svg,png}`.
  docs updated: `docs/public-readme.md` (§1 order, §3 header rule, new §3a figure
  grammar, claim rows, copy rules 8-9), `docs/NAVIGATION.md`, `docs/CHANGELOG.md`.

- **feat(context): widen compaction presets to eight window bands.** The preset
  ladder now covers 100K/128K/200K/272K/400K/500K/640K/750K, each with its own
  verbatim tail and summary reserve; `preset_for_window` still picks the largest
  band that fits. Tests: `test_context_presets.py` + `test_context_budget.py`
  (18). docs updated: `docs/NAVIGATION.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`; size pin +4.

- **feat(host): add the opt-in Windows headless runtime profile (W18).**
  `python -m harness.host.headless` / `npm run host:headless` runs the SAME
  `harness.main:app`, automation scheduler and channel gateway with no desktop
  window. It is off unless `HARNESS_HEADLESS=1`, binds loopback by default, and a
  remote bind requires `HARNESS_HEADLESS_ALLOW_REMOTE=1` plus
  `HARNESS_AUTH_SECRET` with auth not off; `--print-config` prints the plan
  without starting. Tests: `python/tests/test_headless_host_w18.py` (5). docs
  updated: `docs/harness/headless-host.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): gate public share links beyond loopback (C12).** Loopback
  access is unchanged; beyond it, `/share/{token}` and its comment route deny by
  default: the Host header must be in `HARNESS_SHARE_ALLOWED_HOSTS` (exact,
  comma-separated) and the caller must have a verified identity, otherwise
  `SHARE_HOST_NOT_ALLOWED` (403) or `SHARE_AUTH_REQUIRED` (401). The peer address
  is checked first, so a spoofed Host cannot bypass loopback. Tests:
  `python/tests/test_share_access_c12.py` (6) + sharing suite (21). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(market): explicit live / delayed / unavailable source labels.** Every
  provider descriptor now derives `dataStatus` + `dataStatusReason` from adapter
  availability, credential state and declared timeliness (`market/providers.py::
  data_status`): `realtime` → live, `delayed`/`eod`/`reference` → delayed, and
  missing adapter/credential/declared cadence → unavailable (never guessed live).
  Tests: `python/tests/test_market_data_status_w21.py` (5). docs updated:
  `docs/data-sources.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(models): add the per-provider runtime-context channel.** The per-run
  context block keeps its cache-safe slot but its message role now follows the
  provider (`model_runtime/context_channel.py`): `developer` for OpenAI/Responses,
  `system` for Anthropic/GLM, `user` for an unknown OpenAI-compatible gateway; a
  catalog read failure falls back to `system`. Tests:
  `python/tests/test_context_channel.py` (5). docs updated:
  `docs/model-connections.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): add the channel picker to the Share panel.** The panel selects
  Slack/Discord/Telegram plus a destination, calls `/shares/{id}/deliver`, and
  reports the fresh 7-day URL or the provider refusal; it names the
  `HARNESS_SHARE_BASE_URL` requirement and loopback refusal in the form.
  Tests: `share-panel.test.tsx` (8). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; frontend only, no size change.

- **feat(trading): paper-first Webull and moomoo adapters.** Both are registered
  as demo-only broker kinds (`modes/execution_modes=("demo",)`) backed by an
  offline, deterministic paper book (`trade/adapters/paper_us.py`) persisted under
  `HARNESS_PAPER_DIR`: preview, market fill, resting limit, cancel, magic-scoped
  kill switch, close, order status and deals. Quotes are the connection's declared
  `prices` (never fabricated live data); `account()["mode"]=="demo"` and
  `paper:true` make the live/mandate gates refuse live. Live provider APIs remain
  partner-gated. Tests: `python/tests/test_paper_brokers_w20.py` (7) + broker
  suites (68). docs updated: `docs/trading.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): deliver a fresh share link to a channel.** New operator-gated
  `POST /shares/{id}/deliver` mints a FRESH 7-day read-only link (the original
  token is never stored) and sends its absolute URL plus the artifact name through
  the existing channels service. `HARNESS_SHARE_BASE_URL` must be reachable by
  recipients; a loopback-only value is refused and an absent channel layer is
  `CHANNELS_UNAVAILABLE`. A provider failure returns `success: false` with its
  reason. Tests: `python/tests/test_sharing.py` (15). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(models): persist and replay reasoning traces across turns.** New
  `model_runtime/reasoning_replay.py` stores each Responses/Anthropic response's
  opaque reasoning items per session + provider + wire style
  (`HarnessReasoningTrace`) and merges the latest trace into the last assistant
  history message before the next turn when the style matches. A mismatch is
  dropped with a named reason, never coerced; only sessions with an id are
  persisted; an oversized trace is dropped rather than truncated;
  `HARNESS_REASONING_REPLAY=off` disables saving and replay. Tests:
  `python/tests/test_reasoning_replay.py` (8). docs updated:
  `docs/model-connections.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **docs(site): add the verified prompt gallery.** New `docs/gallery/prompts.json`
  lists verified example prompts with their expected artifacts and journey links;
  the docs generator renders it as a page (`"gallery"` in `docs/site.json`), only
  publishing `verified: true` entries with at least one expected artifact and
  dropping unsafe journey links. The Markdown renderer now closes a fence only on
  a run at least as long as the opener, so a prompt containing ``` cannot break
  out. Tests: `python/tests/test_docs_site.py` (9). docs updated:
  `docs/README.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): add the annotation comment-thread panel.** A **Comments (N)**
  button on the history chart lists the symbol's annotations with comment counts;
  selecting one opens `annotation-thread.tsx`, which lists the thread and adds a
  comment under the same source-or-opinion rule, then refreshes the mark label
  (`label · N`). It reuses the existing
  `GET/POST /charts/annotations/{id}/comments` routes. Tests:
  `src/components/charts/annotation-thread.test.tsx` (3) and
  `annotation-picker.test.ts` (6). docs updated: `docs/chart-engine.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; no size change (frontend only).

- **feat(plugins): install bundle skills as draft and activate explicitly.**
  `skills/bundle_install.py` runs the bundle's `skills/<slug>/` trees through the
  existing skill pipeline (normalize, content-scan, staged commit, trust root)
  with `author=bundle:<id>` and `status=draft`; `install.json` records the bundle
  id/source and draft state. `POST /plugins/bundles/skills/{id}/activate` (and an
  Activate button in the import result) flips one skill to `enabled`, re-baselines
  the trust hash and reloads the registry. A quarantined skill is refused; a
  bundle whose skills all fail is reported by name. Tests:
  `python/tests/test_bundle_skills_w17.py` (4),
  `python/tests/test_plugin_bundle_import_w17.py` (9) and
  `src/components/screens/plugins/plugins-import.test.tsx` (3). docs updated:
  `docs/harness/plugin-platform.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): annotation-level comments.** A comment can attach to one chart
  annotation (`ChartAnnotationComment`), with the same source-or-opinion rule;
  `chart_annotate` gains `comment`/`comments`, the runtime exposes
  `GET/POST /charts/annotations/{id}/comments`, and `ChartAnnotation.commentCount`
  is returned with the list so the ECharts mark label shows `label · N`.
  Tests: `python/tests/test_chart_annotations.py` (10) and
  `src/lib/charts/annotations.test.ts` (7). docs updated:
  `docs/chart-engine.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; size pin raised.

- **feat(plugins): import bundles from a zip, a git URL or a path.** New
  `read_bundle_zip` (GitHub-style nested root, zip-slip/symlink/oversize refusal,
  same manifest validation) and `read_bundle_git` (public https only, no
  credentials, shallow + timeout); operator route
  `POST /plugins/bundles/import` and a Plugins-screen import panel (zip / git /
  local path) report what installed, which MCP servers stay disabled and which
  skills need activation. `plugin_bundle_import` accepts the same three sources.
  Tests: `python/tests/test_plugin_bundle_import_w17.py` (9),
  `src/components/screens/plugins/plugins-import.test.tsx` (2). docs updated:
  `docs/harness/plugin-platform.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): click-to-annotate on the price chart.** Clicking a price point
  (or the Annotate button) opens a seeded form for a line/zone/marker; the form
  enforces the same source-or-opinion rule as the store, saves through
  `/api/harness/annotations`, and the chart refreshes its marks. Draft, validation
  and payload mapping are pure (`src/lib/charts/annotation-picker.ts`). Tests:
  `annotation-picker.test.ts` (5) and
  `src/components/charts/annotation-form.test.tsx` (4). docs updated:
  `docs/chart-engine.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/NAVIGATION.md`, `docs/CHANGELOG.md`; no size change (frontend only).

- **feat(artifacts): add the Share dialog and comment pins.** The Artifact Center
  drawer gains a Share panel (`share-panel.tsx` + `shares-client.ts` +
  `/api/harness/shares/**` proxy): create 1/7/30-day links, show the one-time
  token with copy, list expiry/access, revoke, and add comments anchored to a PDF
  page (defaulting to the page the viewer shows), a chart point or an HTML
  selector. "Send to chat" queues exactly one comment into one chat turn. The
  owner comment route (`POST /shares/{id}/comments`) reuses the public validation.
  Tests: `src/components/screens/artifacts/share-panel.test.tsx` (5) and
  `python/tests/test_sharing.py` (12). docs updated:
  `docs/harness/artifact-center.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **docs(site): publish a static public docs site and three journeys.** New
  `python/harness/docs_site/` + `scripts/build-docs-site.py` render the pages in
  `docs/site.json` into a self-contained offline site (escaped Markdown subset,
  inline CSS, `search.json`, relative links; external/`javascript:` links dropped;
  missing or escaping sources skipped). `docs/journeys/` adds value-a-company,
  backtest-an-idea and morning-brief journeys with exact prompts and expected
  verified artifacts; screenshots must come from a live run. Tests:
  `python/tests/test_docs_site.py` (5). ADR-H380. docs updated:
  `docs/README.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(charts): persistent source-or-opinion chart annotations.** New
  `python/harness/charts/annotations.py` stores line/zone/marker annotations per
  symbol/timeframe on the runtime DB; every annotation must cite a source or set
  `isOpinion` (`ANNOTATION_SOURCE_REQUIRED`), and payloads are validated. The
  `chart_annotate` tool (write) and operator-gated
  `/charts/annotations` routes add/list/remove; `src/lib/charts/annotations.ts`
  maps records to ECharts markLine/markArea/markPoint and drops an off-axis
  marker rather than misplacing it, wired into the history price chart. Tests:
  `python/tests/test_chart_annotations.py` (7) and
  `src/lib/charts/annotations.test.ts` (6). Registry 1,144 tools. ADR-H379.
  docs updated: `docs/chart-engine.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(plugins): import/export Agent Plugins 1.0 bundles.** New
  `python/harness/plugins/bundle.py` reads `plugin.json` (the same
  permission-checked manifest), optional `mcp.json` and `skills/`, refusing an
  unknown permission/key, a binary file, a symlink, a path escape or an oversized
  bundle. `plugin_bundle_import` installs the plugin inert, writes MCP servers
  disabled with no selected tools and reports skills for explicit activation;
  `plugin_bundle_export` writes a lossless bundle back. Tests:
  `python/tests/test_plugin_bundles_w17.py` (9). Registry 1,143 tools. ADR-H378.
  docs updated: `docs/harness/plugin-platform.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(context): window-scaled compaction presets and a measured cache ratio.**
  `context_budget.py` now has 100K/200K/400K/750K presets; the largest band that
  fits the resolved window scales the verbatim tail, the summary reserve and
  `compactAtTokens` (80%), while an unknown window keeps the conservative ceiling
  and an explicit argument still wins. `ContextBudget.compaction_warning` reports
  pressure and what will be folded before truncation. `run.timings` records
  `promptTokens`/`cachedTokens`/`cachedRatio` from `model.completed`, and the graph
  emits `cachedTokens` from provider usage details — never an invented ratio.
  Tests: `python/tests/test_context_presets.py` (6), `test_run_timings.py` (+3),
  updated `test_context_budget.py`. ADR-H377. docs updated:
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(canvas): turn the dock into Canvas / Files / Runs / Status tabs.** The
  right-hand sibling column gains a remembered tab strip (`be_canvas_dock_tab`,
  arrow-key navigation): Files lists and previews the bound project's workspace
  (two new operator-gated routes in `routers/projects.py`), Runs lists recent runs
  and their event transcript, Status lists automations with last/next run. No new
  rail, store or run pipeline; the phone full-screen sheet keeps the same tabs.
  Tests: `src/lib/canvas/dock-tabs.test.ts` (5),
  `src/components/screens/canvas/dock-panels.test.tsx` (6),
  `python/tests/test_project_workspace_files_api.py` (3). ADR-H376. docs updated:
  `docs/canvas.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(sharing): add expiring share links and anchored comments.** New
  `python/harness/sharing/` mints opaque, HMAC-signed, read-only tokens for one
  artifact (stored as a SHA-256 only), with revoke, expiry, per-token rate limit
  and a PII-free access audit; public `/share/{token}` routes are OFF unless
  `HARNESS_SHARE_LINKS=1`, while management stays operator-gated. Comments anchor
  to a PDF page, chart point or HTML element and `mark_queued` turns exactly one
  comment into one chat prompt for the existing run pipeline. Tests:
  `python/tests/test_sharing.py` (10). ADR-H375. docs updated:
  `docs/harness/artifact-center.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **fix(models): make the native Responses API a connection option.** The
  duplicate OpenAI base URL broke the preset uniqueness guard and made
  `providerForBaseUrl` ambiguous, so the `openai-responses` provider row was
  removed: the protocol is selected per connection (`LLMConfig.apiStyle`, a
  Settings toggle for OpenAI-protocol providers) and passed to the runtime as
  `ModelSettings.apiStyle`. The adapter, reasoning dial and trace-preservation
  module are unchanged; `python/tests/test_w13_native_models.py` (11) asserts the
  single-row contract. docs updated: `docs/model-connections.md`,
  `docs/harness/langalpha-comparison.md`.

- **feat(models): native OpenAI Responses access, reasoning dial and trace
  preservation.** New `openai-responses` catalog row + `ResponsesAdapter` select
  the Responses wire protocol (`use_responses_api`, `output_version`) on the same
  official endpoint; `ModelSettings.apiStyle`, `reasoningEffort` and
  `preserveReasoning` are validated, and the dial maps to `reasoning_effort`
  while preservation requests `include=["reasoning.encrypted_content"]`.
  `model_runtime/providers/thinking.py` extracts Responses encrypted items and
  Anthropic signed thinking blocks, replays only to a same-style target, and drops
  the rest with a named reason (`provider_mismatch` / `unsupported_target` /
  `missing_payload`). Subscription rows are declared (`subscription` flag) but
  sign-in/refresh/revoke remain decision-gated. Tests:
  `python/tests/test_w13_native_models.py` (12) plus the existing model suite
  (114 total). ADR-H374. docs updated: `docs/model-connections.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(artifacts): replace the PDF iframe with a real on-demand viewer.**
  New runtime routes serve page metadata, one page raster at a bounded scale and
  one page's text lines with normalized boxes
  (`python/harness/artifacts/pdf_viewer.py`, `pypdfium2`). The viewer
  (`src/components/artifacts/pdf-viewer.tsx`) loads only the current page ±1, has
  prev/next + page field + page rail, 50–300% zoom, native text selection, and a
  "Quote in chat" action that hands the chat composer a bounded quote carrying
  `name · p. N` and switches to chat. Corrupt/non-PDF/out-of-range are named
  errors. Tests: `python/tests/test_pdf_viewer.py` (9),
  `src/lib/artifacts/pdf-viewer.test.ts` (7),
  `src/components/artifacts/pdf-viewer.test.tsx` (5). ADR-H373. docs updated:
  `docs/harness/artifact-center.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/CHANGELOG.md`; size pin raised.

- **feat(reports): add a self-contained HTML report format and verification.**
  `eclipse_report(format="html")` renders one offline file from the neutral
  blocks plus `chart` (inline SVG), `metrics`, `sources` and `quote`: inline CSS
  with theme variables and a `@media print` stylesheet, escaped text, inert JSON
  in a `<template>` (10MB cap with `REPORT_EMBEDDED_DATA_TOO_LARGE`), no scripts
  and no external assets; `allowCdn` keeps only allowlisted HTTPS source links,
  otherwise a URL stays readable text with "(link omitted)". The Artifact Center
  previews `text/html` in a `sandbox=""` iframe and the inline download route
  sends a `sandbox` CSP header. `deliverable_verify` checks
  doctype/charset/CSP/print/scripts/external-refs/embedded-JSON. Tests:
  `python/tests/test_html_report.py` (8: full template, XSS escaping, 10MB
  refusal, CDN opt-in, verify pass/fail, extension/mime, tool artifact
  registration). Registry 1,141 tools. ADR-H372. docs updated:
  `docs/harness/reports.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/NAVIGATION.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(workbooks): add live workbook creation and independent verification.**
  `workbook_create` writes a real `.xlsx` with formulas, named ranges, input
  cells and explicit sensitivity grids; `workbook_verify` reads it back, fails a
  typed value in a required formula cell, scans error values, recalculates with a
  deterministic closed evaluator (lazy `IF`, so a guarded divide-by-zero only
  fails when the guard is false), verifies named ranges survived the write, asserts
  each sensitivity centre against the expected model value, and renders page 1
  when LibreOffice is available. A disabled/unavailable recalculator is `warn`,
  never a pass. Tests:
  `python/tests/test_workbooks.py` (10: DCF, typed value, swapped formula, missing
  named range, broken grid, unavailable recalc, ranges/named refs, lazy IF,
  registration, create→verify artifact round-trip). Registry 1,141 tools.
  ADR-H371. The `artifact-spreadsheet` skill now routes model spreadsheets to
  `workbook_create`/`workbook_verify` instead of a plain table.
  docs updated: `docs/harness/financial-modeling.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`,
  `docs/harness/tool-registry.json`, `docs/CHANGELOG.md`; size pin raised.

- **feat(mcp): bind an approved MCP write to the C6 effect token.** The existing
  per-tool `read`/`write`/`external_action` activation and single-use
  `McpApproval` gate are now paired with a token minted at approval time, so
  `HARNESS_EFFECT_TOKENS=enforce` accepts the exact approved call once and
  refuses a replay, a changed argument, a different run or a tampered signature.
  Denied/unapproved calls mint nothing. New adversarial suite
  `python/tests/test_mcp_write_governance.py` (5) plus the existing MCP suites
  (91 passed) cover denial, replay, changed args, tampered token and injection.
  ADR-H370. docs updated: `docs/harness/architecture.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`, `docs/harness/langalpha-improvement-plan.md`,
  `docs/CHANGELOG.md`.

- **feat(chat): render deterministic data cards projected from tool payloads.**
  `python/harness/tool_cards.py` builds a bounded quote / price-history /
  screener / options / SEC / web / generic card from `result.data` (max 8 fields,
  8x6 table, payload sha256) and `tool.completed` carries it; the activity reducer
  persists it on the message and the transcript renders up to six cards. A
  malformed or empty shape produces no card, never a partial one. Client
  validation/bounds in `src/lib/agent/tool-cards.ts`; UI `tool-cards.tsx`.
  Tests: `python/tests/test_tool_cards.py` (6) + `tool-cards.test.ts` /
  activity-reducer (71 frontend tests in the targeted run). ADR-H369.
  docs updated: `docs/interactive-response-engine.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`;
  size pin raised deliberately.

- **feat(provenance): record every executed tool call as a queryable source
  record.** The `tools.py` execution seam writes one `SourceRecord` (run, thread,
  call, agent, tool, source type, provider, identifier, redacted args, result
  sha256/size, status) to the ONE `agent-memory.db`; no result body is stored.
  Code Mode's `data.fetch` is captured as its nested retrieval tool. Read-only
  `/provenance/records` + `/provenance/records/count` are operator-gated and
  paginated per turn/thread; the chat Sources panel opens a 25-per-page browser.
  Redaction uses the ONE observability redactor; records prune to 5,000/thread;
  `HARNESS_SOURCE_RECORDS=0` disables capture. Tests:
  `python/tests/test_source_records.py` (500-record pagination, redaction,
  fingerprints, registry hook, Code Mode fetch). ADR-H368. Size pin raised.
  docs updated: `docs/harness/observability.md`, `docs/NAVIGATION.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`.

- **feat(projects): give every project a confined working directory and
  manifest.** `.black-eclipse/workspaces/<projectId>/` now holds `agent.md`,
  `data/`, `notes/` and `tasks/<runId>/`; every write records path, sha256, size,
  mtime and origin run on the ONE `agent-memory.db`. Five allowlisted tools
  (`project_workspace_list/read/write/search/note`) default to the run's bound
  project, enforce a realpath confinement (absolute/`..`/NUL/escaping symlink
  refused), and cap 2MB/file, 200MB/project, 500 list entries, 50 search hits.
  A run gets a bounded 2,000-char index in `runtime_context` (agent.md excerpt +
  recent paths), never file contents. Restart persistence is the filesystem plus
  the manifest. ADR-H367. Tests: `python/tests/test_project_workspace.py` (6 + 1
  skipped symlink check), plus `test_projects.py`/prompt/Code Mode (77 passed).
  docs updated: `docs/projects.md`, `docs/NAVIGATION.md`,
  `docs/harness/decisions.md`, `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`;
  size pin raised deliberately.

- **feat(code): make read-only Code Mode default-on for the research agent,
  widen its budget and add a bridged `data.fetch`.** `tool_code` now runs for
  `eclipse-agent` without a flag (off for other agents; `HARNESS_CODE_MODE=1|0`
  overrides), at 200 calls / 50k code chars / 300s. Tool data up to 8MB crosses
  into the child while only a 20k result returns, so bulk rows can be aggregated
  without entering the transcript. `data.fetch(kind, **params)` maps a fixed set
  (quote/ohlcv/profile/fundamentals/macro/news/search) to the existing read-only
  retrieval tools, takes no URL/provider/credential, and emits a
  `code.data_fetch` provenance event with redacted args and row count. Effectful
  calls remain behind the same authorizer/surface/effect-token gate.
  Tests: `test_code_mode.py` + `test_code_mode_effectful.py` (15, including a
  5,000-row context fixture). ADR-H366. Size pin raised deliberately (+10).
  docs updated: `docs/harness/architecture.md`, `docs/NAVIGATION.md`,
  `docs/harness/coding-parity-opencode.md`, `docs/harness/decisions.md`,
  `docs/harness/langalpha-comparison.md`,
  `docs/harness/langalpha-improvement-plan.md`,
  `docs/harness/tool-registry.json` (regenerated), `docs/CHANGELOG.md`.

- **feat(cli): add `black run`, a headless turn over the app's own front door.**
  `scripts/lib/cli-run.js` streams `/api/harness/chat/stream`, prints JSONL with
  `--json`, writes `answer.md`/`run.json` with `--out`, and exits `0` only on a
  completed run (`2` refused, `3` unavailable, `4` provider, `124` timeout,
  `130` cancelled). It is a thin client: the app's configured model, tools,
  memory and permissions are used unchanged. `black artifacts list|get` in
  `scripts/lib/cli-artifacts.js` lists the Artifact Center and downloads by id
  or exact name with SHA-256 verification. Tests: `src/lib/cli-run.test.ts`
  (16) + `src/lib/cli-artifacts.test.ts` (6). Docs: `docs/CLI.md`,
  `docs/QUICKSTART.md` (both headless paths named) and the README docs table.
  docs updated: `docs/CLI.md` (new), `docs/QUICKSTART.md`, `docs/CHANGELOG.md`.

- **feat(documents): add `deliverable_verify`, the render-and-look gate.** The
  tool counts pages/sheets/slides, checks the OOXML package and PDF text layer,
  fails on formula errors, warns on a values-only workbook (no live formulas)
  and renders page 1 for inspection; a missing renderer is `unavailable`, never
  a pass. Registered on the shared registry and added to the agent surface; the
  report/PDF/deck skills and the base prompt now require it before delivery.
  Tests: `python/tests/test_deliverable_verify.py` (10). The harness size budget
  is re-pinned deliberately (+430 lines).
  docs updated: `docs/harness/office-edit.md` (verification section),
  `docs/harness/tool-registry.json` (regenerated: 1,134 tools),
  `docs/CHANGELOG.md`; size pin `scripts/size-budget.json`.

- **docs(design): add the deliverable design standard.** Typography, margins,
  number/table rules, colour semantics, chart restraint, print mechanics and a
  pre-delivery checklist for reports, PDFs, decks and workbooks. The three
  artifact skills link it. No app restyle.
  docs updated: `docs/deliverable-design.md` (new), `docs/README.md`
  (task-specific index), `docs/CHANGELOG.md`.

- **docs(harness): add the phased improvement plan for the LangAlpha gaps.**
  Turns the 23 gaps into 23 workstreams (W1-W23) across four phases plus
  decision-gated scale work: current state, design, files, acceptance evidence,
  risks, effort and dependencies for each, with entry/exit gates, a release
  plan, cross-cutting flags/evals/security, a risk register and the first ten
  working days. No code changes; this is a plan for review. Records the
  2026-11-29 owner decision to defer macOS/Linux builds (W2).
  docs updated: `docs/harness/langalpha-improvement-plan.md`, `docs/CHANGELOG.md`.

- **docs(harness): add an unbiased LangAlpha comparison and gap register.**
  Read `ginlix-ai/LangAlpha` at `c761fb55` (README, `pyproject.toml`,
  `agent_config.yaml`, `DESIGN.md`, full tree) against this tree at `da731395`,
  and recorded a 42-row scorecard, 23 ranked gaps with effort/impact, a
  recommended sequence, and what not to copy. Includes a UI/deliverables
  section comparing the answer body (answer-first + validated blocks vs
  deterministic tool cards), charts (Python spec/vector vs live annotation),
  Canvas vs the right panel, sources, activity and sharing, the report/PDF
  pipeline (preservation-first OOXML vs per-format build/recalc/audit/render
  loops, HTML reports, PDF viewers) and the two design systems. Headline:
  Eclipse leads on financial
  correctness, evaluation, quant/portfolio depth, broker/channel breadth, chart
  generation and OSS operations; LangAlpha leads on distribution,
  hosted/always-on, subscription model access, code-first tool calling,
  persistent workspaces, deterministic data cards and shareable deliverables.
  No code change.
  docs updated: `docs/harness/langalpha-comparison.md`, `docs/CHANGELOG.md`.

## 2026-11-28

- **chore(ci): re-pin the harness size budget so `main` CI goes green again.**
  The budget check has been red since the portfolio/routers work landed without a
  pin; today's answer-first prompt split added `prompt_guides.py` and
  `answer_shape.py` on top (while `prompts.py` itself lost ~340 lines). Re-pinned
  `scripts/size-budget.json` to the measured tree — total 575,973, `.` 43,938,
  code 23,880, routers 25,579, portfolio 10,130 — so the next line over any of
  those fails. `v0.4.32` is published (draft signed, `stable.json` uploaded, then
  released; `update.js --check` reports `latest signed release: v0.4.32`).
  docs updated: `docs/UPDATES.md` (release state), `docs/CHANGELOG.md`.

- **release: v0.4.32.** Version bumped in `package.json`, `package-lock.json`,
  `pyproject.toml`, `python/harness/__init__.py` and the README's current-version
  line; SBOM and published benchmarks regenerated. Ships the answer-first agent
  brief with per-surface prompt guides, the coding-turn boundaries, the hardcore
  prompt QA corpus and the intent fixes it found, and per-session composer modes
  (Plan/Quant/Choices no longer leak across chats and desktop tabs). The `v0.4.32`
  tag drives `desktop-release.yml`; the offline-signed `stable.json` is uploaded
  to the draft before publishing. docs updated: `docs/CHANGELOG.md`,
  `docs/UPDATES.md` (release state).

- **fix(agent): the system prompt is now an answer brief, not a rulebook.** The
  Eclipse Agent head was 48.9k chars / ~7.4k words and put 827 words of execution
  discipline ahead of a 226-word answer contract, so replies drifted into broad
  surveys. The rewritten core is 18.1k chars / ~2.9k words: request triage
  (question / task / deliverable), answer-first rules with a default shape per
  request type and worked shapes, evidence/authority/market-semantics/fiduciary
  rules preserved, a bounded retrieval ladder (at most two alternative routes),
  and presentation demoted to "prose first, block carries detail". Specialist
  how-to (desktop, UI builder, ML, quant, MCP, browser, skills, plans,
  delegation, capability building, learning) moved to the new
  `python/harness/prompt_guides.py`, appended per run by `graph.execute_run`
  only when that surface is bound; `python/harness/answer_shape.py` rewrites a
  generic preamble once (bounded, skipped on a forced final turn).
  `response_mode.py` adds `ANSWER_FIRST` to every mode directive. Tests:
  `python/tests/test_prompt_answer_contract.py`,
  `python/tests/test_answer_shape.py`; docs updated:
  `docs/harness/architecture.md`, `docs/interactive-response-engine.md`.

- **fix(agent): a chat coding turn now states its boundaries.** The chat code
  profile swaps in `CHAT_CODE_TOOLS` when the front-door classifier sees a
  coding request, but its prompt was the finance prompt plus a model-family
  hint, so the limits were enforced only in code. `prompt_variants.CODING_BOUNDARIES`
  now appends `## Coding turn boundaries` for an `eclipse-agent` turn with
  autonomy: workspace confinement, review copies, the fixed `command_run` list,
  single-use approvals, no network, and "a check passes only when a tool ran
  it". Finance turns are byte-identical. Tests: `test_prompt_variants.py`;
  docs updated: `docs/harness/architecture.md`.

- **test(agent): hardcore prompt QA corpus + a code-routing fix it found.** New
  `python/tests/prompt_qa_v1.json` (13 pinned prompts) and
  `python/tests/test_prompt_qa_hardcore.py` (36 tests): per-prompt code-profile
  verdict, response mode, guide set and coding autonomy, plus graph-level proof
  that a preamble is rewritten once (a second is accepted, never looped) and a
  coding turn gets `## Coding turn boundaries` while a finance turn does not.
  The QA pass found two real misroutes, fixed in `code/request_intent.py`:
  "how does my auth middleware work?" was `not_code` (missing concrete code
  nouns: middleware/codebase/repository/useEffect/…), and a READ-ONLY directive
  ("read the codebase or the README and explain it") was `code_change`, which
  granted the write profile for a read. A write verb paired with an object, a
  strong acquire verb, a symptom or a "bug" anywhere in the turn still keeps the
  change path; "repo rate" stays finance. Tests:
  `test_prompt_qa_hardcore.py`, `test_code_request_intent.py` (108 passed);
  docs updated: `docs/harness/prompt-smoke.md`.

- **fix(chat): composer modes are per session, not app-wide.** Plan / Quant /
  Choices were one localStorage value, so changing a mode in one chat changed it
  in every open chat and desktop tab. They are now keyed by conversation id
  (`src/lib/agent/scoped-mode.ts`, with the landing `__new__` slot adopted by the
  first conversation); the selected values travel with the run
  (`StartRunArgs` → provider options) instead of being re-read globally.
  Tests: `src/lib/agent/scoped-mode.test.ts`. docs updated:
  `docs/ARCHITECTURE.md`, `docs/harness/multi-session-concurrency.md`.

- **fix(chat): starting a new session no longer strands a running task.** When a
  new chat is requested while the active tab's conversation is still streaming,
  the tab strip keeps that tab bound to its run and opens the fresh session in a
  new tab (`newChatNeedsFreshTab` in `src/lib/desktop/tabs.ts`). The previous run
  was never cancelled client-side; it was simply left without a visible tab.
  Tests: `src/lib/desktop/tabs.test.ts`. docs updated: `docs/ARCHITECTURE.md`.

- **fix(bots): the "…" menu next to "+" opened an empty menu / threw.** Base UI
  requires a `Menu.Group` ancestor for `Menu.GroupLabel`; the Bots sidebar menu
  (and the bot text-size and Graph assistant menus) put a label directly in the
  popup, so mounting it threw `MenuGroupContext is missing`. Labels now live in
  `DropdownMenuGroup`. docs updated: `docs/CHANGELOG.md` only.

- **fix(investor-eye): map pan/zoom no longer snaps back.** Every pointer hover
  re-sent `geo` (with the default `zoom`) in the ECharts option, resetting the
  live camera. Data-only updates now omit `geo`/`globe` unless the projection,
  scheme or labels actually changed (`src/components/investor-eye/world-map.tsx`).
  docs updated: `docs/CHANGELOG.md` only.

- **refactor(portfolio): trim the default fund board and speed up first paint.**
  A new fund mounted 14 chart engines across six boards. The default layout
  (storage key `v4`) is now the decision-critical set (KPIs, performance,
  allocation, holdings, AI insights, risk metrics); the advanced widgets stay
  available in the library, and the tax-lot report is fetched only when its
  widget is on the board. docs updated: `docs/CHANGELOG.md` only.

- **fix(economics): show every covered economy, not just the FRED subset.**
  Missing FRED prints (India included) are filled from the World Bank WDI API in
  one multi-country request per indicator. Added CPI/GDP/unemployment for
  Germany, France, Brazil, Mexico, South Korea, Australia, Turkey, South Africa,
  Indonesia, Saudi Arabia, Russia, Nigeria and Argentina. docs updated:
  `docs/DATA-FLOW.md`.

- **fix(chat): the quoted-passage bar uses the frosted-glass surface, not the
  accent tint.** The bar above the composer (and the quoted card in the
  transcript, plus the attachment chips beside them) now uses
  `glass-card-subtle` with a neutral border and neutral text/icons; the
  primary-coloured fill/blur-less look is gone. docs updated:
  `docs/CHANGELOG.md` only (the UI glass contract was already documented).

- **test(python): isolate the runtime-lock directory.** `npm test` failed
  `test_main_allows_explicit_insecure_acknowledgement` whenever the desktop app
  was running, because the test tried to claim the live runtime's port-8765 lock.
  The runner now points `BE_RUNTIME_DIR` at its existing temp dir. no doc change —
  test-only harness isolation.

- **refactor(ui): remove the Sources page and the always-on right rail.** The
  Sources sidebar entry, palette page and tab vocabulary were retired; the
  desktop Agent Workspace column is no longer mounted (the phone bottom sheet
  still is, and Bots keeps its scheduler rail). docs updated:
  `docs/ARCHITECTURE.md`, `docs/agent-workspace.md`, `docs/NAVIGATION.md`,
  `docs/DECISIONS.md` (ADR-077 note).

## 2026-11-27

- **docs(updates): record the published v0.4.31 manifest.** `desktop-release.yml`
  built the Windows installer (`195,555,083` bytes, sha256 `622d4216…`) and the
  prebuilt archive (`80,522,912` bytes, sha256 `60c3f211…`, buildId
  `O858p8KbVNOQMn_Mme_xm`, lockHash `78c740b8…`) into a draft; `stable.json` was
  signed locally with key id `47e545f302249385`, uploaded to the draft, and the
  release published. `node scripts/update.js --check` reports
  `latest signed release: v0.4.31`. docs updated: `docs/UPDATES.md` (release
  state), `docs/CHANGELOG.md`.

- **release: v0.4.31.** Version bumped in `package.json`, `package-lock.json`,
  `pyproject.toml`, `python/harness/__init__.py` and the README's current-version
  line; SBOM and published benchmarks regenerated. Ships the Self-Improvement
  Memory ledger (opt-in `HARNESS_RSL_MEMORY`), the two-action bots onboarding,
  side threads/queue/composer work and the group-room orchestration already on
  `main`. The `v0.4.31` tag drives `desktop-release.yml`; the offline-signed
  `stable.json` is uploaded to the draft before publishing.
  docs updated: `docs/CHANGELOG.md`, `docs/UPDATES.md` (release state).

- **feat(rsl): Self-Improvement Memory (SIM) — the harness optimizer's own
  problem-keyed ledger.** RSL kept per-candidate attempt rows
  (`EvolutionStore.save_attempt`) but not *why* each edit existed, what it
  predicted, or what it observed in another setting — so a model or benchmark
  change forced the proposer to rediscover the same root causes. New
  `self_improvement/improvement_memory.py` implements the mechanism from
  arXiv:2611.18856: append-only problems keyed by normalised root cause text
  (merged with aliases), attempts carrying rationale, edit, **predictions
  recorded before evaluation**, observed fixed/missed/unresolved, pass counts,
  utility delta and provenance (domain/model/round/digest); `unmeasured` and
  unresolved predictions are never coerced to zero. Bounded deterministic
  `render()` states what it omitted; `carry_from()` carries the ledger into a
  new setting while keeping source provenance. Wired opt-in
  (`HARNESS_RSL_MEMORY=off` by default): the model proposer receives the block,
  every evaluated hill-climb neighbor is appended after the climb, and
  `GET /evolution/rsl/memory` + `memory` in `GET /evolution/rsl` expose it.
  No second database, no model call, no authority to promote or land.
  docs updated: `docs/self-improvement/sim-continual-memory-plan.md` (new),
  `docs/NAVIGATION.md` (RSL row).

- **fix(sign-in): the dead browser-lane launchers no longer open at logon.** The
  2026-11-11 cleanup renamed `BlackEclipse Front Door.vbs` and
  `BlackEclipse.cmd` to `*.disabled-legacy` but left them in the user's Startup
  folder. Explorer still ran every Startup item, so the unknown
  `.disabled-legacy` extension was handed to Notepad (Windows had recorded it in
  `FileExts\.disabled-legacy\OpenWithList`) and the dead
  `local-proxy.js` comment text appeared at every sign-in. Both files are now
  moved out of Startup to `%LOCALAPPDATA%\BlackEclipse\legacy-startup\` and the
  stray `OpenWithList` entry is removed; Startup holds only `Hermes_Gateway.vbs`.
  Nothing referenced the moved files (the proxy lane is deleted, and no
  scheduled task / `Run` key ever pointed at them). no doc change — the lane's
  removal is already documented in `docs/local-hostname.md` and
  `docs/environments.md`; this only finishes a machine-level leftover.

## 2026-11-26

- **chore(repo): GitHub Pages is enabled and the public metadata now matches the
  page.** Pages had never been turned on, so `site/index.html` was committed but
  unreachable; it is now enabled with **Source: GitHub Actions**, deployed from
  `main`, and live at `https://dumbpabloo.github.io/BlackEclipse-V1.0/`. The
  repository description now carries the positioning sentence, the homepage points
  at the Pages site, and twelve finance/AI topics replace an empty topic list.
  `pages.yml` and `public-readme.md` no longer tell the reader to enable Pages —
  they record that it is enabled and that a README-only push does not redeploy it.
  docs updated: `docs/public-readme.md` (§8 publish path); `.github/workflows/pages.yml`
  comment.

- **docs(readme): the hero banner drops its logo lockup.** The first version repeated
  the eclipse mark and wordmark inside the banner, directly under the repository name
  GitHub already renders. The banner is now purely typographic — eyebrow, the
  positioning sentence, and the scope/version strip — so the headline carries the
  page and the artwork no longer competes with the page chrome. Regenerated
  `.github/assets/readme-hero.png` from the SVG.
  docs updated: `docs/public-readme.md` (§3 banner rule).

- **docs(readme): the public front door is rebuilt around one positioning
  sentence, with Features / Use / Needs.** The README led with "the open-source
  financial agentic harness that grows with you", buried automation as capability
  #9, and spread requirements through a 40-line install block. The hero now states
  *"Black Eclipse is an open-source agentic harness designed to help you automate
  finance"*; six feature groups replace the nine-capability and seven-area tables;
  six concrete recipes replace the workflow and persona tables; and one Needs
  table absorbs the install requirements. The page now opens with an authored
  **hero banner** (`.github/assets/readme-hero.svg` / `.png`), centred download
  and badges, a three-shot "See it" gallery, and `<details>` blocks for
  troubleshooting, methodology, sources and licensing. The benchmark block is
  condensed, the legal data-source table now points at the generated doc, and the
  page is 366 lines instead of 444. The GitHub Pages landing page
  (`site/index.html`) mirrors the same hero and sections, and every
  `dumbpabloo/black-eclipse` link (which 404s) is corrected to
  `BlackEclipse-V1.0`. Social card regenerated with the new tagline and `v0.4.30`.
  docs updated: `docs/public-readme.md` (§1 order, §2 claim evidence, §3 figures,
  §4 rule 6, §6 L2, new §8 landing page), `docs/OVERVIEW.md` (product definition),
  `docs/NAVIGATION.md` (public surface row), `docs/CHANGELOG.md`.

- **fix(desktop): the taskbar badge shows the unread count, not a bare dot.**
  Windows painted one red disc from `SetOverlayIcon`, so the operator could not
  tell one waiting reply from twelve. `overlay_unread_image` now rasterizes the
  count with a 3×5 bitmap font (3×/2× glyph scale for two digits and `99+`) on
  the same red disc, sharing the supersampled circle and rim. The settings copy
  and the emitted `count` are unchanged, and the count still survives hide/show
  via `AppState`. Tests: `taskbar_icon_tests`.
  docs updated: `desktop/README.md`, `docs/desktop-app-plan.md`; no change
  needed in the canonical system docs (shell-internal rendering, same
  `be-taskbar` contract).

- **fix(quant): synthesized futures specs validate, and strategy builds get the
  budget to finish.** `infer_asset_class()` returned `"futures"` while
  `SUPPORTED_ASSET_CLASSES` spells the class `"future"`, so every method
  synthesized on `GC=F`/`CL`/`=F` returned `valid=False
  (UNSUPPORTED_ASSET_CLASS)` and the build stopped before a backtest. Separately,
  a deep quant turn now floors at 32 steps (reported in `run.started`,
  previously it under-reported 24) and raises the tool-call ceiling from 48 to
  64; a strategy build had hit the 48-call limit at step 22 with steps still
  left, so `validate_strategy`/`create_strategy`/`run_backtest` never ran.
  Tests: `test_quant_discovery.py`, `test_chat_step_budget.py`.
  docs updated: `docs/quant-engine.md`, `docs/harness/architecture.md`.

- **test(harness): isolate each parallel pytest worker's SQLite files.** The
  sharded suite gave every worker the same `AGENT_MEMORY_DB_PATH` /
  `ECLIPSE_MEMORY_DB_PATH`, so concurrent startup migrations raced and a worker
  died during COLLECTION with `duplicate column name: recoveredCall` (exit 2)
  before running a test. `pytest-parallel.js` now accepts a per-worker env
  factory and `test-python.js` gives each worker its own DB pair.
  no doc change — test-runner infrastructure.

- **feat(harness): cooperative drain, activity heartbeat, retention and honest
  wait/reconnect state.** Completes the parallel-chat reliability work: the
  supervisor now calls `POST /runtime/drain` (new runtime router) before clearing
  a silent port, so a restart waits for live runs; `run_activity` heartbeats every
  event (transient deltas included) and the watchdog treats fresh activity as
  live; `model.queued`/`model.rate_limited` are persisted per run via
  `model_runtime/run_events.py` and the chat shows "Waiting for provider
  capacity…" / "Connection lost — reconnecting…" instead of a bare spinner; the
  desktop tab strip marks a tab whose conversation still has a live run.
  `python/harness/retention.py` + `npm run memory:prune` prune terminal-run child
  rows (dry run by default) and checkpoint the WAL — a live dry run against the
  multi-GB store reported 800 terminal runs / 36,583 events eligible at 30 days
  (no deletion performed). Tests: `test_run_activity.py`, `test_retention.py`,
  `test_runtime_drain.py`, `test_model_run_events.py`, the watchdog/parallel-tool
  additions, and the TS notice/run-manager cases.
  docs updated: `docs/harness/multi-session-concurrency.md`.

- **fix(harness): stop orphaned runs when two chats stream in parallel.**
  Root cause was a runtime replacement/kill while runs were in flight: the
  supervisor cleared a listening-but-silent port after a 30 s grace with no
  `activeRuns` check, the lease heartbeat died permanently on one transient
  SQLite lock, and a lost/crashed run had no terminal write (the watchdog only
  noticed ~6 min later and wrote `RUN_STALLED`). Adds a single-owner port lock
  before uvicorn's lifespan, a conservative silence/kill policy that protects
  active and parked runs, per-chat shared-run keys (v3) and per-tab new-chat
  keys, a per-tab rate-limit key, chunk-idle + serial-tool deadlines, terminal
  settlement for lost/crashed runs, and a client stream idle watchdog with SSE
  resume. Verified against the live DB: two runs on `stable:14000` stopped
  heartbeating at 21:17:38/41 and were only failed at 21:24:09; new runs were
  already being served by `stable:12044`.
  docs updated: `docs/harness/multi-session-concurrency.md`.

- **test(size): re-pin the shared-tree Python module budgets.** The accounting /
  portfolio work already in the tree pushed `main.py`, `service.py`,
  `ledger/{service,store,tools}.py`, `portfolio/{service,tools}.py`,
  `trade/service.py` and `graph.py` past their pinned budgets. Re-pinned to the
  measured sizes with split candidates named in
  `python/tests/test_size_budget.py`; no runtime code was changed by this
  re-pin. `test_phase_s_stabilization.py` updated for the new `main.py`
  measurement. Also made the port-ownership child test inject the package root
  into `sys.path` (the vendored interpreter ignores `PYTHONPATH`).
  no doc change — test-only.

- **test(runner): make the port-ownership child see `harness` under the vendored
  interpreter.** The full suite runs from the repo root with the vendored
  Python, whose `_pth` ignores `PYTHONPATH`; the test now injects the package
  root into the child's `sys.path` (same launcher pattern as the test runner).
  no doc change — test-only.

- **test(registry): regenerate the published tool manifest.** The webhook
  trigger and external-agent action changed the tool schema, so
  `docs/harness/tool-registry.json` was regenerated with `npm run eval:registry`
  (1133 tools, digest `cb8ca155b15b0c01`). No runtime behavior changed by the
  regeneration.
  docs updated: `docs/harness/tool-registry.json`.

- **feat(bots): quiet runs, continuity handoff, roundtable rooms, approvals
  inbox, archive, and stale-write protection.** Scheduled bot runs may answer
  exactly `[[no-update]]` (or `[SILENT]`); the answer stays in run history but
  is kept out of the thread and the completion toast/sound, and a pending order
  always breaks quiet. Each scheduled run gets a bounded digest of the bot's
  last completed reports, labelled unverified, to survive compaction/reset.
  Group rooms gain a **Roundtable** mode (members answer in order and later
  members see earlier replies in the same round) plus an optional chair that
  writes one visible synthesis, alongside independent takes.
  Bots mode now mounts the effectful-tool approvals panel in the scheduler dock,
  group rooms mount the trade approval banner, the row menu can archive a bot,
  and the UI-authored condition trigger defaults to the backend's edge semantics
  with an explicit toggle. The BotState PUT refuses an older `updatedAt` with
  409 + the current document, so a stale tab cannot roll the transcript back.
  Bot/group messages now also have a per-message durable log
  (`BotChatMessage`, `BotGroupMessage` + `/api/bots/messages`) that survives a
  lost localStorage snapshot; clear/regenerate replaces the log atomically.
  Team `maxCost`/`maxRuntimeMs` now meter from a task result's optional
  cost/runtime and stop NEW work at the next task boundary (in-flight provider
  calls still complete; the run reports the exhausted budget honestly).
  Adds a **webhook trigger**: the runtime generates a per-bot bearer token at
  create time and exposes `POST /api/automations/webhook/<id>` (Python
  `/automations/webhook/{id}`) outside operator auth; the token is compared in
  constant time, the bot must be active, and an edit preserves the token. The
  Bots schedule editor and detail page expose the type, URL and token.
  `messaging` delivery is now real: `<kind>:<chat>` targets call the one
  `ChannelService.send_outbound` with the rendered run report instead of
  publishing a dead event; failures are recorded per target, never raised.
  Trade approvals carry the proposing bot (`automationId`) and a bot's chat
  filters the banner to its own orders (old unattributed rows stay visible).
  Scheduled bots get an isolated workspace under `.black-eclipse/bots/<id>`
  when they have no explicit root; a run may now narrow (never widen) the
  server-resolved workspace to a real subdirectory. The Bots sidebar has a
  search field over bot name/description/objective/tags and room names, and a
  running desk can be cancelled from its room. A new **Teammates** panel in the
  scheduler dock lists A2A agents and recent durable messages and can post a
  STATUS message through a guarded `/api/a2a/*` proxy.
  Room identity/membership/mode/chair/photo now has a durable `BotRoom` row and
  `/api/bots/rooms`, so a cleared snapshot no longer orphans transcripts.
  Adds a real minimal **ACP client** (`python/harness/acp_client.py`): a
  `run_external_agent` action launches an external agent over stdio JSON-RPC
  (`initialize → session/new → session/prompt`), streams text, denies
  permission requests unless explicitly allowed, and exposes command/args on the
  bot detail page (operator-only; not exposed to `bot_create`/`bot_update`).
  The full ACP SDK surface is intentionally not implemented.
  Bots export/import as secret-free, versioned JSON: export strips the webhook
  token and credential reference, and import always creates a draft. Adds
  `npm run bots:headless` (`scripts/bots-headless.js`): the Python runtime and
  scheduler run without Electron/Next (loopback by default; the existing
  non-loopback secret guard is unchanged), giving scheduled bots an always-on
  host path.
  Group rooms now have real orchestration: optional lead routing for
  unaddressed requests, per-request task ownership/status with reassignment,
  threaded member replies (quoted parent), and a bounded shared context packet.
  Adds per-bot backup-model failover for provider-class failures and a
  privacy-safe Bots diagnostics JSON (`/api/bots/diagnostics`, sidebar Download).
  Bots gain side threads and branch-from-message (each with its own conversation
  id), a durable queued-turn panel with reorder/cancel/steer, and general emoji
  reactions on bot and room messages.
  The Bots home is reduced to two actions (Create a bot / Start a group chat);
  desks, finance packs, the institution committee and the EUR/USD starter move
  into Create Bot as template cards, sidebar utilities fold into one menu, the
  conversation header collapses to Run now + status pill + scheduler + one menu,
  and the bot/group composer becomes one capsule with an inline paperclip,
  growing textarea and a one-line queue strip.
  Extends the ACP client with `session/load`, MCP server descriptors at session
  setup, and opt-in path-confined fs/terminal capability handling. Adds a bot
  audit trail (`AutomationAudit`, `/automations/audit`, Bots Audit section) and
  gives each bot chat the same server-owned `bot:<id>` workspace as its scheduled
  runs. Updates `docs/research/hermes-vs-eclipse/FEATURE-GAP-MATRIX.md` with the
  closed rows.
  Verified: `npx tsc --noEmit` clean; full Vitest 5,356 passed / 1 skipped;
  Python 14,094 passed / 70 skipped (1,225 files); eval gates ALL PASS.
  New tests: `test_acp_client.py`, `test_automation_failover.py`,
  `group-orchestration.test.ts`, `queue-store.test.ts`, `room-log.test.ts`,
  `transfer.test.ts`, plus side-thread/branch coverage in `chat-store.test.ts`.
  Tests: `quiet.test.ts`, `groups-store.test.ts`, `bots-run-diff.test.ts`,
  `message-log.test.ts`, `test_automation_quiet_runs.py`,
  `test_task_budget_usage.py`; `npx tsc --noEmit` clean.
  docs updated: `docs/bot-mode.md`, `docs/harness/bot-team-orchestration.md`,
  `docs/harness/automation-engine.md`, `docs/harness/agent-to-agent.md`,
  `docs/research/hermes-vs-eclipse/FEATURE-GAP-MATRIX.md`.

- **docs(analysis): accounting & finance gap analysis.** Adds a source-verified
  gap register across the General Ledger, Portfolio Accounting Engine, broker
  journal and finance guardrails, with the highest-risk finding being that the
  Funds UI recomputes cost basis/P&L in TypeScript (`use-portfolio-engine.ts`)
  and silently drops split/corporate-action/fee/tax transaction types
  (`engine-funds.ts`) instead of reading the authoritative Python engine. Also
  records missing realized-gains/tax-lot reporting, tamper-evident audit,
  attachments, year-end close, dimensions/budgets, fund administration and
  workflow surfaces, plus a phased roadmap.
  docs updated: `docs/accounting-finance-gap-analysis.md` (new, `status: Analysis`).

- **feat(portfolio): the Funds UI reads the authoritative engine, preserves
  every transaction type, persists cost basis, and reports tax lots.** Adds a
  pure `engine-stats.ts` mapper (`POST /portfolio/{id}/query` → widget stats) and
  `use-engine-fund-stats.ts` for the fund list, so workspace and cards show the
  engine's positions/cost basis/realized P&L instead of a second TypeScript lot
  engine; the client FIFO/LIFO path is now a labelled `PREVIEW` fallback. Adds
  `engine-transactions.ts`, which keeps splits, corporate actions, fees, taxes,
  crypto and transfer rows (the old adapter dropped all but five types and
  relabelled transfers). The cost-basis control persists
  `cost_basis_method` via `PATCH /portfolio/{id}` and offers FIFO/LIFO/
  AVERAGE_COST/HIFO/SPECIFIC_ID. Adds a **Tax Lots & Realized Gains** widget
  (open lots, realized matches, holding days) with CSV export, plus engine
  data-quality warnings. Tests: `engine-stats.test.ts`,
  `engine-transactions.test.ts` (22 passing with the existing engine suite),
  plus `python/tests/test_portfolio_api.py` pinning the tax-lot fields the
  widget reads and the persisted `cost_basis_method`; `npx tsc --noEmit` clean,
  full vitest 5,305 passing.
  docs updated: `docs/portfolio-accounting.md`,
  `docs/accounting-finance-gap-analysis.md`.

- **feat(accounting): tamper-evident hash-chained audit trails for both books.**
  Adds `python/harness/audit_chain.py` (SHA-256 over the previous hash + the
  event's immutable fields) and seals `LedgerAuditEvent` /
  `PortfolioAuditEvent`. Existing rows are sealed on store open (metadata only;
  content unchanged). New read surfaces: `ledger_audit_verify`,
  `portfolio_audit_log`, `portfolio_audit_verify` tools plus
  `GET /ledger/{id}/audit/verify`, `GET /portfolio/{id}/audit` and
  `GET /portfolio/{id}/audit/verify`. Verification returns `OK`, `UNSEALED`
  (legacy rows) or `BROKEN` with the first bad event id and
  `HASH_MISMATCH`/`PREV_HASH_MISMATCH`. Tests: new
  `python/tests/test_audit_chain.py` (clean, edited-row and deleted-row cases
  for both books) and the tool-count contract updated to 42.
  docs updated: `docs/ledger.md`, `docs/portfolio-accounting.md`,
  `docs/accounting-finance-gap-analysis.md`.

- **feat(ledger): source-document attachments with a frozen content hash.**
  Adds `LedgerAttachment` (artifact id + checksum + note, no copied bytes) and
  `ledger_attach_document` / `ledger_list_attachments` /
  `ledger_detach_document` / `ledger_verify_attachment`, plus
  `GET|POST /ledger/{id}/attachments`, `DELETE …/attachments/{id}` and
  `GET …/attachments/{id}/verify`. `get_entry` now returns `attachments`.
  Attach refuses a missing/unhashed artifact (`ARTIFACT_NOT_FOUND` /
  `ARTIFACT_UNHASHED`); verify reports `MATCHED`, `CHANGED` or `MISSING`.
  Attach/detach are audited and therefore sealed by the hash chain. Tests:
  new `python/tests/test_ledger_attachments.py` (6) + route coverage in
  `test_ledger_api.py`.
  docs updated: `docs/ledger.md`, `docs/accounting-finance-gap-analysis.md`.

- **feat(portfolio): realized-gains report by tax year and term, with
  wash-sale candidates.** Adds `portfolio/tax_report.py` (pure report over the
  engine's lot matches) and `PortfolioService.realized_gains`, exposed as the
  `portfolio_realized_gains` tool and `GET /portfolio/{id}/realized-gains`.
  Groups gains by tax year, currency and SHORT/LONG term (caller-supplied
  `long_term_days`, default 365), with per-currency totals and per-disposal
  proceeds/basis/gain/holding days. For a realized loss it reports
  same-symbol acquisitions within `wash_sale_window_days` as **candidates**
  (`washSaleSuspected`, `candidateDisallowedLoss`, replacement transactions)
  and explicitly does **not** apply a jurisdiction rule, disallow the loss or
  adjust replacement basis (`washSale.applied: false`). Currencies are never
  summed together. Tests: `test_portfolio_tax_report.py` (6) + route coverage
  in `test_portfolio_api.py`; portfolio tool count 43.
  docs updated: `docs/portfolio-accounting.md`,
  `docs/accounting-finance-gap-analysis.md`.

- **feat(ledger): indirect-method cash flow reconciled to the direct statement.**
  Adds `statements.cash_flow_indirect` (net income + depreciation/amortisation
  add-back + operating working-capital movement, with investing/financing from
  the direct statement). Working capital is selected by the account's declared
  `cash_flow_category` (ASSET/LIABILITY, non-cash, OPERATING), and the indirect
  operating figure is checked against the direct operating bucket. A difference
  (e.g. equipment bought on credit) is returned with the amount and
  `reconciled: false`, never plugged. `ledger_cash_flow` and
  `GET /ledger/{id}/cash-flow` accept `method=direct|indirect`; an unknown
  method is `INVALID_STATEMENT_METHOD` (422). Tests: new
  `test_ledger_cash_flow_indirect.py` (trading month reconciles, depreciation
  add-back, non-cash investing on credit reports the difference) + route test in
  `test_ledger_api.py`.
  docs updated: `docs/ledger.md`, `docs/accounting-finance-gap-analysis.md`.

- **feat(ledger): year-end closing entries and retained-earnings roll-forward.**
  Adds `ledger_year_end_preview` / `ledger_close_fiscal_year` and
  `GET /ledger/{id}/year-end/preview` + `POST …/year-end/close`. The closing
  entry is dated the first day of the next fiscal year, zeroes every revenue/
  expense account, and posts the balancing net income to the active
  `EQUITY/RETAINED` account (a net loss debits it). It is idempotent
  (`source=year_end_close`, `externalId=ye:<yearEnd>`; retry → `ALREADY_CLOSED`),
  and P&L readers (`income_statement`, indirect cash flow) omit closing rows
  while the trial balance / balance sheet include them. A year with no activity
  is `YEAR_END_NOT_READY`; a chart without a retained account is
  `RETAINED_EARNINGS_MISSING`. Tests: new `test_ledger_year_end.py` (preview,
  post/roll-forward, idempotency, reversal + fresh re-close, net loss,
  non-January fiscal year, refusals) + route coverage in `test_ledger_api.py`.
  docs updated: `docs/ledger.md`, `docs/accounting-finance-gap-analysis.md`.

- **feat(ledger): dimensions reporting, budgets vs actual, and cash runway.**
  Journal-line `dimensions` are now selectable in `store.postings` and reported
  by `ledger_dimension_summary` / `GET /ledger/{id}/dimensions/{dimension}`
  (cash lines excluded, unassigned explicit). Adds `LedgerBudget` +
  `LedgerBudgetLine`, `ledger_budget_create/list/variance` and
  `GET|POST /ledger/{id}/budgets` + `…/variance`: actuals are journal movements,
  assigned to the most specific account+dimension budget line, signed in the
  account's natural direction, with `favorable` and an explicit `unbudgeted`
  bucket. Adds `ledger_cash_runway` / `GET /ledger/{id}/runway`: trailing
  operating burn, open AR/AP from aging, runway months and a horizon projection;
  a surplus reports `UNKNOWN`, never infinity. Tests: new
  `test_ledger_budgeting.py` (6) + route coverage in `test_ledger_api.py`.
  docs updated: `docs/ledger.md`, `docs/accounting-finance-gap-analysis.md`.

- **feat(security): optional segregation-of-duties policies above the single-use
  approval layer.** Adds `harness/sod.py` (per-effect policy: amount threshold,
  required distinct approvers, requester exclusion) and operator-only `/sod/*`
  routes for policies, status and sign-offs. The ledger and portfolio authorizers
  read the collected sign-offs before consuming the normal single-use approval,
  emit `sod.pending` when blocked, and consume both gates on authorization.
  Default is off: with no policy the single-user flow is unchanged. There is no
  agent tool to sign off, so the agent cannot satisfy a rule that constrains it;
  a self-approval is `SOD_SELF_APPROVAL`. Tests: new `test_sod.py` (off-by-default,
  distinct approvers, duplicate/self approval, threshold tiers, deactivation,
  portfolio authorizer, routes).
  docs updated: `docs/ledger.md`, `docs/portfolio-accounting.md`,
  `docs/accounting-finance-gap-analysis.md`.

- **feat(portfolio): per-account cash and lot separation on PortfolioAccount.**
  Wires the existing table: `portfolio_create_account/list/update/delete` tools
  and `GET|POST /portfolio/{id}/accounts` + `PATCH|DELETE …/{accountId}`;
  `account_id` on transactions, tax lots and add/remove/update position. `read`
  returns `accounts[]` with cash/net deposits/dividends/open positions/open lots
  plus an explicit synthetic `Unassigned` bucket, and reconciles
  `accountCashTotal` to aggregate cash (`accountsReconcile`). An account-scoped
  SELL/oversell consumes only that account's lots; deleting an in-use account is
  `ACCOUNT_IN_USE`; duplicate external ids are `ACCOUNT_EXISTS`. Tests: new
  `test_portfolio_accounts.py` (4) + route coverage in `test_portfolio_api.py`;
  portfolio tool count 47. Real fund administration (NAV per unit, fees, capital
  accounts) remains an explicit product decision and is documented as such.
  docs updated: `docs/portfolio-accounting.md`,
  `docs/accounting-finance-gap-analysis.md`.

- **docs(scope): "fund" is a portfolio book; real fund administration is
  explicitly out of scope.** Product decision 2026-11-26: do not build NAV per
  unit, subscriptions/redemptions, management/performance fees, capital accounts
  or an investor registry unless the product direction changes. Per-account cash
  and lot separation remain in place as custody accounting.
  docs updated: `docs/portfolio-accounting.md`,
  `docs/accounting-finance-gap-analysis.md`.

