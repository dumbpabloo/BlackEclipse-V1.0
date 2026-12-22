---
title: Eclipse UI — slop audit
status: Active
last-verified: 2026-12-08
owner: frontend
scope: every user-facing surface in Black-Eclipse-site/src
---

# Eclipse UI — slop audit (2026-12-08)

An unslop review of **every page and panel** in the app, written after the
mechanical pass that removed the coarse tells (see Appendix A). This document is
about what is **left**: the structural, colour, copy and motion problems that a
class-level sweep cannot fix.

Verdicts: **Light** (craft is fine, one or two nits) · **Medium** (one or two
patterns repeat) · **Heavy** (the page is made of the same card/chip/label
repeated).

## Method and limits

**Inspected**

- 10 routes under `src/app/` (`/`, `/alerts`, `/app-view`, `/events`,
  `/fabric`, `/figure`, `/login`, `/recovery`, `/terminal`, `/theses`).
- 18 primary sidebar tabs (`src/lib/sidebar/config.ts:48-65`).
- 264 screen modules across 34 directories under `src/components/screens/`.
- 23 settings sections (`settings.tsx:582-606`), 11 Skills tabs (10 visible) and 7 Memory
  tabs (`src/lib/app-screens.ts:58-104`).
- Journal (26 modules), Portfolio (7), Strategy Studio (27), Graph Studio (22).

**Per-page layer.** Appendix C is the page-by-page review: all 23 Settings
sections, the Journal views, the 10 visible Skills tabs, the 7 Memory tabs and
their sub-views, the Strategy Studio and Graph Studio panels, the standalone
consoles, and Pages/Tasks/Jobs — 119 rows. Appendix D adds one row per module for
the remaining workspaces: Portfolio, Charts, Backtest, ML Lab, Canvas, Code,
Model Runtime, MCP, Capability Studio, Artifacts, Fundamentals/Company, Factors,
Plugins and UI Builder — 85 rows. Appendix E breaks the three biggest tab bodies
into modules: Dashboard 10, Economics 6, Market News sub-panels 6, Market Discover
sub-components 10 — 32 more rows. Appendix F covers the transcript stack: Stock
detail 3, Chat transcript 16, Response blocks 22, Bots 20, Agent workspace 10,
pickers/command surfaces 7 — 78 more rows. 314 page rows in total, each with its
own verdict and at least one `file:line` finding. Appendix G records the visual
pass on the pinned build: Dashboard, Charts, Portfolio, Journal, Strategy Studio,
Skills, Eclipse Memory, Backtest and the Settings body rendered and reviewed from
pixels, plus the loading/crash states of Economics, Market News and Market Discover.

**Evidence**

- Source: pattern counts over the whole tree, plus `file:line` citations below.
- Visual: five shipped screenshots (`docs/figures/readme/02…06`) and the
  Investor Eye HUD captures (`docs/media/investor-eye-hud-*.jpg`).
- The live dev server (127.0.0.1:3100) would not render data screens during this
  review — every route that needs a quote or JDDS read held a loading skeleton.
  So pages without a shipped screenshot are judged from their code, and this is
  called out per page.

**Measured after the sweep** (occurrences in `src/**/*.tsx`):

| Marker | Count | Meaning |
|---|---|---|
| `rounded-full` | 707 | almost every chip, badge, filter, avatar, toggle, status |
| `font-bold` / `extrabold` / `black` | 948 | weight used as hierarchy |
| `text-[10px]` | 3,843 | the new floor is also the default |
| `bg-primary/10` or `/15` | 385 | accent tint on tiles, active rows, chips |
| `animate-*` | 509 | mostly spinners (fine), some spin-slow decoration |
| `gradient` | 72 | 5 real (fal/Chart), the rest chrome |
| `shadow-[…]` | 25 | arbitrary glows and float shadows |

---

# The three problems that remain

## 1. Every status is a tinted pill

707 `rounded-full` uses, and the status chips also carry a hue each. One screen
routinely ships four or five competing colours:

- `market-stock-tables.tsx:123` — ticker chip: `bg-primary/5 … rounded-full font-bold`
- `alerts-client.tsx:539` — status: `text-[10px] font-bold … rounded-full border` + tone colour
- `mcp/primitives.tsx:33` — effect: `rounded-full text-[10px] font-bold border` + `EFFECT_CLASS`
- `eclipse-memory-screen.tsx:817` — outcome: `rounded-full … text-[10px] font-bold`
- `provider-list.tsx:109` — `rounded-full text-[10px] font-bold border border-primary/30 bg-primary/10`
- `artifacts-screen.tsx:449,674` — tags and filter chips
- `news-feeds-panel.tsx:109` — feed state chip

The pill is doing three jobs at once (shape, state, emphasis), so none of them
reads. `text-[10px] font-bold` on a coloured capsule is the single most repeated
component in the app.

**Fix:** one status treatment — a 6px dot plus normal-case text in the text role,
no border, no fill. Keep `rounded-full` for toggles, avatars and dots only.

## 2. The accent is everywhere, so it leads nowhere

385 `bg-primary/10|15` tinted surfaces. Every active row, filter, tile and icon
gets lime, so the primary action and the one number that matters do not stand
out:

- `news-pagination.tsx:69` — active page carries a **violet glow**:
  `shadow-[0_0_10px_rgba(139,92,246,0.15)]` (a leftover from the old palette)
- `news-detail-dialog.tsx:30` — a 288px `rounded-full blur-[70px]` colour blob
  behind the dialog
- `journal/reviews.tsx:186` — the same 224px blurred blob inside a review card
- `market-bubbles.tsx:903` — the page-title icon spins (`animate-spin-slow`)
- `market-bubbles.tsx:1154` — a decorative `Orbit w-16 h-16 animate-spin-slow`
- `aurora-settings.tsx:144,158` — preview swatches use radial/linear gradients
  (fine, they are previews)
- `market-overview.tsx:1292`, `market-overview-global-markets.tsx:139-205`,
  `customization-settings.tsx:536-641`, `sidebar-settings.tsx:206` — active state
  is accent tint + accent border, on every control

**Fix:** neutral active state (`bg-white/[0.06]` + hairline), accent reserved for
the primary action and the one figure per screen. Delete the violet glow and the
blur blob — both are legacy palette artefacts.

## 3. Weight inflation on 10px labels

948 bold/extrabold/black uses, almost all on 10–11px text:

- `news-saved-view.tsx:131` — `font-extrabold` ticker
- `news-detail-dialog.tsx:50` — `text-[10px] font-extrabold … font-mono`
- `data-sources-panel.tsx:538` — `rounded-full text-[10px] font-bold`
- `mcp-settings.tsx:83` — `text-[10px] font-bold … UNTRUSTED`
- `manage-models-dialog.tsx:215` — `text-xs font-bold` primary button
- `alerts-client.tsx:539`, `settings.tsx:267`, `eclipse-memory-screen.tsx:817,833`

At 10px, bold closes counters and turns a row of labels into a texture. Small
text should get **bigger**, not heavier.

**Fix:** 500 is the cap below 12px; 600 only for page titles. Sweep
`font-(bold|extrabold|black)` → `font-medium` where the element is ≤ 11px.

---

# Primary tabs

| Page | Modules | Visual? | Verdict | What still needs work |
|---|---|---|---|---|
| Eclipse Agent (`stock-chat.tsx`) | 82kb + rail | shipped | Light | Composer has three competing pills (model · Auto · mic) around a 10px row; chat list truncates every title at ~24 chars with no date column; the giant wordmark is the one moment and works |
| Charts (`charts/*`) | 6, 92kb | code | Medium | The chart is the product — it should be the single rich element, but the screen stacks four rails (`charts-rails`, `charts-dom`, `charts-orderflow`, `charts-header`) with equal visual weight; `charts-orderflow.tsx:147` micro-bars; 79 `text-[10px]` labels |
| Dashboard (`dashboard/home-*`) | 10, 187kb | code | Heavy | 30 grids, 25 stat components, 38 chart refs, 74 `UNAVAILABLE` strings. Equal-card mosaic; mini charts inside stat cards; "Key takeaway" micro-labels; three simultaneous accents (lime, emerald, rose) |
| Command Center (`dashboard-screen.tsx`) | 32kb | code | Medium | Same widget grid, plus a dashboard switcher with rename/duplicate/set-default/delete icon row (`:532-544`) — four 1px buttons with no labels |
| Investor Eye (`investor-eye/*`) | 9 | shipped + HUD | Heavy | Graticule + reticle + corner ticks + 7px mono labels; five hues on the map legend; panel chrome (`hud-chrome.tsx:77`) is a 60px black shadow. The map is the moment; everything around it competes |
| Market Discover (`market-overview*`) | 2, 205kb | shipped | Heavy | 3 rows of 6 identical index cards (`:1149,1395,2146`); earnings calendar packs a ticker + signed number into every cell; `Hide`/`Customize` repeated on every section; 106 arbitrary px values |
| Portfolio (`portfolio/*`) | 7, 114kb | code | Medium | 45 chart refs, 19 grids, 22 cards; fund cards use the same shell at the same weight; `fund-dialogs.tsx:28` `text-xs font-bold` primary button |
| Journal (`journal/*`) | 26 | code | Heavy | 12 view modules behind one tab (overview, trades, detail, calendar, daily, notebook, playbook, reviews, psychology, analytics, AI review, settings) with no visual hierarchy between them; two calendars (`mini-calendar`, `month-calendar`) with different rules |
| Market News (`market-news.tsx`) | 1, 62kb | code | Heavy | Violet glow pagination; blurred blob behind the detail dialog; extrabold tickers; 8 layout/density settings in a panel of their own (`news-settings-panel`) |
| Market Bubbles (`market-bubbles.tsx`) | 1, 61kb | shipped | Medium | Bubble map is genuinely the product's moment; but the title icon spins, a decorative orbit spins, and the metadata under every bubble is 10px mono with no hierarchy |
| Economics (`economics/*`) | 6, 97kb | code | Medium | Calendar + dashboard + snapshot + filings + panel all coexist; the pill mode toggle (`calendar.tsx:176`) and accent dots (`:170`) are the only active signal |
| Price Alerts (`alerts-client.tsx`) | 1, 50kb | code | Medium | Four equal stat cards + a ring-selected list; status is the tinted pill; 40 arbitrary px |
| Strategy Studio (`strategy-studio/*`) | 27, 211kb | code | Heavy | 50 cards, 18 grids, 14 `<h2>` sections, 6 accent tiles. A five-stage rail (`stage-rail.tsx`) around a page that is really twelve panels; every panel is a glass card of the same size |
| Workflows / Graph Studio (`graph-studio/*`) | 22, 361kb | shipped | Medium | Gallery fixed (lead card, no glow); the canvas (`graph-canvas`, node inspector, run panel, history, schedule, webhook) is 46kb of chrome; five side panels |
| Skills (`skills/*`) | 32, 377kb | code | Heavy | 11 tabs, 27 cards, 23 grids, 21 empty states; RSL control panel alone is 46kb |
| Eclipse Memory (`eclipse-memory/*`) | 6, 176kb | code | Heavy | One 113kb screen with a 4-metric strip, 54 cards, 7 tabs, 12 empty states; 186 arbitrary px values |
| Artifacts (`artifacts/*`) | 2, 51kb | code | Medium | Tag pills; the detail pane and the list use the same card; good empty states |
| Tables (`tables/*`) | 3, 32kb | code | Light | Clean; one 24px title, one refresh, one dialog |

---

# Secondary surfaces

