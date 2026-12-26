"""Curated 101-strategy blueprint catalog with honest data-availability gating.

Loads `blueprints_data.json` (adapted from `ruuOnChain/101-Quant-Strategies`
under MIT license) as structured reference blueprints for BlackEclipse's quant
discovery layer. Nothing here executes trades or fabricates market data:

  * Every blueprint names its required universe and auxiliary series (`VIX`,
    `VIX3M`, `UST3M`/`5Y`/`10Y`/`30Y`, `FUNDING`).
  * `check_blueprint_data_availability()` returns `status="UNAVAILABLE"` with
    the exact missing series whenever the active data source lacks them.
  * Upstream published Sharpe ratios stay explicitly tagged as
    `SYNTHETIC_LAB_REFERENCE` / `publishedRealEtfSharpe`, never BlackEclipse
    backtest evidence or performance forecasts.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable, Optional

from ..errors import QuantError

_DATA_PATH = Path(__file__).with_name("blueprints_data.json")


@lru_cache(maxsize=1)
def _load_payload() -> dict[str, Any]:
    raw = json.loads(_DATA_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, dict) or not isinstance(raw.get("strategies"), list):
        raise QuantError("blueprints_data.json is malformed")
    return raw


def get_blueprints_attribution() -> dict[str, Any]:
    """Return upstream repository and MIT license attribution metadata."""
    return dict(_load_payload().get("attribution") or {})


def list_blueprints(
    *,
    family: Optional[str] = None,
    taxonomy_family: Optional[str] = None,
    origin: Optional[str] = None,
    effect: Optional[str] = None,
    query: Optional[str] = None,
    include_experimental: bool = True,
    available_series: Optional[Iterable[str]] = None,
    only_ready: bool = False,
) -> list[dict[str, Any]]:
    """Filter and return strategy blueprints.

    When `available_series` is supplied, every returned blueprint carries a
    `dataAvailability` dict reporting `READY` or `UNAVAILABLE` plus the exact
    missing series names.
    """
    fam = _norm(family)
    tfam = _norm(taxonomy_family)
    orig = _norm(origin)
    eff = _norm(effect)
    q = _norm(query)
    avail = None if available_series is None else {_norm_series(s) for s in available_series}

    out: list[dict[str, Any]] = []
    for item in _load_payload()["strategies"]:
        if fam and _norm(item.get("family")) != fam:
            continue
        if tfam and _norm(item.get("taxonomyFamily")) != tfam:
            continue
        if orig and _norm(item.get("origin")) != orig:
            continue
        if eff and _norm(item.get("effect")) != eff:
            continue
        if not include_experimental and item.get("experimental"):
            continue
        if q:
            hay = " ".join(
                str(item.get(k) or "")
                for k in ("slug", "name", "family", "edge", "rules", "effect", "source")
            ).lower()
            if q not in hay:
                continue

        entry = dict(item)
        if avail is not None:
            check = _availability_for_set(item, avail)
            entry["dataAvailability"] = check
            if only_ready and check["status"] != "READY":
                continue
        out.append(entry)
    return out


def get_blueprint(key: int | str) -> dict[str, Any]:
    """Look up one blueprint by numeric id (1..101), zero-padded id, or slug."""
    target = str(key).strip().lower()
    for item in _load_payload()["strategies"]:
        sid = item["id"]
        if target in (str(sid), f"{sid:03d}", str(item["slug"]).lower()):
            return dict(item)
    raise QuantError(
        f"unknown strategy blueprint {key!r}",
        detail={"count": len(_load_payload()["strategies"])},
    )


def check_blueprint_data_availability(
    key: int | str,
    *,
    available_series: Iterable[str],
) -> dict[str, Any]:
    """Report whether the supplied auxiliary series satisfy a blueprint.

    Returns `status="READY"` when every required auxiliary series is present,
    or `status="UNAVAILABLE"` with the exact `missingSeries` list.
    """
    bp = get_blueprint(key)
    avail = {_norm_series(s) for s in available_series}
    result = _availability_for_set(bp, avail)
    result["id"] = bp["id"]
    result["slug"] = bp["slug"]
    result["universe"] = bp["universe"]
    return result


def blueprint_families() -> dict[str, int]:
    """Return blueprint counts keyed by upstream family name."""
    counts: dict[str, int] = {}
    for item in _load_payload()["strategies"]:
        fam = str(item.get("family") or "unknown")
        counts[fam] = counts.get(fam, 0) + 1
    return dict(sorted(counts.items()))


def _availability_for_set(item: dict[str, Any], avail: set[str]) -> dict[str, Any]:
    required = [_norm_series(s) for s in (item.get("auxSeries") or [])]
    missing = [s for s in required if s not in avail]
    return {
        "status": "READY" if not missing else "UNAVAILABLE",
        "requiredSeries": required,
        "missingSeries": missing,
    }


def _norm(value: Any) -> str:
    return str(value or "").strip().lower()


def _norm_series(value: Any) -> str:
    return str(value or "").strip().upper()


__all__ = [
    "blueprint_families",
    "check_blueprint_data_availability",
    "get_blueprint",
    "get_blueprints_attribution",
    "list_blueprints",
]
