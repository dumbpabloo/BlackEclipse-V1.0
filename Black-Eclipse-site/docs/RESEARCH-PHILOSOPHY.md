---
title: BlackEclipse Research Philosophy
status: Current
last-verified: 2026-12-24
---

# BlackEclipse Research Philosophy

> **North Star:** Research is not generating confident prose or flattering
> backtests — it is **reducing uncertainty with auditable, falsifiable
> evidence**.

## The 7 Pillars

1. **Evidence Before Narrative** — Primary data is retrieved and computed
   deterministically before a thesis is written. The LLM orchestrates and
   synthesizes; the engine calculates.
2. **Falsification Over Confirmation** — Every deep research run actively
   tries to break its own thesis (OOS decay, regime concentration, multiple
   testing, accounting mismatches, contrary filings).
3. **Point-in-Time Truth (`as_of`)** — Future revisions, filings, or bars must
   never leak into historical decisions. Every series and ratio is bound to an
   explicit timestamp and provenance record.
4. **Honest Uncertainty (`UNAVAILABLE` Is a Feature)** — Missing data,
   unverified citations, small sample sizes, and conflicting sources are
   surfaced loudly rather than guessed or smoothed over.
5. **Reproducibility as a First-Class Artifact** — Every quant run emits a
   canonical, SHA-256 content-addressed **Run Card** (`manifestDigest`, bar
   fingerprint, engine version, replay command).
6. **Fundamental + Quantitative Unity** — Discretionary investors, quants,
   and data scientists share one Evidence Ledger and one experiment store.
7. **Compounding Institutional Memory** — Every completed thesis records
   explicit **invalidation triggers** so future runs and monitors verify
   what held up out-of-sample and learn from misses.

## Persona Standards

| Persona | Core Workflow | Built-In Defences | Primary Artifacts |
|---|---|---|---|
| **Investors / PMs** | Single-asset dossiers, financial comparisons, catalyst studies | Fiscal comparability gate, conflict arbitration, numeric/URL release gate | Decision Brief (Bull vs. Falsifier) + invalidation triggers |
| **Quants** | Strategy hypotheses, Alpha Collection benchmarking, walk-forward, shadow paper | `lookahead_lint`, `multiple_testing`, `trial_accounting`, Risk X-Ray | Run Card (`manifestDigest`), walk-forward folds & OOS equity CSV |
| **Data Scientists** | Panel features, `strict_bench`, purged CV, ML Lab | Chronological train/test split, random-control permutation, `point_in_time` bars | Model Card, `.ipynb` notebook, feature decay report |

## Code Anchors

- **Protocol & routing:** `python/harness/research/investment_protocol.py`, `python/harness/research/engine.py`, `python/harness/quant/symbols.py`
- **Integrity gate:** `python/harness/research/release_gate.py` (URL + numeric provenance)
- **Adversarial falsification:** `python/harness/research/falsifier.py`, `python/harness/quant/risk_xray.py`
- **Reproducibility:** `python/harness/quant/manifest.py`, `python/harness/quant/run_card.py`, `python/harness/quant/report_export.py`
- **Broker fill diagnostics:** `python/harness/quant/broker_csv.py`, `python/harness/trade/adapters/ibkr.py`