| Surface | Modules | Verdict | Notes |
|---|---|---|---|
| Settings | 25 files, 23 sections | Heavy | Four groups, 23 sections, each an accordion of glass cards. Fine as an index, but every section repeats the same card + tinted pill + bold 10px label. `settings.tsx:267,780` |
| Model Runtime | 7 panes | Medium | Tabs + four equal cards; `debug-pane.tsx:116` uses `bg-primary/10` for inline code |
| MCP servers | 5 panels + 50kb settings | Medium | `UNTRUSTED` is a rose bold pill (`mcp-settings.tsx:83`); filter chips are accent pills |
| Capability Studio | 5 | Medium | 15 stat components, 6 sections; `generated-section.tsx:335` adds a sky pill on top of the palette |
| Backtest | 9 | Medium | 43 cards, 17 grids, 6 sections — a report page built from cards; the edge report (`edge-report-panel`) is the one thing that should lead |
| ML Lab | 2, 50kb | Medium | 44 cards, 9 grids, 6 charts |
| Research Data | 1 | Light | Two 4-up grids; reads fine |
| Sources | 1 | Light | 10 cards, no pills, no arbitrary values |
| Plugins | 2 | Light-Medium | Gallery cards with `rounded-full` version chips |
| Pages / Tasks / Jobs | 1 / 1 / 5 | Light | Small, plain, no slop markers |
| Code workspace | 18 | Light | Diff viewer, task list, approvals; the only colour is add/del (correct) |
| Canvas | 16 | Medium | AI panel chips are pills, dock panels use 10px labels; the rest is tool chrome |
| Editor | 1 | Light | Monaco shell |
| Factor Lab | 1 | Medium | 6-up metric strip (`:313,408`), 15 cards |
| Search | 1 | Light | Results list, 16 cards |
| Bots | 1 | Light | Ghost-face avatars are a genuine signature detail — keep |
| Company / stock detail | 3 | Medium | Fundamentals panel is 36kb with 57 chart refs; skeleton rows pulse |
| Strategy sub-panels | 27 | Heavy | See above |
| Skills sub-panels | 32 | Heavy | See above |
| Memory sub-panels | 6 | Heavy | See above |
| UI Builder | 2 | Light-Medium | 7 `<h2>`s in one screen |

---

# Standalone routes

| Route | Verdict | Notes |
|---|---|---|
| `/login` | Light | Single card, no decoration; correct |
| `/theses` | Medium | Client app + `ChatDock`; inherits the chat dock chrome |
| `/terminal` | Light | Real terminal window; the one place dense mono is right |
| `/events` | Medium | Console list (`events-console.tsx`, 20kb) |
| `/fabric` | Medium | Console list (`fabric-console.tsx`, 18kb) |
| `/recovery` | Medium | `recovery-console.tsx`, 23kb — a long form; check badge pills |
| `/alerts` | Medium | Same alert UI as the tab |
| `/figure`, `/app-view` | Light | Single shared block, no chrome |

---

# Copy

