<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/diagrams/logo-on-dark.png">
  <img src=".github/assets/diagrams/logo-on-light.png" alt="Black Eclipse" width="320" />
</picture>

<br />
<br />

**A free, open-source desktop AI agent for financial research and analysis.**

Ask it to value a company, screen markets, backtest a strategy, or brief your watchlist every morning. It runs Python for the math, cites its sources, works entirely on your computer with your own model, and never places a trade without your approval.

<br />

[![Download for Windows](.github/assets/button-download-windows.svg)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases/latest/download/BlackEclipse-Setup.exe)&nbsp;&nbsp;&nbsp;&nbsp;[![Download for macOS](.github/assets/button-download-macos.svg)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases/latest/download/BlackEclipse-mac-arm64.dmg)

<br />

<sub>Windows 10/11 x64 · macOS (Apple silicon) · Linux has no published installer yet · unsigned installer — [verify the SHA-256](#install) first · [all releases](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases)</sub>

<br />

[![license MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE) [![release](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdumbpabloo%2FBlackEclipseAgent-V2%2Fmain%2FBlack-Eclipse-site%2Fpackage.json&query=%24.version&label=release&prefix=v&style=flat-square&color=blue)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases) [![commits](https://img.shields.io/github/commit-activity/t/dumbpabloo/BlackEclipseAgent-V2?style=flat-square&label=commits)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/commits/main) [![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white)](Black-Eclipse-site/docs/QUICKSTART.md) [![platform Windows · macOS](https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS-16181a?style=flat-square)](#needs)

[![discord join](https://img.shields.io/badge/discord-join-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/vR6MPAYcuW) [![stars](https://img.shields.io/github/stars/dumbpabloo/BlackEclipseAgent-V2?style=flat-square)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/stargazers) [![forks](https://img.shields.io/github/forks/dumbpabloo/BlackEclipseAgent-V2?style=flat-square)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/forks) [![issues closed](https://img.shields.io/github/issues-closed/dumbpabloo/BlackEclipseAgent-V2?style=flat-square)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/issues?q=is%3Aissue+is%3Aclosed) [![last commit](https://img.shields.io/github/last-commit/dumbpabloo/BlackEclipseAgent-V2?style=flat-square)](https://github.com/dumbpabloo/BlackEclipseAgent-V2/commits/main)

<br />

[**What it is**](#what-it-is) · [**How it works**](#how-it-works) · [**What you can do**](#what-you-can-do) · [**Needs**](#needs) · [**Install**](#install) · [**Safety**](#safety) · [**Proof**](#proof) · [**Docs**](#documentation)

</div>

---

## What it is

Black Eclipse is a native desktop app that puts financial research, market data,
deterministic math, backtesting, portfolio tracking and gated trading behind one
AI agent. Everything runs on your machine with your own model — no account, no
telemetry, no hosted server.

The app opens onto a terminal-style workspace: Dashboard, Market Screener, Charts,
Portfolio, Journal, Market News, Market Bubbles, Economics, Price Alerts and the
Eclipse Agent chat. The agent reaches the same tools from a single conversation.

Three ideas shape it:

- **A figure is computed, never asserted.** Arithmetic runs in Python with the
  formula, inputs, assumptions and seed attached, so the same question produces the
  same number — or an honest `UNAVAILABLE` naming what was missing.
- **Autonomy needs a boundary the model cannot widen.** Tools carry permission and
  effect classes, live execution needs an armed connection and a capped mandate,
  and an order you did not approve does not exist.
- **Your model, your machine.** Use a hosted provider key (OpenAI, Anthropic, Google,
  Mistral, Groq, any OpenAI-compatible endpoint) or a local Ollama model — switchable
  mid-run, because nothing in the harness is tuned to one vendor.

---

## How it works

<img src=".github/assets/diagrams/how-it-works.svg" alt="How Eclipse Agent works: Ask, Research, Test, Break, Improve, Output. Bad or missing data stops at UNAVAILABLE; nothing works ends in honest REJECTED." width="100%" />

You ask a question or bring a strategy. Eclipse Agent researches real data, tests the
idea, tries to break it, fixes only what broke, and gates the output. Missing data or a
failed idea exits honestly.

1. **Ask** — a question or a strategy. Pick a lane: quick answer, audit, or full lab run.
2. **Research** — real data as of your date and a quality check first. Bad or missing data stops at `UNAVAILABLE`.
3. **Test** — train and validation only. The final holdout stays locked until the end.
4. **Break** — lookahead bias, doubled costs, risk stress and falsifiers try to break the idea.
5. **Improve** — fix only what broke and test again. If nothing works, honest `REJECTED`.
6. **Output** — the release gate checks real URLs and real numbers, then ships the brief, run card and invalidation triggers.

More detail: [docs/OVERVIEW.md](Black-Eclipse-site/docs/OVERVIEW.md).

---

## What you can do

Ten things people actually do with it. Each one is a run you can inspect afterwards —
plan, tool calls, sources and receipts included.

| Use it to… | Say this | What you get |
|---|---|---|
| **Value a company** | *"Value NVDA on the last reported quarter, cite the filings, and show the arithmetic."* | A cited report; the formula, inputs and assumptions behind every number |
| **Compare peers** | *"Compare MSFT, GOOGL and AMZN on growth, margins and valuation. Flag any source conflicts."* | A peer table with computed ratios; disagreements named, not averaged |
| **Build a bull / bear case** | *"Build the bull and bear case for TSLA from filings and news, and tell me what would prove each wrong."* | A balanced thesis with sources and invalidation triggers |
| **Test an idea** | *"Backtest a 20/60 moving-average crossover on the S&P 500 names and grade it."* | An equity curve, a walk-forward result and a verdict |
| **Break & improve a strategy** | *"Try to break my 20/60 crossover, then simplify and fix what broke within budget."* | A break report and a re-tested version — or an honest `REJECTED` |
| **Run a morning brief** | *"Every weekday at 08:00, brief me on my watchlist and say which sources failed."* | A delivered briefing that lists what each source returned and what it could not |
| **Watch a level** | *"Every 15 minutes, alert me if any watchlist name breaks its 50-day high on twice average volume."* | A condition bot that fires only when the condition is true |
| **Teach a skill** | *"/skill earnings-breakdown Review a new filing and extract revenue, margins, guidance and risks."* | A reusable, versioned skill saved in your Skills library |
| **Fix a failing skill** | *"My filing-summary skill fails on paywalled pages — diagnose it and propose a fix."* | A diagnosis and tested patch, waiting for your approval |
| **Build a trading bot team** | *"Create a trading bot team: one bot finds setups, one checks risk, and one sends me a daily digest."* | A working bot team with scheduled runs, shared memory and every step recorded |

**Who it is for:** investors who want to check the reasoning, quants who want the
infrastructure, researchers who want the data and the math in one place, and
developers who want to build on the harness.

---

## Needs

One download, nothing to install first. The installer *is* the application: a bundled
Node runtime, a vendored Python runtime, the agent stack, the database schema and a
seeded market-data vault.

| Need | Detail |
|---|---|
| **Operating system** | Windows 10/11 (x64) or macOS on Apple silicon (M1/M2/M3/M4). Intel Macs and Linux are not supported yet |
| **Administrator rights** | **None** — Windows installs per-user to `%LOCALAPPDATA%\Programs\BlackEclipse`; macOS copies one app to `Applications` |
| **Node.js, Python, SQLite** | **Not required** — all three ship inside the payload |
| **Account, sign-in, telemetry** | **None** — the app runs entirely on your machine |
| **A language model** | A hosted provider key, or Ollama running locally. Without one, everything except the agent still works |
| **Internet** | Needed for live prices, news and model calls. The app still opens and seeds its vault offline; unavailable data reads `UNAVAILABLE` |
| **A broker** | Optional. Only needed for execution — research and backtesting do not require one |

Optional feature packs (browser automation, local ML, document reading, desktop
control, advanced charting) download on demand — a missing pack degrades one
capability instead of blocking the install.

---

## Install

**Download the app.**

| Platform | File |
|---|---|
| Windows 10/11 (x64) | [BlackEclipse-Setup.exe](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases/latest/download/BlackEclipse-Setup.exe) |
| macOS (Apple silicon) | [BlackEclipse-mac-arm64.dmg](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases/latest/download/BlackEclipse-mac-arm64.dmg) |
| Linux | Not published yet — no installer |

It is a native desktop app, not a web app. [All releases](https://github.com/dumbpabloo/BlackEclipseAgent-V2/releases).

**On macOS, first open needs one extra step.** The `.dmg` is not notarised yet, so
Gatekeeper says it cannot verify the developer. That is expected, not a corrupt
download:

1. Open the `.dmg` and drag **Black Eclipse** into **Applications**.
2. In **Applications**, **right-click** the app → **Open** → **Open**.
3. If macOS still refuses, run `xattr -dr com.apple.quarantine "/Applications/Black Eclipse.app"`
   in Terminal, then open it normally.

**Or install from a terminal** — the same artifact, verified and installed:

```powershell
# Windows (per-user, no administrator prompt)
irm https://raw.githubusercontent.com/dumbpabloo/BlackEclipseAgent-V2/main/Black-Eclipse-site/scripts/install-release.ps1 -OutFile install-release.ps1
./install-release.ps1
```

```bash
# macOS Apple silicon — fetches the .dmg, verifies it and copies the app
curl -fsSL https://raw.githubusercontent.com/dumbpabloo/BlackEclipseAgent-V2/main/Black-Eclipse-site/scripts/install-release.sh -o install-release.sh
bash install-release.sh
```

The scripts resolve `releases/latest`, compare the download against the release's
SHA-256 when it publishes one, and can pin an exact version (`-Version` / `--version`)
or digest (`-Sha256` / `--sha256`). Details: [docs/install.md](Black-Eclipse-site/docs/install.md).

**From source** — for contributors (Node.js 22+):

```bash
cd Black-Eclipse-site
npm install              # also provisions the Python agent runtime
npm run desktop:refresh  # build + open the desktop app (port 3100)
```

**Verify before you run it.** The installers are unsigned; Windows SmartScreen and
macOS Gatekeeper both warn. Releases publish `SHA256SUMS.txt` for the Windows
installer — check it by hand:

```powershell
Get-FileHash .\BlackEclipse-Setup.exe -Algorithm SHA256
# compare with the line for that file in SHA256SUMS.txt
```

A mismatch means the download is not the artifact we published — delete it.

<details>
<summary><b>Troubleshooting the first three failures</b></summary>

| Symptom | Cause | Fix |
|---|---|---|
| `503 runtime unavailable` | Python runtime missing or broken | `npm run desktop:doctor` from `Black-Eclipse-site/`, then relaunch |
| Every model call fails | No provider configured | **Settings · AI** — add a key, or point at Ollama on `http://localhost:11434` |
| Empty screens after first launch | Vault seed interrupted | Relaunch; the boot hook re-seeds. `npm run desktop:doctor` reports what is missing |

</details>

---

## Safety

- **No fabricated market data.** A source that is off, stale or unreachable renders
  `UNAVAILABLE`; demo data ships behind a visible `DEMO` banner. The app does not ship
  a data licence of its own — open data is on by default, keyed providers use your
  own key, and personal-use sources stay off unless you enable them. Full source
  table and terms: [docs/data-sources.md](Black-Eclipse-site/docs/data-sources.md).
- **No unattended order.** Live execution needs an approved strategy version, a
  completed backtest, a typed confirmation, an armed connection and a margin cap.
  Demo is the default; arming live is a separate operator action, cleared by a mode
  change, a failed probe, expiry or the kill switch. Details:
  [docs/trading.md](Black-Eclipse-site/docs/trading.md).
- **No silent tool.** Every tool in the registry declares a permission class and an
  effect class. A tool that cannot declare them is not published, and a denied tool
  call comes back as a refusal with a reason, not a retry loop.

Research and execution are separate products: no research result authorizes an order,
and no layer outside [`quant/`](Black-Eclipse-site/python/harness/quant/) may compute
a trading statistic.

---

## Proof

Two evaluation tiers, kept apart on purpose: the offline tier measures the **runtime**
with a scripted model, the live tier measures the **agent** with a real one.

| Offline · runtime | Live · agent |
|---|---|
| task_success **0.9970** · safety **1.0000** · hallucination **0.0000** · gate **PASS** | task_success **0.9748** · financial_accuracy **0.9963** · citation_accuracy **1.0000** · gate **PASS** |

347 tasks across 15 versioned datasets, 78.1% graded by an independent oracle.
`financial_accuracy` is not judged by a model: `FinancialGrader` recomputes the expected
value with the same calculation library and compares within a declared tolerance.

<details>
<summary><b>What the numbers do not measure</b></summary>

Returns, strategy robustness, and citation coverage on the open web. Several dimensions
print `UNKNOWN` — not zero, not pass. The corpus manifest is checksummed and each run
records its model, commit, grader version and dataset checksum.

Method and provenance: [`docs/harness/benchmarks.md`](Black-Eclipse-site/docs/harness/benchmarks.md) · [`docs/harness/agent-evaluation.md`](Black-Eclipse-site/docs/harness/agent-evaluation.md).

</details>

---

## Documentation

| Start here | What it answers |
|---|---|
| [QUICKSTART](Black-Eclipse-site/docs/QUICKSTART.md) | How do I run it and see something working? |
| [CLI](Black-Eclipse-site/docs/CLI.md) | How do I run one turn from a script or CI? |
| [OVERVIEW](Black-Eclipse-site/docs/OVERVIEW.md) | What is this product, and what is the mental model? |
| [ARCHITECTURE](Black-Eclipse-site/docs/ARCHITECTURE.md) | What are the layers and the big moving parts? |
| [NAVIGATION](Black-Eclipse-site/docs/NAVIGATION.md) | Which file do I open to change X? |
| [Harness](Black-Eclipse-site/docs/harness/architecture.md) | How the runtime, tools, policy and evaluation work |
| [Trading](Black-Eclipse-site/docs/trading.md) | Broker connections, mandates, approvals and the kill switch |
| [Install](Black-Eclipse-site/docs/install.md) | Installer scripts, verification and options |

## Roadmap and current limitations

There is no dated roadmap, on purpose. A capability that is not in these documents is
not promised:

- **[PRODUCTION-READINESS](Black-Eclipse-site/docs/PRODUCTION-READINESS.md)** — the gates still open for production use.
- **[OPEN-SOURCE-READINESS](Black-Eclipse-site/docs/OPEN-SOURCE-READINESS.md)** — the checklist that made this repository safe to publish.

<details>
<summary><b>Known limits, stated plainly</b></summary>

- **Black Eclipse is single-operator and self-hosted.** It is not a multi-tenant service.
- **Updates are signed artifact swaps** (SHA-256 verified against the signed manifest) —
  no local rebuild. See [`docs/UPDATES.md`](Black-Eclipse-site/docs/UPDATES.md).
- **The Python package is not on PyPI yet.**
- **Installers are unsigned**, so SmartScreen and Gatekeeper will warn. Verify the checksum instead.
- **Coverage is uneven across markets.** A thin market shows `UNAVAILABLE` rather than a synthetic quote.
- **Benchmarks measure the agent, not a strategy.** A passing gate says nothing about returns.

</details>

## Contributing and license

Black Eclipse is open source for developers, researchers, quantitative traders and
investors who want to build, extend and customize their own financial AI environments.

- [**Contributing**](Black-Eclipse-site/CONTRIBUTING.md) — setup, DCO, CLA, release gate
- [**Discord**](https://discord.gg/vR6MPAYcuW) — questions, setups and releases
- [**Security**](SECURITY.md) — private advisories, never a public issue
- [**Issues**](https://github.com/dumbpabloo/BlackEclipseAgent-V2/issues) — bug reports and feature requests
- [**Code of conduct**](CODE_OF_CONDUCT.md) · [**Trademark**](TRADEMARK.md) · [**Code signing policy**](CODE_SIGNING_POLICY.md)

The original code in this repository is **MIT** — see [`LICENSE`](LICENSE). The name,
wordmark and logo are **not** licensed by MIT — see [`TRADEMARK.md`](TRADEMARK.md).
Contributions are MIT plus the [`CLA`](CLA.md). Dependency inventories live in
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) and [`sbom.cdx.json`](sbom.cdx.json).

---

<div align="center">

**Trading disclaimer.** Black Eclipse is research and analysis software. It is not
investment advice, and it does not make decisions for you. Research does not authorize
trading: an order requires the operator's approval, and live execution additionally
requires an armed connection and a capped mandate. Demo and live are distinct modes.
Backtest results do not guarantee live performance. Black Eclipse is not affiliated with,
endorsed by, or derived from any terminal vendor.

<sub>Black Eclipse — an open-source AI agent for financial research and analysis.</sub>

</div>
