---
title: Market Flow & Niche Datasets (China/Asia)
status: Current
last-verified: 2026-12-23
---

# Market Flow & Niche Datasets (China/Asia)

**Who this is for:** anyone adding or changing flow datasets (fund flow,
Dragon-Tiger, northbound, margin, block trades, shareholder count, lockup,
sector boards, announcements, consensus EPS, ETF holdings, fund NAV, prediction
markets, academic papers).

## Contract

`python/harness/market/flow_tools.py` is the ONE catalogue:

- `FLOW_DATASETS` declares each dataset with provider, markets, `license_tier`
  (`open | personal | commercial`), `default_enabled`, `point_in_time` and
  `explicit_source_only`.
- `HARNESS_FLOW_<DATASET_ID>` gates the fetch path (`1/true/yes/on`). Personal
  sources default **off**; open sources default on; Gildata is explicit-source
  only and refuses unnamed or wrong-source calls (`EXPLICIT_SOURCE_REQUIRED`).
- Every result carries `provenance`: provider, `asOf`, `pointInTime`,
  `licenseTier`, `sourceUrl`, currency, units.
- Until a provider adapter exists, calls return a typed `UNAVAILABLE` with
  `code` (`SOURCE_DISABLED`, `EXPLICIT_SOURCE_REQUIRED`, `PROVIDER_UNAVAILABLE`)
  and empty rows. Another dataset is **never** substituted.

## Registration & providers

`market/bootstrap.py` registers `get_<dataset_id>` read-only tools on the ONE
registry. `market/providers.py` catalogues AKShare, Eastmoney, Tencent, Tushare,
BaoStock, PyKRX, B3 COTAHIST and Gildata with `implemented=False` and
`licenseTier` until native adapters land; `dataStatus` stays `unavailable`.