- Page descriptions are still long on the older screens:
  `alerts-client.tsx:372` — "Watch prices, volumes and indicators — get notified on
  Telegram, Discord, ntfy or any webhook when conditions fire. Every alert is
  archived in History." Two sentences where one would do.
  `market-bubbles.tsx:901` is better ("every bubble is a real priced instrument,
  sized by 24h traded value").
- 74 `UNAVAILABLE`/empty strings in the dashboard alone — honest, but they are
  rendered as 10px mono text in the same weight as real values, so an empty
  screen looks like a broken one.
- Loader copy "⠹ fetching…" (`market-stock-tables.tsx:134`) uses a Braille spinner
  character plus `animate-pulse`; `Loader2` is already the house spinner.

---

# Motion

- 509 `animate-*`: the overwhelming majority are `animate-spin` on `Loader2`
  (correct). Remaining decoration: `animate-spin-slow` on the Market Bubbles
  title icon and empty-state orbit; `animate-pulse` on static skeleton rows and
  on the "fetching" glyph.
- Hover lifts are gone from cards (sweep), but `hover:shadow-*` survives on
  `market-news.tsx:1121` and `market-bubbles.tsx` cards.
- `chart-widget.tsx` toolbar switches animate a `left` offset
  (`left-3`/`left-0.5` with `transition-…transform`), which does not actually
  transition position — a dead transition.

---

# Charts

- `charts/`, `market-overview`, `fundamentals` and `portfolio` carry 45–91 chart
  references each. Charts are the product's content, so the problem is not their
  number but their equality: in Market Discover the sector bars share one green
  ramp with no leading series; in Portfolio the widget grid gives a sparkline the
  same card as a table.
- `home-primitives.tsx:487-494` draws a diverging micro-bar in every list row.
  Acceptable as a ranked list, wrong as a decoration on every row.
- ECharts tooltips deliberately reuse `.glass-tooltip` (documented) — correct.

---

# Prioritised plan

**P0 — one afternoon, biggest visible change**

1. Status system: replace every coloured `rounded-full` status chip with a dot +
   sentence-case text. Start with `alerts-client`, `mcp/primitives`,
   `eclipse-memory`, `provider-list`, `data-sources-panel`.
2. Delete legacy colour artefacts: the violet pagination glow
   (`news-pagination.tsx:69`) and the two blurred colour blobs
   (`news-detail-dialog.tsx:30`, `journal/reviews.tsx:186`).
3. Weight sweep: `font-(bold|extrabold|black)` → `font-medium` wherever the
   element is ≤ 11px.
4. Kill decoration that moves: `animate-spin-slow` on the Market Bubbles title
   icon and the empty-state orbit; `hover:shadow-*` on news cards.

**P1 — the structural pages**

5. Market Discover: give the index row a lead card and a compact strip instead of
   six equal cards; reduce the earnings calendar to date + count and open a list.
6. Dashboard: replace the equal-card mosaic with one leading chart and a compact
   stat strip; move `UNAVAILABLE` into a single muted state.
7. Investor Eye: neutralise the panel chrome and keep lime for pins and the
   reticle only; drop the 7px mono labels to 10px.
8. Strategy Studio / Skills / Memory: collapse the panel count — these three are
   the largest surfaces in the app (211/377/176kb) and every panel is the same
   glass card.

**P2 — polish**

9. Copy: one sentence per page description.
10. `transition-[…]transform` on `left-*` switches → `transition-transform` on
    `translate-x`.
11. Charts: one accent per chart, one leading chart per screen.

---

# Appendix A — already applied (2026-12-08)

| Change | Count |
|---|---|
| `text-[7-9px]` → `text-[10px]` | 1,326 |
| `uppercase` removed from labels | 1,156 |
| `tracking-widest/wider/[Nem]` → `tracking-normal` | 706 |
| `transition-all` → named transition list | 287 |
| `hover:scale-*` removed from non-press surfaces | 18 |
| `font-serif` removed (token resolved to sans) | 91 files |
| accent-coloured page-title icon tile → text role | 1 component, all pages |
| Market Discover header copy/control/actions | `market-overview.tsx` |
| BMO/AMC earnings chips neutralised | `earnings-calendar.tsx:216` |
| Investor Eye scanlines removed, graticule neutral | `investor-eye/hud-chrome.tsx` |
| fabricated sparkline deleted | `dashboard/home-cards.tsx` |
| Workflows lead card, no glow, no sparkle | `graph-studio/graph-home.tsx` |
| sidebar brand no longer scales, badges quiet | `layout/sidebar.tsx` |
| search placeholders shortened | `layout/top-bar.tsx` |

# Appendix B — per-directory markers

```
page                  cards grids stats  h2 charts empty
eclipse-memory          54    12     0   1      4    12
strategy-studio         50    18     0  14     12     4
ml-lab                  44     9     0   1      6     3
backtest                43    17     2   6     29     1
artifacts               37     6     0   1      4     5
code                    30     2     0   1      0     3
skills                  27    23     0   2     12    21
canvas                  22     2     0   1      7    10
portfolio               22    19     0   0     45     3
fundamentals            20    23     0   0     57    12
model-runtime           19     3     0   0      0    10
search                  16     2     0   5      0     0
factors                 15    10     0   4      2     4
jobs                    15     2     0   1      0     0
economics               14    14     0   0     16    10
plugins                 14     2     0   1      0     0
capability-studio       13     7    15   6      0     7
dashboard               10    30    25   3     38    74
```

(Counts are source occurrences, not rendered elements.)

---

# Appendix C — per-page review

This is the line-by-line layer the earlier tables summarised. Every row is one
navigable page (tab, sub-tab, panel or console), with its verdict and at least one
`file:line` finding.

## C1. Settings — 23 sections

Every section is the same shell: a `SectionHeader` (icon tile + title + a 20–35
word description) followed by a stack of glass `Panel`s. That shell is the main
finding: 23 pages share one layout, one description length and one card weight.
Example copy: `settings.tsx:799` ("How the app opens and behaves, plus centralized
theming — branding, typography, colors, radius, density and motion. …").

| # | Section | Verdict | Finding |
|---|---|---|---|
| 1 | General | Heavy | `settings.tsx:795` wraps `CustomizationSettingsPanel` (57kb, 8 sub-groups) which paints a three-stop gradient swatch at `customization-settings.tsx:1054` — a hue gradient used as a colour sample |
| 2 | Persona | Medium | `settings.tsx:750` renders Persona at `max-w-5xl` while all 22 other sections are `max-w-3xl`; active persona card is a gradient surface (`personas-settings.tsx:107`) |
| 3 | UI Sounds | Medium | `sound-settings.tsx:143` — "custom" badge is `text-[10px] font-bold … rounded-full` |
| 4 | Voice | Light | `voice-settings.tsx:172` — the only marker is a 10px amber note; no pills, no tint |
| 5 | AI / LLM | Heavy | `ai-provider-settings.tsx:128` — provider state is `rounded-full … text-[10px] font-bold` plus a per-state colour; 44kb panel |
| 6 | Agents | Medium | `settings.tsx:875` → `agents-settings.tsx:188` mixes `text-[10px] font-semibold` meta with full-size body text in the same card |
| 7 | Investor Eye | Medium | `settings.tsx:890` stacks three `SubSection`s (icon + title + description each) above a feature-map of coloured chips |
| 8 | Economics | Medium | `settings.tsx:930` → `provider-registry-panel.tsx:652` status = `rounded-full text-[10px] font-bold border` |
| 9 | Analytics | Medium | `analytics-settings.tsx:43` — `text-[10px] font-bold` labels above every metric |
| 10 | Sidebar & Navigation | Medium | `sidebar-settings.tsx:94` — `text-[10px] font-bold` under each reorder row |
| 11 | Market Data | Heavy | `settings.tsx:988` market row active state = `bg-primary/10 border-primary/40 shadow-sm shadow-primary/10` (tint + coloured shadow); five stacked `SubSection`s |
| 12 | News | Heavy | `settings.tsx:1066` stacks three panels, each with its own header; `news-settings-panel.tsx:73` bold 10px section labels |
| 13 | Alerts | Heavy | `alert-notifications-settings.tsx:583` — delivery state = emerald `rounded-full … text-[10px] font-bold` |
| 14 | Data & Storage | Medium | `settings.tsx:1093` — four destructive outline buttons + a 10px footnote; no grouping by severity |
| 15 | Git | Light | `settings.tsx:1127` → `git-panel.tsx:217` uses a `Sparkles` glyph for "draft message" (the one AI-sparkle left in Settings) |
| 16 | MCP Servers | Heavy | `mcp-settings.tsx:83` — `UNTRUSTED` is a rose `rounded-full … text-[10px] font-bold`; 49kb panel |
| 17 | Security | Medium | `security-settings.tsx:156` — risk level is a bordered 10px chip |
| 18 | Money Guardrails | Medium | `money-guardrails-settings.tsx:272` — decision text is `text-[10px] font-bold` + tone colour |
| 19 | Broker connection | Heavy | `trading-settings.tsx:257` — status = `rounded-full … text-[10px] font-bold tracking-wide`; 40kb panel |
| 20 | Risk & AI | Medium | `risk-ai-settings.tsx:147` — acknowledgement button is an accent-tinted pill |
| 21 | Connections | Medium | `connections-settings.tsx:327` — channel state = emerald pill + dot + text, three signals for one state |
| 22 | Updates | Medium | `updates-settings.tsx:197` — channel badge is `rounded-full … text-[10px] font-bold` |
| 23 | System | Light | `settings.tsx:1176` — plain rows with `StatusDot`; the cleanest section in Settings |

## C2. Journal — views and settings

The Journal tab is 26 modules with no visible hierarchy. The repeated accent CTA
is copy-pasted in eight files:
`overview.tsx:36`, `calendar.tsx:121`, `daily-journal.tsx:164`, `notebook.tsx:79`,
`playbook.tsx:84`, `ai-analysis.tsx:74`, `ai-review.tsx:58`,
`broker-sync-settings.tsx:716` — all
`rounded-xl border border-primary/40 bg-primary/15 text-primary … text-xs font-bold`.

| View | Verdict | Finding |
|---|---|---|
| Overview | Medium | `overview.tsx:36` — accent CTA above the fold; no single lead metric |
| Trades | Heavy | `trades.tsx:363` — R-multiple shown as `rounded border-primary/25 bg-primary/10 font-mono text-[10px] font-bold` inside every row |
| Trade detail | Medium | `trade-detail.tsx:192` — same accent chip in the header |
| Calendar | Medium | `calendar.tsx:121` — pill CTA beside the month grid |
| Month calendar | Light | `month-calendar.tsx:108` — 10px mono weekday headers, otherwise calm |
| Mini calendar | Medium | `mini-calendar.tsx:178` — daily P&L is `font-mono text-[10px] font-bold` in emerald/rose |
| Daily journal | Medium | `daily-journal.tsx:164` — pill CTA; prose body is good |
| Notebook | Medium | `notebook.tsx:79` — pill CTA in a 5kb view |
| Playbook | Medium | `playbook.tsx:84` — pill CTA |
| Reviews | Heavy | `reviews.tsx:186` — 224px `rounded-full bg-primary/10 blur-[70px]` glow inside the card |
| Psychology | Medium | `psychology.tsx:81` — `font-mono text-3xl font-bold` for a score; 700 weight at display size |
| Analytics | Medium | `analytics-view.tsx:126` — "R Distribution" is `text-[10px] font-bold` above a chart |
| AI analysis / AI review | Medium | `ai-analysis.tsx:74`, `ai-review.tsx:58` — identical pill CTA in both panels |
| Trade replay | Light | `trade-replay.tsx:132` — 10px mono meta only |
| Insights | Light | `insights.tsx` — no marker; the cleanest Journal view |
| Journal settings | Medium | `journal-settings.tsx:113` — section heading is `text-[10px] font-bold` instead of a real heading level |
| Broker sync | Medium | `broker-sync-settings.tsx:716` — bold 10px primary action; 28kb form |

## C3. Skills — 10 visible tabs

11 tabs in `SKILLS_TABS` (`app-screens.ts:76-85`), one hidden (`start`). Every tab
is a stack of glass cards with a coloured pill header — 27 cards and 23 grids
across the group.

| Tab | Verdict | Finding |
|---|---|---|
| Library | Medium | `skill-library.tsx:224` — item meta is `text-[10px] font-bold`; detail pane `skill-detail.tsx:349` repeats the pill |
| Start Here (hidden) | Light | `skills/onboarding.tsx` — not reachable from the tab bar |
| Learn a Skill | Medium | `guided-learn.tsx:114` — "draft · inert" is a slate `rounded-full … text-[10px] font-bold` |
| Learning Queue | Heavy | `learning-queue.tsx:88` — accent pill per row; 8 bold markers in 8kb |
| Learning Journey | Medium | `learning-journey.tsx:175` — node kind = `rounded-full … text-[10px] font-bold` + `KIND_STYLE` colour |
| Project Skills | Medium | `project-skills.tsx:177` — same chip pattern |
| Bundles | Medium | `skill-bundles.tsx:181` — "locked" is an emerald pill |
| Evaluation Center | Light | `evaluation-center.tsx:148` — 10px bold inside a table cell only |
| Execution Activity | Medium | `execution-activity.tsx:129` — status is `text-[10px] font-bold` in emerald/sky/rose |
| Maintenance | Heavy | `skill-maintenance.tsx:135` — `PINNED` is an accent `rounded-full … text-[10px] font-bold` |
| Experiments | Medium | `rsl-experiments-panel.tsx:222` — rose pill for failures |
| RSL control / operator panels | Heavy | `rsl-control-panel.tsx:875`, `rsl-operator-panel.tsx:527` — accent-tinted action buttons throughout a 45kb / 29kb panel |

## C4. Eclipse Memory — 7 tabs

One 113kb screen, 7 tabs, 12 sub-views, 54 cards. Every view opens with a 4-up
metric strip and a bold 10px caption.

| Tab (sub-view) | Verdict | Finding |
|---|---|---|
| Overview | Medium | `eclipse-memory-screen.tsx:1032` — tile label `text-[10px] font-bold` |
| Facts · Browse | Medium | `:1646` — "Why this memory exists" is a bold 10px heading |
| Facts · Lifecycle | Heavy | `:314` — 9 lifecycle views (`Lifecycle` at `:248`) each a 4-up tile strip; active = accent tint (`:429`) |
| Sessions · list | Medium | `:1138` — result count is bold 10px |
| Sessions · search | Medium | `:941` — every hit carries `rounded-full … text-[10px] font-bold` role/kind chip |
| Review · Suggestions | Light | `:1906` — plain scope text |
| Review · Learning reviews | Heavy | `:817` — outcome chip is `rounded-full … text-[10px] font-bold` + tone |
| Preferences · Learned | Medium | `preferences-panel.tsx:127` — bold 10px row labels |
| Preferences · Snapshot | Medium | `:687` — "Excluded (n)" bold 10px; budget bars |
| Settings · Policies / Providers / Profiles | Medium | `settings-panel.tsx:146` — policy scope is a `rounded-full … text-[10px]` chip |
| Maintenance · Diagnostics | Light | `:1980` — "Retrieval probe" bold 10px, otherwise plain |
| Maintenance · Files | Medium | `:1372` — bold 10px file header |
| Maintenance · Health & data | Light | `:2097` — status dot only |

## C5. Strategy Studio — panels

27 files, 211kb, 14 `<h2>` sections, 50 cards. The shared finding is density: every
panel is 10px mono labels inside a glass card, so nothing leads. Stage rail has
five equal steps.

| Panel | Verdict | Finding |
|---|---|---|
| Stage rail | Medium | `stage-rail.tsx:75` — each step is a `rounded-full` numbered chip + mono 10px |
| Studio header | Light | `studio-header.tsx:30` — accent bar `h-6 w-1 rounded-full` |
| Spec builder | Medium | `spec-builder.tsx:26` — inputs are `font-mono text-[10px]` |
| Rule tree | Medium | `rule-tree.tsx:28` — same 10px mono input as the builder |
| Data preflight | Medium | `data-preflight.tsx:99` — verdict chip `font-mono text-[10px] border` |
| Research studio | Medium | `research-studio.tsx:194` — 10px mono meta |
| Method discovery | Medium | `method-discovery-panel.tsx:150` — `rounded-full border-white/10 … text-[10px]` per method |
| Research intelligence | Medium | `research-intelligence-panel.tsx:157` — 10px mono |
| Research journal | Medium | `research-journal-panel.tsx:113` — 10px mono |
| Paper trading | Medium | `paper-panel.tsx:83` — "no orders · paper only" in 10px mono |
| Live strategy | Medium | `live-strategy-panel.tsx:111` — 10px mono status |
| Portfolio | Medium | `portfolio-panel.tsx:65` — 10px mono |
| Portfolio stress lab | Medium | `portfolio-stress-lab.tsx:59` — 10px mono |
| Experiment history | Medium | `experiment-history.tsx:64` — 10px mono |
| Version panel | Medium | `version-panel.tsx:134` — 10px mono |
| Thesis panel | Medium | `thesis-panel.tsx:49` — label `text-[10px]` |
| System health | Medium | `system-health-panel.tsx:61` — 10px mono |
| Strategy library | Medium | `strategy-library.tsx:63` — 10px mono count |
| Result panels | Medium | `result-panels.tsx:30` — 10px mono |
| Share card | Medium | `share-card.tsx:59` — accent chip `border-primary/40 bg-primary/10 font-mono text-[10px]` |

## C6. Graph Studio — panels

22 files, 361kb. The gallery is fixed; the workspace is five side panels plus a
canvas, and three of them carry a glow or a pulsing dot.

| Panel | Verdict | Finding |
|---|---|---|
| Canvas | Medium | `graph-canvas.tsx:368` — zoom reads `min-w-[38px] … text-[10px]`; canvas controls are the densest chrome |
| Node inspector | Heavy | `node-inspector.tsx:914` — capabilities are `rounded-full bg-white/5 … text-[10px]`; 44kb |
| Assistant panel | Medium | `assistant-panel.tsx:683` — tool badge `bg-primary/15 text-primary text-[10px] font-medium` |
| Run panel | Medium | `run-panel.tsx:33` — running = `bg-sky-400 animate-pulse` (live, acceptable) |
| History panel | Medium | `history-panel.tsx:28` — same pulsing sky dot for a historical run state |
| Schedule panel | Medium | `schedule-panel.tsx:218` — 10px tracked label |
| Webhook panel | Medium | `webhook-panel.tsx:145` — 10px tracked label |
| Node search | Heavy | `node-search-panel.tsx:222` — drawer casts `shadow-[-24px_0_80px_rgba(0,0,0,0.55)]` |
| Node test | Light | `node-test-panel.tsx:120` — 10px hint only |
| Health panel | Medium | `graph-health-panel.tsx:78` — error banner = rose 10px |
| Execution dock | Medium | `execution-dock.tsx:83` — `animate-pulse bg-sky-400` for running |
| Config field | Medium | `config-field.tsx:194` — 10px field labels across 32kb |
| Node | Medium | `eclipse-node.tsx:399` — hover control has a custom float shadow + `hover:scale` (removed) |
| Edge | Light | `eclipse-edge.tsx:107` — round handle, `shadow-lg backdrop-blur-md` |
| Onboarding | Light | `graph-onboarding.tsx:63` — 10px semibold step text |
| Screen shell | Medium | `graph-studio-screen.tsx:542` — status strip is a `rounded-full … text-[10px] tabular-nums` |

## C7. Standalone consoles

| Console | Verdict | Finding |
|---|---|---|
| `/events` | Medium | `events-console.tsx:432` — every row ends in a 10px `text-zinc-600` timestamp; console palette (zinc) is off-system |
| `/fabric` | Medium | `fabric-console.tsx:57` — labels are `text-[10px] tracking-wide text-muted-foreground` |
| `/recovery` | Medium | `recovery-console.tsx:438` — code tokens are `rounded bg-white/5 px-1.5 … text-[10px] text-zinc-300` |
| `/theses` | Medium | `theses-client.tsx:68` — `<h1 className="text-2xl font-bold">` — a 700 title, against the page-title rule |
| `/terminal` | Light | `terminal-window.tsx:23` — mono 11px header, appropriate for a terminal |
| `/alerts` | Medium | Same surface as the Price Alerts tab (`alerts-client.tsx`) |
| `/login` | Light | `login-form.tsx` — clean; no marker |
| `/figure`, `/app-view` | Light | Single shared block, no chrome |

## C8. Pages · Tasks · Jobs

| Page | Verdict | Finding |
|---|---|---|
| Pages | Medium | `pages-screen.tsx:301` — draft state = amber `rounded … font-mono text-[10px] font-bold tracking-wide` |
| Tasks | Light | `tasks-screen.tsx:179` — 10px meta only |
| Jobs list | Light | `jobs-screen.tsx:78` / `job-list.tsx:21` — 12px empty state, plain |
| Job detail | Light | `job-detail.tsx:72` — 14px name, no decoration |
| Job editor | Light | `job-editor.tsx:105` — 12px labels |
| Template picker | Light | `template-picker.tsx:25` — 13px heading |
| Search | Light | `search-screen.tsx:41` — result count is a `rounded-md … text-[10px] tabular-nums` chip (acceptable) |
| Sources | Light | `sources-screen.tsx:656` — sky dot for a live source |
| Research | Light | `research-screen.tsx:68` — accent rule `h-6 w-1 rounded-full` |
| Editor | Light | `editor-screen.tsx:56` — 15px heading |

---

# Appendix D — remaining workspace surfaces

One row per module for the workspaces that the summary tables only named. All of
these are **code-reviewed**; none has a shipped screenshot, so no visual claim is
made for them. Verdicts follow the same scale.

## D1. Portfolio — 7 modules

| Module | Verdict | Finding |
|---|---|---|
| `portfolio/index.tsx` | Light | Router only; no UI markers |
| `fund-manager.tsx` | Heavy | `:381` — 192px `rounded-full blur-[60px]` accent glow behind each fund card; 30kb |
| `fund-workspace.tsx` | Medium | `:105` — widget chrome badge is `rounded-full … font-mono text-[10px] font-bold` |
| `fund-dialogs.tsx` | Medium | `:12` — `labelCls` sets every dialog label to `text-[10px] font-bold`; `:28` primary button also bold |
| `widgets.tsx` | Heavy | `:236` — change chip is `rounded-md border … text-[10px] font-bold`; 51kb, 45 chart refs |
| `tax-lots-widget.tsx` | Medium | `:128` — per-lot tax chip is `font-mono text-[10px] font-bold` |
| `widget-primitives.tsx` | Medium | `:43` — `WidgetLabel` is bold 10px, so every portfolio widget inherits it |

## D2. Charts — 6 panels

| Panel | Verdict | Finding |
|---|---|---|
| `charts-screen.tsx` | Heavy | `:706` — the main canvas is `bg-black` with an inset white line, hard-coding a colour instead of the theme token; 33kb |
| `charts-header.tsx` | Medium | `:95` — interval badge is `rounded bg-accent/50 … text-[10px] font-bold` |
| `charts-rails.tsx` | Heavy | `:40` — the rail's section heading is an `h2` styled `text-[10px] font-bold` (heading level ≠ visual rank) |
| `charts-dom.tsx` | Medium | `:106` — depth-of-market symbol is `font-mono text-[10px] font-bold` |
| `charts-orderflow.tsx` | Medium | `:110` — profile label 10px tracked; `:147` micro-bar `h-1 rounded-full` |
| `charts-pane.tsx` | Medium | `:62` — pane repeats the `bg-black` + inset shadow canvas shell |

## D3. Backtest — 9 modules

| Module | Verdict | Finding |
|---|---|---|
| `backtest-screen.tsx` | Medium | `:93` — run meta is `font-mono text-[10px]`; `:203` accent bar `h-6 w-1 rounded-full` |
| `edge-report-panel.tsx` | Medium | `:67` — 10px mono meta above the report |
| `research-panel.tsx` | Medium | `:45` — verdict chip is `rounded-md border px-2 py-0.5 font-mono text-[10px]` |
| `shared/charts.tsx` | Light | No markers; plain chart helpers |
| `shared/edge-report-view.tsx` | Medium | `:42` — 10px mono caption |
| `shared/manifest-panel.tsx` | Medium | `:68` — 10px mono key/value rows |
| `shared/metric-grid.tsx` | Light | `:60` — plain 10px label, no chip |
| `shared/quant-figure-panel.tsx` | Medium | `:61` — 10px mono caption |
| `shared/trade-table.tsx` | Light | `:26` — `max-h-[300px]` scroll box only |

## D4. ML Lab — 2 modules

| Module | Verdict | Finding |
|---|---|---|
| `ml-lab-screen.tsx` | Medium | `:44` — metric caption is `text-[10px] tracking-wide text-white/50`; 45kb |
| `ml-figures-panel.tsx` | Medium | `:98` — figure tag is `rounded-full border-white/10 … text-[10px]` |

## D5. Canvas — 16 modules

| Module | Verdict | Finding |
|---|---|---|
| `canvas-screen.tsx` | Light | No UI markers; shell only |
| `canvas-center.tsx` | Light | `:138` — notice is a single 10px emerald line |
| `canvas-dock.tsx` | Medium | `:225` — active dock tab is `rounded-full bg-primary/15 … font-semibold` |
| `dock-panels.tsx` | Heavy | `:444` — run count is `rounded-full bg-primary/15 … text-[10px]`; 20kb |
| `canvas-rail.tsx` | Light | `:162` — 10px item meta |
| `canvas-ai-panel.tsx` | Medium | `:140` — AI proposal chip is `rounded-full … text-[11px]` |
| `canvas-banner.tsx` | Light | `:84` — accent icon button, no fill |
| `canvas-editors.tsx` | Light | No markers |
| `canvas-viewer.tsx` | Light | `:24` — `max-w-[72ch]` reading measure, correct |
| `canvas-workspace.tsx` | Light | `:54` — 11px error line |
| `code-editor.tsx` | Light | No markers |
| `browser-panel.tsx` | Medium | `:47` — button is an accent tint (`bg-primary/15 … hover:bg-primary/25`) |
| `document-editor.tsx` | Medium | `:121` — loading block is `animate-pulse bg-white/5` |
| `presentation-editor.tsx` | Medium | `:53` — slide label 10px tracked |
| `render-slide.tsx` | Light | `:67` — circular slide marker, `rounded-full` with intent |
| `visual-editor.tsx` | Light | `:147` — block count 10px |

## D6. Code workspace — 18 modules

| Module | Verdict | Finding |
|---|---|---|
| `code-screen.tsx` | Light | `:147` — `text-[15px]` heading (arbitrary size, consistent) |
| `code-tab.tsx` | Light | No markers |
| `task-list.tsx` | Medium | `:184` — image caption chip `rounded-md bg-background/60 … text-[10px]` |
| `task-detail.tsx` | Light | `:73` — 12px card body |
| `plan-panel.tsx` | Light | No markers |
| `plan-review.tsx` | Light | `:20` — 12px card body |
| `diff-viewer.tsx` | Medium | `:102` — hunk label `text-[10px] tracking-wide`; 21kb |
| `diff-file-tree.tsx` | Medium | `:80` — file meta 10px |
| `preview-panel.tsx` | Light | `:163` — status dot only |
| `project-bar.tsx` | Light | `:102` — 10px project label |
| `project-brief.tsx` | Medium | `:80` — names are `rounded-full border` chips |
| `standing-grants.tsx` | Light | `:57` — 10px explanatory text |
| `land-checks.tsx` | Light | `:56` — 12px card |
| `check-results.tsx` | Light | No markers |
| `checkpoint-panel.tsx` | Medium | `:128` — `<pre>` at 10px with `max-h-48` |
| `code-approvals.tsx` | Light | `:28` — 12px card |
| `scorecard-strip.tsx` | Light | `:15` — 11px strip |
| `worktree-actions.tsx` | Light | `:23` — 12px row |

## D7. Model Runtime — 7 panes

| Pane | Verdict | Finding |
|---|---|---|
| `model-runtime-screen.tsx` | Light | `:90` — 12px description |
| `providers-pane.tsx` | Medium | `:47` — provider id `text-[10px]` in the list |
| `models-pane.tsx` | Medium | `:74` — qualified id `text-[10px]` |
| `routing-pane.tsx` | Medium | `:70` — share bar `rounded-full bg-white/5` |
| `usage-pane.tsx` | Medium | `:40` — 10px tracked metric label |
| `health-pane.tsx` | Light | `:29` — 12px table |
| `debug-pane.tsx` | Medium | `:116` — inline code is `bg-primary/10 text-primary` (accent as syntax colour) |

## D8. MCP — 5 panels

| Panel | Verdict | Finding |
|---|---|---|
| `approvals-panel.tsx` | Medium | `:89` — approval state `text-[10px] font-bold` |
| `credentials-panel.tsx` | Medium | `:55` — "Credentials" heading bold 10px |
| `lifecycle-panel.tsx` | Medium | `:48` — "Connection lifecycle" heading bold 10px |
| `primitives.tsx` | Heavy | `:33` — effect chip `rounded-full text-[10px] font-bold` + `EFFECT_CLASS` colour |
| `server-editor.tsx` | Heavy | `:28` — field title bold 10px; 34kb editor |

## D9. Capability Studio — 5 modules

| Module | Verdict | Finding |
|---|---|---|
| `capability-studio-screen.tsx` | Light | `:112` — 11px hint |
| `gaps-section.tsx` | Medium | `:114` — gap id `rounded-full … font-mono text-[10px]` |
| `generated-section.tsx` | Heavy | `:220` status pill + `:335` sky pill — two extra hues over the lime/rose palette |
| `integrations-section.tsx` | Medium | `:146` — `rounded-full … font-mono text-[10px]` |
| `skills-section.tsx` | Medium | `:132` — same chip pattern |

## D10. Artifacts — 2 modules

| Module | Verdict | Finding |
|---|---|---|
| `artifacts-screen.tsx` | Medium | `:449` — tag chip `glass-card-subtle rounded-full … text-[10px]`; `:674` filter chips |
| `share-panel.tsx` | Medium | `:78` — share-state chip `rounded-full … text-[10px]` |

## D11. Fundamentals / Company — 3 modules

| Module | Verdict | Finding |
|---|---|---|
| `fundamentals/panel.tsx` | Heavy | `:159` — provenance chip `rounded-md border … font-mono text-[10px] font-bold`; 36kb, 57 chart refs |
| `fundamentals/filings-section.tsx` | Medium | `:230` — link `text-[11px] font-bold text-primary` |
| `company/sections.tsx` | Medium | `:107` — filter button bold 10px; `:170` skeleton rows `animate-pulse` |

## D12. Factors / Plugins / UI Builder — 5 modules

| Module | Verdict | Finding |
|---|---|---|
| `factors/factor-lab-screen.tsx` | Medium | `:188` — availability chip `rounded-full … bg-emerald-500/20` |
| `plugins/plugins-screen.tsx` | Medium | `:121` — pending count `text-[10px] … text-emerald-200/60` |
| `plugins/plugins-gallery.tsx` | Medium | `:50` — version chip `rounded-full bg-white/10 … text-[10px] text-zinc-400` (zinc is off-system) |
| `ui-builder/ui-builder-screen.tsx` | Light | `:306` — build meta 10px |
| `ui-builder/live-boundary.tsx` | Medium | `:24` — amber 10px boundary note |

## Visual evidence status

Real renders now exist for **every primary surface** in the fixed build
(\`HQdFOpUOknR3Pbkf8WXM3\`): the shell, Agent, Dashboard, Charts, Portfolio, all six
Journal views, Strategy Studio and stage 2, all five Skills groups, all seven
Memory tabs, Backtest, Artifacts, Market Bubbles, the Command Center picker, body
and all four other layouts, all 23 Settings sections and all six General sub-tabs,
and the bodies of Economics, Market News and Price Alerts — joined by the nine
shipped images (Agent, Market Discover, Market Bubbles, Workflows, Bots, six
Investor Eye HUD captures). Two surfaces remain code-only and are listed with
their reason in Appendix G26: Strategy stages 3-5 (needs a saved spec/backtest
that writes to user data) and the Investor Eye map body (never painted in the web
view).

## E1. Dashboard (`home` tab) — 10 modules

| Module | Verdict | Finding |
|---|---|---|
| `home-dashboard.tsx` | Medium | `:153` — page-level white radial wash `bg-[radial-gradient(60%_100%_at_50%_0%,rgba(255,255,255,0.05),transparent_70%)]` above the section stack |
| `home-cards.tsx` | Heavy | `:384` — pulsing dot is a loading state (fine), but the file is 29kb of equal cards with 16 micro-labels and a 3-tone legend |
| `home-primitives.tsx` | Heavy | `:523` — sentiment meter is a **three-hue gradient** (`from-rose-500/60 via-white/40 to-emerald-400/60`), the clearest hue-gradient left in the app |
| `home-alpha-cards.tsx` | Medium | `:310` — skeleton `animate-pulse` per card; 35kb with 23 micro-labels |
| `home-alpha-insights.tsx` | Medium | `:64` — fixed-height skeleton block `h-16 animate-pulse`; layout shifts when data lands |
| `home-trading-cards.tsx` | Medium | `:59` — amber "unsynced" pill `rounded-full … text-[10px] font-semibold` |
| `dashboard-screen.tsx` | Medium | `:498` — sample-data badge `rounded … font-mono text-[10px] font-bold tracking-wide`; four 1px icon actions at `:532-544` |
| `market-tabs.tsx` | Medium | `:84` — count is `text-[10px] font-bold` next to the tab label |
| `new-layout-dialog.tsx` | Medium | `:66` — dialog label `text-[10px] font-bold` |
| `onboarding.tsx` | Light | `:68` — accent tint on the selected tile only |

## E2. Economics (`economics` tab) — 6 modules

The same verdict pill is copy-pasted in three files:
`calendar.tsx:332`, `snapshot.tsx:210`, `panel.tsx:717` — all
`text-[10px] font-bold font-mono px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20`.

| Module | Verdict | Finding |
|---|---|---|
| `economics.tsx` | Light | `:172` — source count `font-mono text-[10px]` |
| `dashboard.tsx` | Medium | `:57` — headline figure is `text-2xl font-bold font-mono`, weight carrying the hierarchy |
| `calendar.tsx` | Heavy | `:332` — verdict pill; `:176` pill mode toggle; `:170` accent dot |
| `snapshot.tsx` | Heavy | `:210` — same verdict pill in a second surface |
| `filings-feed.tsx` | Medium | `:136` — button `bg-primary/10 … font-mono text-[11px] font-bold` |
| `panel.tsx` | Heavy | `:717` — same verdict pill a third time, inside a 40kb panel |

## E3. Market News sub-panels — 6

| Panel | Verdict | Finding |
|---|---|---|
| `news-pagination.tsx` | Heavy | `:69` — active page carries a **violet glow** `shadow-[0_0_10px_rgba(139,92,246,0.15)]` (old palette, untouched by the sweep) |
| `news-saved-view.tsx` | Medium | `:131` — ticker `font-extrabold text-primary bg-primary/10`; `:151` button `text-[10px] font-bold` |
| `news-detail-dialog.tsx` | Heavy | `:30` — 288px `blur-[70px]` colour blob behind the dialog; `:50` `font-extrabold` badge |
| `news-feeds-panel.tsx` | Medium | `:109` — feed state `rounded-full … text-[10px] font-bold` |
| `news-settings-panel.tsx` | Medium | `:73` — section label `text-[10px] font-bold` |
| `market-news.tsx` (list) | Heavy | `:1121` — card keeps `hover:shadow-lg`; `:704` accent-tinted action |

## E4. Market Discover sub-components — 10

| Component | Verdict | Finding |
|---|---|---|
| `market-overview-global-markets.tsx` | Heavy | `:335` — layout filter pill `rounded-full text-[10px] font-bold font-mono`; 52kb |
| `market-stock-tables.tsx` | Heavy | `:123` — exchange chip `rounded-full text-[10px] font-bold`; `:134` Braille spinner + `animate-pulse` |
| `market-fund-etf-tables.tsx` | Medium | `:80` — "Show:" is a bold 10px label beside a row of chips |
| `market-tables.tsx` | Medium | `:111` — accent-tinted action button |
| `market-data-console.tsx` | Light | `:74` — 10px explanatory paragraph |
| `earnings-calendar.tsx` | Medium | `:128` — range tab `rounded-lg … text-[10px] font-bold tracking-wide`; `:178` accent chip in every cell |
| `financial-data-console.tsx` | Medium | `:87` — provider chip `rounded-full … text-[10px]` |
| `volume-analytics.tsx` | Medium | `:154` — bar `bg-gradient-to-r from-primary/50 to-primary` (same-hue gradient, borderline allowed) |
| `asset-detail-chart.tsx` | Medium | `:463` — asset-type chip `bg-primary/10 font-mono text-[10px] text-primary`; 50kb |
| `market-loaders.tsx` | Light | `:27` — 10px mono loading line |

---

# Appendix F — transcript, response blocks, bots and agent surfaces

The chat and response stack is the largest remaining surface: 54 modules in
`chat/`, 27 in `response/`, 34 in `bots/`, 11 in `agent-workspace/`. Rows below
cover every module that carries visible chrome; icon primitives and providers are
grouped where they have no distinct finding.

## F1. Stock detail — 3 modules

| Module | Verdict | Finding |
|---|---|---|
| `stock-detail/verification-panel.tsx` | Medium | `:30` — state chip `rounded-md border … text-[10px] font-mono font-bold` |
| `stock-detail/charts/intelligence-panel.tsx` | Medium | `:173` — fixed `h-48 animate-pulse` skeleton per signal block |
| `stock-detail/charts/source-badge.tsx` | Light | `:42` — small mono 10px badge, no fill |

## F2. Chat transcript — 16 modules

| Module | Verdict | Finding |
|---|---|---|
| `chat/assistant-content.tsx` | Light | No UI markers |
| `chat/markdown.tsx` | Medium | `:175` — callout icon is `rounded-lg bg-primary/10 text-primary` |
| `chat/message-rail.tsx` | Light | `:188` — 1px rail, intentional |
| `chat/tool-cards.tsx` | Medium | `:29` — every tool result label is `font-mono text-[10px] tracking-wide` |
| `chat/chat-input.tsx` | Heavy | `:897` — recording dot pulses; 43kb with three competing pills around the field |
| `chat/activity-feed.tsx` | Light | `:172` — 10px meta |
| `chat/activity-item.tsx` | Light | `:129` — mono 10px timestamp |
| `chat/approval-card.tsx` | Medium | `:130` — round accent icon tile |
| `chat/clarification-card.tsx` | Medium | `:85` — identical round accent icon tile |
| `chat/quote-card.tsx` | Light | `:45` — small hover pill |
| `chat/sources-browser.tsx` | Medium | `:128` — source chips `rounded-full … text-[11px]` |
| `chat/parallel-agents-panel.tsx` | Medium | `:132` — `animate-pulse` bar while running (live, acceptable) |
| `chat/video-panel.tsx` | Medium | `:222` — rose `rounded-full … font-mono text-[10px]` badge |
| `chat/vision-panel.tsx` | Light | `:54` — 10px body |
| `chat/research-evidence-panel.tsx` | Medium | `:302` — evidence chip `rounded-full … text-[10px]` |
| `chat/chat-dock.tsx` | Heavy | `:714` — floating dock button is `glass-card … text-xs font-bold`; 44kb |

## F3. Response blocks — 22 modules

| Module | Verdict | Finding |
|---|---|---|
| `response/response-view.tsx` | Medium | `:83` — spinner is a `rounded-full border-2` |
| `response/blocks.tsx` | Heavy | `:122` — every callout paints a `bg-gradient-to-r … to-transparent` wash behind the text |
| `response/rich-blocks.tsx` | Medium | `:78` — numbered step `rounded-full ring-1` |
| `response/visual-blocks.tsx` | Light | `:112` — 10px mono caption |
| `response/data-table-block.tsx` | Light | `:138` — 10px mono caption |
| `response/financial-chart.tsx` | Light | No markers |
| `response/response-chart.tsx` | Light | `:223` — 10px note |
| `response/anatomy-block.tsx` | Medium | `:318` — numbered `rounded-full` marker |
| `response/model3d-block.tsx` | Medium | `:228` — same numbered marker |
| `response/interactive-block.tsx` | Medium | `:369` — `backdrop-blur-[1px]` + 40% scrim over the frame |
| `response/diagram-block.tsx` | Light | `:90` — amber 11px diagnostic |
| `response/mermaid-block.tsx` | Light | `:84` — 10px mono error |
| `response/layout-block.tsx` | Light | `:71` — 10px label |
| `response/simulation-block.tsx` | Medium | `:161` — amber simulation pill |
| `response/gallery-block.tsx` | Light | `:18` — 10px caption |
| `response/controls-block.tsx` | Light | `:142` — 10px caption |
| `response/inputs-block.tsx` | Light | `:82` — range track |
| `response/learning-map-block.tsx` | Medium | `:283` — milestone `rounded-full bg-primary/10 text-[10px] text-primary` |
| `response/node-graph-block.tsx` | Light | `:55` — zoom 10px mono |
| `response/flow-block.tsx` | Medium | `:191` — node chip `rounded-full … text-[11px]` |
| `response/response-actions.tsx` | Medium | `:35` — action buttons are pills |
| `response/figure-context.tsx` | Light | No markers |

## F4. Bots — 20 modules

| Module | Verdict | Finding |
|---|---|---|
| `bots/bots-screen.tsx` | Light | `:384` — 11px empty state |
| `bots/bot-chat.tsx` | Heavy | `:674` — accent pill above the transcript; 44kb |
| `bots/bot-chat-bubble.tsx` | Medium | `:37` — meta chip `rounded-full … text-[10px]` |
| `bots/bot-composer.tsx` | Medium | `:135` — accent-tinted tool button |
| `bots/bot-detail.tsx` | Heavy | `:579` — 10px status; 39kb form |
| `bots/bot-model-picker.tsx` | Light | `:132` — 10px hint |
| `bots/status-pill.tsx` | Heavy | `:42` — the canonical pill: `rounded-full border … text-[10px] font-semibold` |
| `bots/group-chat-room.tsx` | Heavy | `:1003` — mention chip; 47kb |
| `bots/group-bubble.tsx` | Medium | `:149` — reaction chip |
| `bots/create-bot-dialog.tsx` | Medium | `:463` — 10px body copy; 41kb |
| `bots/desk-room.tsx` | Light | `:177` — 10px state chip |
| `bots/ghost-customizer.tsx` | Light | `:116` — 24px swatch |
| `bots/run-history.tsx` | Light | `:141` — 10px attempt number |
| `bots/scheduler-dock.tsx` | Medium | `:57` — rose 11px error note |
| `bots/monitor-panel.tsx` | Medium | `:105` — accent-tinted button |
| `bots/bot-trading-section.tsx` | Heavy | `:460` — 10px everywhere; 41kb |
| `bots/trading/strategy-picker.tsx` | Light | `:45` — 10px description |
| `bots/trading/authority-strip.tsx` | Medium | `:54` — sky text button |
| `bots/bots-sidebar-panel.tsx` | Medium | `:372` — bold 10px section label; 27kb |
| `bots/bots-team-panel.tsx` | Light | `:99` — 10px description |

## F5. Agent workspace — 10 modules

| Module | Verdict | Finding |
|---|---|---|
| `agent-workspace/workspace.tsx` | Medium | `:250` — attention dot `rounded-full bg-primary` |
| `agent-workspace/ui.tsx` | Medium | `:86` — count chip `rounded-full … text-[10px] tabular-nums` |
| `agent-workspace/viewer.tsx` | Light | `:110` — mono 10px storage ref |
| `agent-workspace/permissions-panel.tsx` | Medium | `:75` — risk chip `rounded-md border … text-[10px]` |
| `agent-workspace/explain-panel.tsx` | Medium | `:159` — model chip `bg-primary/10 text-[10px] text-primary` |
| `agent-workspace/artifacts-panel.tsx` | Light | `:45` — 10px type label |
| `agent-workspace/changes-panel.tsx` | Medium | `:75` — `font-mono text-[11px] font-bold` +/- glyph |
| `agent-workspace/context-panel.tsx` | Light | `:65` — usage bar `rounded-full` |
| `agent-workspace/history-panel.tsx` | Light | `:71` — 10px day label |
| `agent-workspace/output-panel.tsx` | Medium | `:209` — count pill `rounded-full … text-[10px]` |

## F6. Pickers and command surfaces — 7 modules

| Module | Verdict | Finding |
|---|---|---|
| `screens/model-picker.tsx` | Light | `:222` — 10px hint |
| `screens/manage-models-dialog.tsx` | Medium | `:215` — `text-xs font-bold` primary button |
| `chat/model-selector.tsx` | Medium | `:65` — selector is a `rounded-full bg-accent/25` pill |
| `layout/global-search.tsx` | Medium | `:716` — `bg-gradient-to-t` fade overlay; 37kb palette |
| `chat/command-palette.tsx` | Medium | `:162` — shortcut chip `rounded-full bg-primary/10 text-[10px]` |
| `chat/command-dialog.tsx` | Light | `:118` — `kbd` 10px, correct keycap |
| `chat/mention-palette.tsx` | Light | `:88` — chip with muted text |

---

# Appendix G — visual pass on the pinned build

The production build finally completed (`BE_BUILD_WEBPACK=1`) and the Stable
window was promoted to `Gi8UKbH9Ar6u9MDoA8ETa`, so these screens were rendered
from the shipped build, not the dev server. Screens captured: **Dashboard,
Charts, Portfolio, Journal, Strategy Studio, Skills, Eclipse Memory, Backtest and
the Settings body** (full render), **Market News, Economics, Market Discover**
(header, loading state or crash). Findings below are what the
pixels show, with the code reference that produces it.

## G1. Dashboard — rendered

| Observation | Verdict | Code |
|---|---|---|
| Headline is a greeting, "Good afternoon", with the date above it | Heavy — the skill's exact anti-pattern; it should be the page name or the period. The greeting is a shipped preference (`home-prefs.ts:116-122`), so the fix is to default it to the page/period, not to delete the setting | `home-prefs.ts:122` |
| Sub-line "Your book, the market and the news that matter — read from the JDDS vault." | Medium — one clause too many | `home-dashboard.tsx` |
| Keyboard legend "↑/K navigate · Enter open · A alert · R refresh · / search" in ~10px muted text under the controls | Medium — shortcuts belong in the palette, not the page | `home-dashboard.tsx:166` |
| Portfolio card: $112,125.18, "+54.07% on what you hold", three secondary stats | Good — the change names its reference; one figure leads | `home-cards.tsx` |
| "Customize" isolated at the far right of the hint row | Light — grouping is unclear | `home-dashboard.tsx` |
| Floating chat dock overlaps the cards below it (covers the next section's header) | Heavy — persistent occlusion of content on every screen | `chat/chat-dock.tsx:714` |
| "Demo book" and "Neutral" chips bottom-right, low contrast | Light — demo state is at least labelled | `dashboard-screen.tsx` |

## G2. Charts — rendered

| Observation | Verdict | Code |
|---|---|---|
| Four chart panels at identical size (1D, 5m, 15m, 1H) | Heavy — no lead chart; the 1D view should dominate | `charts-pane.tsx` |
| Timeframe row is a long pill segmented control (1m … 1W) beside a "Candles" and "Indicators" dropdown | Medium — three control styles in one row | `charts-header.tsx` |
| "Live" lime badge with dot next to Reset | Light — accent used for live state, acceptable | `charts-header.tsx` |
| Orderflow columns (Vol / Bids / Sell / Price / Bought / Asks) in red/green, "studies" repeated as header and sub-header | Medium — duplicate label, no column hierarchy | `charts-orderflow.tsx` |
| Price tags drawn as rounded pills on the chart | Medium — pills over the plot area | `charts-pane.tsx` |
| Bottom status "LIVE · 1D · 182 bars · FP — · last Dec 07, 07:00 PM · updated 8s ago" | Light — good density, but the empty "FP —" reads as broken | `charts-screen.tsx` |

## G3. Portfolio — rendered

| Observation | Verdict | Code |
|---|---|---|
| Four equal stat cards: Total Value, Unrealized P/L, Funds, Holdings | Medium — equal weight; one number should lead | `fund-manager.tsx` |
| Fund tab strip overflows: "Core Growth" appears twice, the last chip clips at "Dividen" | Heavy — no overflow affordance, duplicate names | `fund-manager.tsx` |
| "Overall Performance" legend is a wall of repeated dot+name+% entries — Core Growth ×3, Tech Satellite ×3, PSX Value ×3, API Fund ×3 — wrapping over the plot and clipped at the card edge | **Worst defect seen** — the chart is unreadable and the duplicates imply a series-merge bug | `portfolio/widgets.tsx` |
| Unrealized P/L in lime (+$309,057.89) | Good — accent on the one figure that matters | `fund-manager.tsx` |
| Chat dock covers the bottom of the performance card | Heavy — same occlusion | `chat/chat-dock.tsx` |

## G4. Economics, Market News, Market Discover — did not render

| Screen | State | Finding |
|---|---|---|
| Economics | Centered spinner for 24s+, no skeleton, header not painted | A bare spinner with no structure is indistinguishable from a hang. `economics/panel.tsx` renders its sections only after every fetch resolves |
| Market News | Header painted ("Market News & Bulletins" + 3-part description), then spinner | Copy finding confirmed visually: "Live updates, professional ratings indicators, and direct discuss-to-chat triggers." |
| Market Discover | **Crashed**: "Loading chunk 82632 failed (timeout)" full-screen error card | The chunk is absent from the release — `releases/stable/Gi8UKbH9…/.next/static/chunks/82632.baaa23eb9f9dc0c9.js` does not exist and `GET` returns 404. Screen-level code-splitting emitted a manifest entry with no file, so the tab cannot open in this build |

## G5. Settings — modal shell rendered

| Observation | Verdict | Code |
|---|---|---|
| Section list is quiet and readable (General, Persona, Sound, Voice, Sidebar & Navigation, AI / LLM, Agents, Investor Eye, Economics, Market Data…) | Good — the sentence-case labels from the sweep are visible | `settings.tsx:582-606` |
| General header + a 30-word description above an empty pane | Medium — the description is longer than the content it introduces while loading | `settings.tsx:799` |
| Body shows a spinner only | Light — panel-level loading is expected | `settings.tsx:795` |

## G6. Journal — rendered

| Observation | Verdict | Code |
|---|---|---|
| Title + tagline "Every trade becomes data. Every day becomes behavioral data." | Light — specific to the product | `journal/overview.tsx` |
| One primary ("+ Add Trade") and one secondary ("Settings") action | Good | `journal/journal-screen.tsx` |
| Six tabs (Overview, Calendar, Trades, Analytics, Decisions, Psychology) each with an icon | Medium — six peers, three of which are the same kind of list | `journal/journal-screen.tsx` |
| **Ten metric cards of equal size** in a 3×3+1 grid: Total Trades, Win Rate, Net P&L, Net R, Expectancy, Profit Factor, Max Drawdown, Avg Win/Loss, Streak, Discipline | Heavy — no lead; the P&L and win rate should dominate, the rest are detail | `journal/overview.tsx` |
| "+$13.9K" next to "+$158.25 / −$90.35" | Medium — abbreviation in one card, cents in the next | `journal/overview.tsx` |
| "Discipline 25/100 · needs work" rendered as a score beside quantitative metrics | Medium — an invented composite sitting with measured figures | `journal/overview.tsx` |
| Chat dock covers the tenth card and the "Cumulative R" chart header | Heavy — occlusion again | `chat/chat-dock.tsx` |

## G7. Strategy Studio — rendered

| Observation | Verdict | Code |
|---|---|---|
| Header card holds title + "Prompt → spec → deterministic backtest → robustness → paper. Engine: Python quant runtime." | Medium — the pipeline is explained in the header instead of being the rail | `strategy-studio/studio-header.tsx` |
| Stage rail "1 Idea · 2 Spec · 3 Test · 4 Prove · 5 Track" + "paper only · live routing disabled" | Good — the clearest progress device in the app | `stage-rail.tsx:75` |
| "Saved strategies" card: 109 count, refresh, + New, search, "Show archived", sort, "updated 3:27:00 PM" | Medium — six controls in one header row | `strategy-library.tsx` |
| Each row: 2-line name, `slug · v1.0.0 · 2026-12-07`, then "backtest ✓" | Medium — no columns; status is a bare tick with no date or metric | `strategy-library.tsx:63` |
| Three nested card levels (page card → section card → rows) | Medium — depth by cards instead of rules | `strategy-studio-screen.tsx` |

## G8. Skills — rendered

| Observation | Verdict | Code |
|---|---|---|
| Group tabs Library / Learning (100) / Journey / Collections / Operations | Medium — five groups above the page title | `skills/skills-screen.tsx` |
| Header icon + title + 2-line description, Refresh + Add skill | Good — quiet actions | `skills/skill-library.tsx` |
| **"Registry warnings" block prints one amber paragraph per skill** — eight visible, identical ("content changed without a version bump — bump the version so the behavior change is traceable") — filling the whole first screen | **Heavy** — the library itself is pushed below the fold by repeated text. Should be one line ("8 skills need a version bump") with an expandable list | `skills/skill-library.tsx` |
| Amber warning typography is body-size, not small | Medium — a warning should be scannable, not read like prose | `skills/skill-library.tsx` |

## G9. Eclipse Memory — rendered

| Observation | Verdict | Code |
|---|---|---|
| Seven tabs, the last (Maintenance) wraps onto a second row alone | Medium — 7 tabs do not fit one line | `eclipse-memory-screen.tsx:159` |
| **Eight equal metric cards**: Facts 18, Active facts 9, Skills 160, Pending suggestions 108, Learning changes 176, Corrections 0, Providers 1, Recent sessions 5 | Heavy — every number the same size; the actionable one (108 pending) does not lead | `eclipse-memory-screen.tsx:1032` |
| "Memory by type" as chips: observation ×2, preference ×9, procedural ×1, semantic ×6 | Medium — counts as pills again | `eclipse-memory-screen.tsx` |
| Description "Real counts only — nothing is fabricated." | Light — honest, if defensive | `eclipse-memory-screen.tsx` |
| Chat dock covers the "Memory by type" row | Heavy — occlusion | `chat/chat-dock.tsx` |

## G10. Backtest — rendered

| Observation | Verdict | Code |
|---|---|---|
| Header card: "Deterministic quant engine · 109 strategies · 25 experiments" | Good — real counts | `backtest/backtest-screen.tsx` |
| Config form: strategy select, symbols, data source, start/end (`mm/dd/yyyy`), initial capital, execution costs | Light — a plain form, the right shape for the task | `backtest/backtest-screen.tsx` |
| **The primary action "Run backtest" is behind the floating chat dock** — only the top edge of the button is visible at the viewport bottom | **Heavy** — the dock sits exactly over the submit control | `chat/chat-dock.tsx` + `backtest-screen.tsx` |
| "Edit spec" ghost button floats at the card's top-right, away from the fields it edits | Medium — detached action | `backtest-screen.tsx` |

## G11. Settings body — rendered

| Observation | Verdict | Code |
|---|---|---|
| Left rail with search + grouped sections (Personalize, Intelligence) | Good — the clearest index in the app | `settings.tsx:713` |
| **Seven sub-tabs** inside General: General, Theme & Presets, Glass & Surfaces, Aurora, Charts, Eclipse Agent Page, Language & Access, wrapped over two rows | Medium — a second navigation level with the same tab treatment as the first | `customization-settings.tsx` |
| "Startup & Display" card: full-width selects (Default Market, Display Currency, Display Timezone) with 12px helper text | Good — plain, readable, one column | `general-settings.tsx` |
| Footer "Changes save automatically." + Reload | Good — no save button to hunt for | `settings.tsx:1256` |

## G12. Settings — Persona, AI / LLM, Market Data

| Section | Observation | Verdict | Code |
|---|---|---|---|
| Persona | "Eclipse default" row is selected with **four** signals at once: green tint, green border, green dot, green icon tile | Medium — one signal would do | `personas-settings.tsx:107` |
| Persona | Selecting it leaves a large empty card below (the editor area) with no placeholder | Medium — an empty panel reads as a bug | `personas-settings.tsx` |
| Persona | Description is three sentences ("Shape how Eclipse talks without changing what it can do…") | Medium — longer than the content it introduces | `settings.tsx:846` |
| AI / LLM | Active connection reads "— OpenCode Go" with a stray leading dash | Light — an em-dash prefix where a label should be | `ai-provider-settings.tsx` |
| AI / LLM | Four actions in one row: Change provider, Replace key, Remove key (red text), Test connection | Medium — the destructive one sits in the same weight as the rest | `ai-provider-settings.tsx:314` |
| AI / LLM | "Privacy · Cloud models allowed" pill *and* a white toggle for the same state | Medium — two controls, one state; the white toggle is off-palette | `ai-provider-settings.tsx` |
| Market Data | Every market row is a full-width green card: tint + border + checkbox + "Showing" pill | **Heavy** — four signals per row, and the entire panel is a stack of them | `settings.tsx:988` |

## G13. Command Center — build-your-workspace picker

| Observation | Verdict | Code |
|---|---|---|
| Command Center with no workspace opens a forced "Build your workspace" dialog (12 template cards + Build workspace), with **no close control**; Escape does not dismiss it | Medium — a first-run modal with no exit is a trap for anyone who opens the tab by accident | `dashboard/new-layout-dialog.tsx` |
| Twelve equal cards in a 3-column grid: Tape Reader, The Desk, The Allocator, Rates Desk, Chain Desk, FX Desk, The Screener, Map Room, Newsroom, Risk Desk, Trader Pro, The Research Desk | Heavy — choosing blind: no preview of any layout | `dashboard/new-layout-dialog.tsx` |
| Descriptions are one line each, all in the same weight; the only differentiator is the title | Medium — the choice is about layout, which text cannot convey | `new-layout-dialog.tsx:66` |
| "Build workspace" is disabled until a card is picked, at the bottom of a scrolling modal | Light — acceptable | `new-layout-dialog.tsx` |

## G14. Market Bubbles, Investor Eye, Price Alerts

| Screen | Observation | Verdict | Code |
|---|---|---|---|
| Market Bubbles | Title + one-line description ("every bubble is a real priced instrument, sized by 24h traded value") | Good — specific and honest | `market-bubbles.tsx:901` |
| Market Bubbles | **Three toolbars before the visualisation**: market + top-N selects, then a 4-select filter card (Sector, Performance, Rank Tier, Traded value), then a physics card (Layout, Size by, Bubble Scale, Drift Speed, Scale, Reset) | **Heavy** — ~11 controls before the map; "Drift Speed" and "Bubble Scale" are engine knobs exposed as UI | `market-bubbles.tsx` |
| Market Bubbles | "Market:" keeps the colon while the rest of the app dropped it | Light — inconsistent label style | `market-bubbles.tsx:914` |
| Market Bubbles | Search field placeholder "Search / Highlight Asset…" | Light — trailing ellipsis | `market-bubbles.tsx` |
| Market Bubbles | Chat dock covers the lower third, including bubbles | Heavy — same dock defect | `chat/chat-dock.tsx` |
| Investor Eye | Spinner only for 41s+; nothing painted, no skeleton | Heavy — the heaviest screen in the app gives the least feedback | `investor-eye/investor-eye.tsx` |
| Price Alerts | Spinner only for 14s+ after the placeholder changes to "Search alerts" | Medium — consistent with the other data screens | `alerts/alerts-client.tsx` |

## G15. Journal sub-views — rendered

| View | Observation | Verdict | Code |
|---|---|---|---|
| Calendar | "Trading Calendar" + month nav; four cards, **two of them titled "Net P&L" with the same value** (+$469.00) | Heavy — a duplicated metric card | `journal/calendar.tsx` |
| Calendar | The month grid sits below four summary cards and is covered by the chat dock | Medium — the calendar is the page | `journal/calendar.tsx` |
| Trades | Table with Date/Symbol/Dir/Entry/Exit/R/P&L/Session; every symbol carries a "BROKER" chip | Medium — the chip repeats on every row and adds nothing | `journal/trades.tsx:363` |
| Trades | Header holds six controls: Filter by symbol, Filters, CSV, PDF, Broker, + Add Trade | Medium — one more row of chrome than the table needs | `journal/trades.tsx` |
| Analytics | "Equity Curve" draws in **blue**, the only blue chart in the app, while the product accent is lime | Medium — off-palette series colour | `journal/analytics-view.tsx` |
| Analytics | Axis labels ~10px, rotated dates, dock covers the second chart's header | Medium | `journal/analytics-view.tsx:126` |
| Decisions | Four stats (Decisions 352, Computed 4, Evaluated 0, Hit rate —) above a list where **every row is "unverified"** | Heavy — 352 decisions, none evaluated; the chip repeats on every card | `journal/advisory-decisions.tsx` |
| Psychology | One datum ("Hesitant +0.00R") on an axis scaled to 1R; second chart empty | Medium — an analytics page with no data still renders full chart frames | `journal/psychology.tsx` |

## G16. Skills sub-tabs — rendered

| Tab | Observation | Verdict | Code |
|---|---|---|---|
| Learning | Placeholders used as labels ("Skill title (a general rule, not an incident)", "What should this skill do?…") | Medium — no field labels, only prompt-like placeholders | `guided-learn.tsx` |
| Learning | Five source chips (A run, A document, A repository, A repeated workflow, A correction) | Light — a real choice, one row | `guided-learn.tsx` |
| Journey | Graph canvas with four node colours (purple, green, blue, amber) and unlabelled edges | Medium — four hues plus no legend inside the canvas | `learning-journey.tsx:175` |
| Collections | Card title is a raw Windows path (`C:\Users\<user>\…\black eclipse`) with a red "Untrust" button beside it | Heavy — a filesystem path as a headline, destructive action at the same level | `project-skills.tsx` |
| Collections | "Changed-skill review" lists each skill with an amber dot, a "new" chip and a commit hash (`→ 208d70e`) | Medium — internal ids in the primary list | `project-skills.tsx:177` |
| Operations | Nested tabs (group → Evaluation Center / Execution Activity / Maintenance / Experiments); empty state "No evaluations recorded" fills the page | Medium — two tab levels, then empty | `evaluation-center.tsx` |
| Operations | Skill selector shows `backtest strategy — v1.0.0 (not_evaluated)` with a raw underscore id | Light — machine id in a human select | `evaluation-center.tsx:148` |

## G17. Eclipse Memory sub-tabs — rendered

| Tab | Observation | Verdict | Code |
|---|---|---|---|
| Facts | Two filter rows make **14 chips** (9 types + 5 statuses) above the list | Heavy — filters outweigh the content | `eclipse-memory-screen.tsx` |
| Facts | Each memory row carries four chips (type, status, explicit, scope) plus "70% · unverified" | Heavy — five signals per row | `eclipse-memory-screen.tsx:1449` |
| Sessions | Every row has **six buttons**: Open, Rename, Archive, Fork, Export, Delete | Heavy — a wall of actions per row | `eclipse-memory-screen.tsx:1138` |
| Sessions | Three sessions share the same title and timestamp (`can you guys talk with eachother`, `2026-12-08T18:30`) | Medium — duplicates with raw ISO timestamps | `eclipse-memory-screen.tsx` |
| Review | "Showing **0.0** of 108 suggestions" with pagination 1/5 | Medium — broken number format, pagination on an empty list | `eclipse-memory-screen.tsx:1860` |
| Preferences | Four cards + a "Learning controls" block where four dimension chips are all lime "on" | Medium — everything is the same on-state colour | `eclipse-memory/preferences-panel.tsx:127` |
| Settings | Each policy card prints its internal key (`memory_mode`, `skill_learning_mode`, `candidate_confidence_threshold`) | Medium — machine names in a settings UI | `eclipse-memory/settings-panel.tsx:146` |
| Maintenance | "Mistakes (1345)" is an unfiltered list of truncated rows | Heavy — 1,345 items with no grouping or search | `eclipse-memory-screen.tsx:1939` |

## G18. Strategy Studio — stage 2

| Observation | Verdict | Code |
|---|---|---|
| Stages 2–5 are not buttons until a strategy is opened; the rail is inert text ("2 Spec — 3 Test — 4 Prove — 5 Track") | Medium — the stepper looks clickable but is not | `stage-rail.tsx:75` |
| Opening a strategy advances the rail to "2 Spec" and the header **breaks**: the description collapses into a 5-line narrow column beside the strategy chip and Share/Refresh | Heavy — a real layout defect at 1060px width | `studio-header.tsx` |
| The selected row in "Saved strategies" tints the whole card green with no distinct type/meta separation | Medium | `strategy-library.tsx` |

## G19. Command Center body — rendered (The Desk)

| Observation | Verdict | Code |
|---|---|---|
| **15 controls before the chart**: desk switcher, Fullscreen, Undo, History, Export, Import, Reset, then 6 layout tabs (US, Crypto, Forex, Commodities, PK, New layout), then Refresh + Customize | Heavy — the toolbar is the page | `dashboard-screen.tsx` |
| Chart widget repeats the toolbar: symbol search, 10 timeframe pills, 4 type pills (Candle/Ohlc/Line/Area), Indicators, Compare, Cursor, 3 zoom buttons, expand | Heavy — two toolbars stacked | `chart/chart-widget.tsx` |
| Chat dock covers the lower chart, the volume axis and the price tag | Heavy — same dock defect | `chat/chat-dock.tsx` |
| The chart itself is clean: candles, price scale, `daily close 2:19:35` pill, last-price tag | Good — the one moment on the page | `chart-widget.tsx` |

## G20. Artifacts — rendered

| Observation | Verdict | Code |
|---|---|---|
| **~90 tag chips** in 8 rows (All, 10-K, 3-statement, 60/40, AAPL, ai-semiconductors, … XAUUSD) fill the entire first screen | **Heavy** — a tag cloud with no counts, no grouping and no collapse; the artifact list is below the fold | `artifacts-screen.tsx:674` |
| Every tag is a pill of a different width; the selected one is the only tinted one | Medium — 90 pills is the same failure as 90 cards | `artifacts-screen.tsx:449` |
| Toolbar: search, All, Newest, star, Archived, grid/list | Light — reasonable | `artifacts-screen.tsx` |
| Chat dock covers the last two chip rows and the start of the list | Heavy — dock again | `chat/chat-dock.tsx` |

## G21. What the visual pass changed in the audit

- The chat dock is a **blocking defect**, not a nuisance: it covers "Run backtest"
  (Backtest), the tenth Journal card and Cumulative R header (Journal), the
  "Memory by type" row (Memory), the bubble map (Market Bubbles), the volume axis
  (Command Center) and two rows of tag chips (Artifacts).
- **Pills scale into walls.** Artifacts renders ~90 tag chips that fill the first
  screen; Memory Facts renders 14 filter chips above its list; Sessions puts six
  buttons on every row. The same failure as 90 equal cards, one interaction down.
- **Duplicate content:** Journal's Calendar shows two cards both titled "Net P&L"
  with the same value; three Memory sessions share one title and timestamp.
- **Off-palette series:** Journal Analytics draws its equity curve in blue, the
  only blue chart in a lime-accented app.
- **Broken states rendered as normal:** "Showing 0.0 of 108 suggestions" with
  pagination on an empty list; Decisions shows 352 decisions with 0 evaluated and
  a "—" hit rate, every row chipped "unverified".
- **Real layout defect:** opening a strategy squeezes the Strategy Studio header
  into a five-line narrow column at 1060px (G18).
- **Toolbar inflation:** the Command Center stacks 15 controls above the chart,
  then the chart widget adds another 20 (G19).
- Portfolio's legend repeats three series names three times each and overlays the
  plot; Skills' registry warnings repeat one paragraph per skill and push the
  library below the fold.

## G21b. Fixed in the 2026-12-08 fix pass

| Finding | Fix |
|---|---|
| Duplicate "Net P&L" cards (Calendar, R-less month) | second card now reads "Best trade" with the net as its sub-line (`journal/calendar.tsx`) |
| "Showing 0.0 of 108" and a live pager on an empty page | pagination prints "Showing 0 of N" and hides the pager when `count === 0` (`ui/pagination.tsx`) |
| ~90 tag chips in Artifacts | first 18 shown, "More (N)" toggles the rest, chips are `rounded-md` (`artifacts-screen.tsx`) |
| Skills' wall of repeated warnings | one line with a count, full list inside `<details>` (`skills/skill-library.tsx`) |
| Portfolio legend repeating fund names | series are deduped by name before the chart (`portfolio/fund-manager.tsx`) |
| Strategy header collapsing to five lines | text block gets `basis-[18rem]`, pipeline is one 11px line (`studio-header.tsx`) |
| Market Data rows with four "on" signals | neutral row surface + one checkbox + text (`settings.tsx`) |
| Persona selected row with tint + border + dot + gradient avatar | neutral row, solid avatar tint, one status badge (`personas-settings.tsx`) |
| AI/LLM coloured status pill and bold primary label | dot + text on a neutral chip, muted label (`ai-provider-settings.tsx`) |
| Violet pagination glow, two blurred colour blobs | removed (`news-pagination.tsx`, `news-detail-dialog.tsx`, `journal/reviews.tsx`) |
| Chat dock covering primary actions | narrows to 480px and auto-collapses to its pill on scroll (`chat/chat-dock.tsx`) |
| Buttons with mixed radii and bold weights | one radius across all sizes; 13 Journal CTAs normalised (`ui/button.tsx`) |

Still open after the pass: the dock can still overlap at rest on a screen whose
primary action sits at the bottom (auto-collapse only reacts to scrolling), the
Command Center toolbar count, and the data-shape issues (Journal's blue chart,
Memory's six buttons per session row) that need component redesigns rather than
style edits.

## G22. Settings — the remaining 19 sections

Captured one by one in the fixed build (`HQdFOpUOknR3Pbkf8WXM3`). With G12
(Persona, AI/LLM, Market Data) and G11 (General body), all 23 sections now have a
pixel record.

| Section | Observation | Verdict |
|---|---|---|
| Sound | Master toggle reads **off** while the volume slider's dot is lime; two large mode cards; a four-line paragraph explaining defaults | Medium — three glyphs disagree about "on" |
| Voice | Two toggles (Read replies aloud **on**, Speak automatically **off**) + a system-voice select with helper text | Light — the cleanest section |
| Sidebar & Navigation | Every row carries **seven** affordances: drag handle, icon, name + slug, badge, F-key select, two arrow buttons, toggle | Heavy — seven controls per row, and raw slugs (`chat`, `home`) shown |
| Agents | "New preset" uses placeholders as labels ("What this agent is for"); empty "Your presets" card above it | Medium |
| Investor Eye | 12+ provider pills grouped by capability; readiness is encoded **by colour only** (amber vs lime) with no legend | Medium |
| Economics | "Configured 43" used as a section heading; each provider is four stacked lines; "Free tier" repeats on every row | Medium — a 43-row list with no grouping beyond kind |
| News | **~30 pill buttons in one card**: cards-per-page, sort, columns, density, summary, auto-refresh, and six "Show on cards" toggles — one of them is literally **Glow** | Heavy — the settings for the news card are bigger than the card |
| Analytics | "1547M" next to "2.6K" (two abbreviations); the daily chart is one tall bar and a sliver; the caveat note is body-size amber | Medium |
| MCP Servers | Four of seven workflow chips are marked "unavailable"; diagnostics collapsed to "1 issue(s)" | Medium — half the choices are dead ends |
| Connections | Two badges per channel ("not set" + "poll"), and a per-card Save | Light — error handling is clear |
| Alerts / Notifications | "Desktop notifications **blocked**" in red with a recovery sentence; three sound rows each with its own explanation | Light — honest state |
| Data & Storage | Four destructive buttons in a 2×2 grid; the installed pack is a green filled card with an "Installed" pill and a red Remove | Medium — two red actions of different weight |
| Git | "0 staged · 173 modified · 9 new" with a bare "stage" text link on every row | Light — the density is right for Git |
| Security | Four posture cards, then two empty cards ("No approvals waiting", "No capabilities issued") | Light |
| Money Guardrails | "Panic pause" row tinted red (justified by meaning), three toggles, trusted-contact input | Light |
| Broker connection | "demo" is a **blue** pill beside a lime "ready"; eight equal data cells per account | Medium — blue is off-palette |
| Risk & AI | Three quoted statements (position, AI agent, risk notice), no chrome | Light — the best-written section |
| System | Four status rows, then ~600px of empty page below | Medium — a table pretending to be a page |
| Updates | "You're up to date", version table, Check now / What's new, automatic checks | Light |

**What the 19 sections say together:** the Settings shell is genuinely good — one
icon tile, one title, one description, one card stack. The slop is local: rows
that grow a control per feature (Sidebar, News), colour that repeats state four
times (Market Data before the fix, Broker's blue pill), and empty space used as
padding (System, Security).

## G23. Command Center layouts — Crypto, Forex, Commodities, PK

| Layout | Observation | Verdict |
|---|---|---|
| Crypto | BTC chart, 1D; the active layout tab shows its **remove ×** permanently beside the label | Medium — a mis-click deletes a layout; remove belongs in a menu |
| Forex | EURUSD=X; identical shell, toolbar and chart widget | Medium — above the fold every layout is the same screen with a different symbol |
| Commodities | GC=F (gold); last price 4,032.5 | Medium |
| PK | OGDC (Pakistan); last price 296.62 | Medium |
| All four | The full toolbar repeats (desk, Fullscreen, Undo, History, Export, Import, Reset) plus the chart's ~20 controls on every layout | Heavy — the tabs differ by data, not by layout, which defeats the promise of a tab called "Layouts" |

## G24. Settings → General sub-tabs

| Sub-tab | Observation | Verdict |
|---|---|---|
| Theme & Presets | "Live preview · No unsaved changes · Discard · Apply changes", then "Preview on the real app → Enter full-screen preview", then preset thumbnails | Light — the strongest control in Settings |
| Glass & Surfaces | One toggle ("Frosted glass surfaces") plus preview swatches, with an honest note that off means no blur | Light |
| Aurora | "Aurora Colors" with a bearish→bullish preview; this is where the regime glow is configured, which makes the glow a product feature rather than decoration | Light |
| Charts | Two body-copy paragraphs and empty space before the first control | Medium — prose where the controls should start |
| Eclipse Agent Page | Conversation-font picker with a live sample ("How did NVDA close today?") and six faces (App font, Bodoni, Playfair, Cinzel, Cormorant, Orbitron) | Medium — six display faces for a finance transcript |
| Language & Access | Language select labelled **"en"** instead of "English"; "Reduce motion" sits under a sentence used as a heading | Medium — machine value as a label, prose as a heading |

## G25. Price Alerts body — rendered after an 85s warm-up

| Observation | Verdict |
|---|---|
| Four stat cards: Live Watches **0** (3 total), Fired 24h **0** (12 price events), Archived Alerts **62** (searchable history), Watch Health **OK** (all monitors healthy) | Medium — a text value ("OK") sits where the other three are numbers |
| "+ New Watch" is an **outline** button while every other screen's primary action is lime | Medium — primary actions still differ across pages |
| The tab row below the cards is covered by the chat dock | Heavy — dock again |
| Honest zeros: 0 live watches but 62 archived, both labelled | Good |

## G26. What is still not captured, and why

Captured so far (build `HQdFOpUOknR3Pbkf8WXM3`): the shell, Agent, Dashboard, Charts,
Portfolio, all six Journal views, Strategy Studio and stage 2, all five Skills
groups, all seven Memory tabs, Backtest, Artifacts, Market Bubbles, the Command
Center picker, body and **all four other layouts**, **all 23 Settings sections and
all six General sub-tabs**, and the bodies of Economics, Market News and Price
Alerts, plus the Market Discover crash and the Market News header.

**Not captured**, with the reason:

| Surface | Reason |
|---|---|
| Strategy stages 3–5 (Test, Prove, Track) | The rail unlocks stage 2 once a strategy is opened; later stages need a saved spec or a completed backtest, which writes results into the user's strategy data. This is the one remaining item that needs an explicit go-ahead |
| Investor Eye **body** | Three attempts, including an 85s warm-up: the map never painted in the web view (WebGL + data), so the page is still code-reviewed. Everything around it — HUD chrome, settings, sources — is captured |

The in-app browser is the practical limit: after roughly twenty heavy screens a
tab reports `loadError: page_crashed` and `tabs.open({})` fails until the OpenCode
desktop app is restarted. Closing every tab and reopening recovers it once per
session, which is how the last three sweeps ran.
