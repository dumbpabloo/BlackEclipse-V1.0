"""China/Asia and niche-dataset flow tools (honest availability gating).

Every dataset is declared once with its provider, market, licence tier and PIT
contract. A dataset is only fetchable when a provider adapter exists AND the
source is enabled in the user's source preferences. Personal-use sources are
off by default and never enter the default/commercial chains; explicit-source
only sources (Gildata) are refused unless the caller names them.

Right now no flow provider adapter is installed, so every call returns a typed
`UNAVAILABLE` result carrying the dataset contract, the reason and the
provenance fields that a real result would carry. Nothing is estimated or
substituted from another dataset.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Optional


@dataclass(frozen=True)
class FlowDataset:
    id: str
    label: str
    provider: str
    markets: tuple[str, ...]
    license_tier: str  # open | personal | commercial
    default_enabled: bool
    point_in_time: bool
    explicit_source_only: bool = False
    note: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "provider": self.provider,
            "markets": list(self.markets),
            "licenseTier": self.license_tier,
            "defaultEnabled": self.default_enabled,
            "pointInTime": self.point_in_time,
            "explicitSourceOnly": self.explicit_source_only,
            "implemented": False,
            "dataStatus": "unavailable",
            "note": self.note,
        }


FLOW_DATASETS: dict[str, FlowDataset] = {
    "china_fund_flow": FlowDataset(
        "china_fund_flow", "A-share individual/sector/market fund flow",
        "eastmoney", ("a_share",), "personal", False, True,
        note="Third-party quote-board flow; personal use only until licence is confirmed."),
    "dragon_tiger": FlowDataset(
        "dragon_tiger", "Dragon-Tiger seat list (龙虎榜)",
        "eastmoney", ("a_share",), "personal", False, True),
    "northbound_flow": FlowDataset(
        "northbound_flow", "Northbound / Southbound net flow",
        "eastmoney", ("a_share", "hk_equity"), "personal", False, True),
    "margin_trading": FlowDataset(
        "margin_trading", "Margin trading balances",
        "eastmoney", ("a_share", "kr_equity", "tw_equity"), "personal", False, True),
    "block_trades": FlowDataset(
        "block_trades", "Block trades",
        "eastmoney", ("a_share",), "personal", False, True),
    "shareholder_count": FlowDataset(
        "shareholder_count", "Shareholder count history",
        "tushare", ("a_share",), "personal", False, True),
    "lockup_expiry": FlowDataset(
        "lockup_expiry", "Lockup expiry schedule",
        "tushare", ("a_share",), "personal", False, True),
    "sector_boards": FlowDataset(
        "sector_boards", "Sector / concept boards",
        "eastmoney", ("a_share",), "personal", False, False),
    "a_share_announcements": FlowDataset(
        "a_share_announcements", "A-share announcements",
        "tencent", ("a_share",), "personal", False, True),
    "consensus_eps": FlowDataset(
        "consensus_eps", "Sell-side research reports + consensus EPS",
        "gildata", ("a_share", "hk_equity"), "commercial", False, True,
        explicit_source_only=True,
        note="Opt-in only: requires GILDATA_API_TOKEN and per-feature switches."),
    "etf_holdings": FlowDataset(
        "etf_holdings", "ETF look-through holdings",
        "akshare", ("us_equity", "a_share", "hk_equity"), "personal", False, True),
    "fund_nav": FlowDataset(
        "fund_nav", "Fund NAV history",
        "akshare", ("a_share", "us_equity"), "personal", False, True),
    "prediction_markets": FlowDataset(
        "prediction_markets", "Prediction market odds (Polymarket / Kalshi)",
        "polymarket", ("event",), "personal", False, True),
    "academic_papers": FlowDataset(
        "academic_papers", "Academic papers (arXiv / OpenAlex)",
        "arxiv", ("research",), "open", True, False),
}


class FlowError(ValueError):
    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def _env_enabled(dataset: FlowDataset) -> bool:
    """User preference gate. Personal sources default OFF; open default ON."""
    raw = os.environ.get(f"HARNESS_FLOW_{dataset.id.upper()}")
    if raw is None or not raw.strip():
        return dataset.default_enabled and not dataset.explicit_source_only
    return raw.strip().lower() in ("1", "true", "yes", "on")


def admit_flow_request(
    dataset_id: str, *, explicit_source: Optional[str] = None,
) -> tuple[Optional[FlowDataset], Optional[dict[str, Any]]]:
    """Gate a flow request. Returns `(dataset, None)` or `(None, refusal)`."""
    dataset = FLOW_DATASETS.get(dataset_id)
    if dataset is None:
        raise FlowError("UNKNOWN_DATASET", f"unknown flow dataset {dataset_id!r}")
    if dataset.explicit_source_only and explicit_source != dataset.provider:
        return None, _refusal(
            dataset, "EXPLICIT_SOURCE_REQUIRED",
            f"{dataset.label} requires explicit source '{dataset.provider}' "
            "and is never used as an automatic fallback",
        )
    if not _env_enabled(dataset):
        return None, _refusal(
            dataset, "SOURCE_DISABLED",
            f"{dataset.label} is disabled by default (licence tier: {dataset.license_tier})",
        )
    return dataset, None


def _refusal(dataset: FlowDataset, code: str, reason: str) -> dict[str, Any]:
    return {
        "status": "UNAVAILABLE",
        "available": False,
        "code": code,
        "reason": reason,
        "dataset": dataset.to_dict(),
        "provenance": {
            "provider": dataset.provider,
            "asOf": None,
            "pointInTime": dataset.point_in_time,
            "licenseTier": dataset.license_tier,
            "sourceUrl": None,
            "currency": None,
            "units": None,
        },
        "rows": [],
    }


async def fetch_flow_dataset(
    dataset_id: str, args: dict[str, Any], ctx: Any,
) -> dict[str, Any]:
    """Fetch a flow dataset. With no adapter installed this is honestly UNAVAILABLE."""
    explicit_source = args.get("source") or args.get("provider")
    dataset, refusal = admit_flow_request(
        dataset_id,
        explicit_source=str(explicit_source) if explicit_source else None,
    )
    if refusal is not None:
        return refusal
    assert dataset is not None  # nosec B101 - narrow for type checkers
    # No flow provider adapter is installed in this build. Return the contract
    # with an explicit reason; never substitute another dataset or estimate rows.
    return _refusal(
        dataset, "PROVIDER_UNAVAILABLE",
        f"no adapter is implemented for provider '{dataset.provider}'",
    )


def flow_catalog() -> list[dict[str, Any]]:
    return [
        {**dataset.to_dict(), "enabled": _env_enabled(dataset)}
        for dataset in FLOW_DATASETS.values()
    ]


def _schema(extra: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    props: dict[str, Any] = {
        "symbol": {"type": "string"},
        "market": {"type": "string"},
        "start": {"type": "string"},
        "end": {"type": "string"},
        "source": {"type": "string", "description": "Explicit provider selection."},
    }
    if extra:
        props.update(extra)
    return {"type": "object", "properties": props}


def _handler(dataset_id: str):
    async def _call(args: dict[str, Any], ctx: Any) -> tuple[str, Any]:
        try:
            result = await fetch_flow_dataset(dataset_id, args or {}, ctx)
        except FlowError as exc:
            return (
                f"Flow error ({exc.code}): {exc.message}",
                {"status": "ERROR", "available": False,
                 "error": {"code": exc.code, "message": exc.message}},
            )
        if result["status"] == "UNAVAILABLE":
            return (
                f"UNAVAILABLE ({result['code']}): {result['reason']}",
                result,
            )
        return f"{dataset_id}: {len(result.get('rows') or [])} row(s)", result
    return _call


FLOW_TOOL_NAMES: tuple[str, ...] = tuple(f"get_{key}" for key in FLOW_DATASETS)


def register_flow_tools(registry: Any) -> list[str]:
    from ..tools import ToolDefinition

    names: list[str] = []
    for dataset_id, dataset in FLOW_DATASETS.items():
        tool_name = f"get_{dataset_id}"
        registry.register(ToolDefinition(
            name=tool_name,
            description=f"{dataset.label} ({dataset.provider}; licence tier "
                        f"{dataset.license_tier}; PIT={dataset.point_in_time}). "
                        "Returns typed UNAVAILABLE when the source is disabled or "
                        "no adapter exists; never substitutes another dataset.",
            input_schema=_schema(),
            handler=_handler(dataset_id),
            permission="read", risk="low",
            tags=("market", "flow", "china", "asia"),
        ))
        names.append(tool_name)
    return names


__all__ = [
    "FLOW_DATASETS", "FLOW_TOOL_NAMES", "FlowDataset", "FlowError",
    "admit_flow_request",
    "fetch_flow_dataset", "flow_catalog", "register_flow_tools",
]
