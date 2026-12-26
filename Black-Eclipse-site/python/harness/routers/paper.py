"""Forward paper-trading HTTP routes (simulation only, operator-gated).

Thin adapters over the ONE `PaperLedger` service (`service.paper_ledger`), the
same ledger the agent tools use. Nothing here reaches a broker.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from ..deps import require_operator, service
from ..paper import PaperError
from ..paper.shadow import (
    ShadowError,
    bind_shadow_account,
    compare as shadow_compare,
    extract_rules,
    replay as shadow_replay,
)

router = APIRouter(tags=["paper"])


def _ledger() -> Any:
    ledger = getattr(service, "paper_ledger", None)
    if ledger is None:
        raise HTTPException(status_code=503, detail={
            "code": "PAPER_UNAVAILABLE",
            "message": "the paper-trading ledger is unavailable in this runtime",
        })
    return ledger


def _raise(exc: PaperError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.to_dict())


class AccountBody(BaseModel):
    name: str
    initialCash: float = 100_000.0
    baseCurrency: str = "USD"


class BindingBody(BaseModel):
    strategyId: str
    strategyHash: str
    strategyVersion: str = ""
    experimentId: str = ""
    datasetHashes: dict[str, Any] = Field(default_factory=dict)
    universe: list[str] = Field(default_factory=list)
    config: dict[str, Any] = Field(default_factory=dict)


class OrderBody(BaseModel):
    symbol: str
    side: str
    quantity: float
    orderType: str = "market"
    limitPrice: Optional[float] = None
    stopPrice: Optional[float] = None
    price: Optional[float] = None
    commission: float = 0.0
    idempotencyKey: Optional[str] = None
    timeInForce: str = "gtc"
    market: str = "equity"
    tokenId: str = ""
    outcome: str = ""


class MarkBody(BaseModel):
    prices: dict[str, float] = Field(default_factory=dict)


class CompareBody(BaseModel):
    accountIds: list[str] = Field(default_factory=list)


@router.get("/paper/capabilities")
async def paper_capabilities(_: bool = Depends(require_operator)) -> dict[str, Any]:
    return {
        "available": getattr(service, "paper_ledger", None) is not None,
        "mode": "paper", "simulation": True, "liveBrokerAccess": False,
    }


@router.get("/paper/accounts")
async def list_paper_accounts(_: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"accounts": _ledger().list_accounts(), "mode": "paper", "simulation": True}


@router.post("/paper/accounts")
async def create_paper_account(body: AccountBody,
                               _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().create_account(
            name=body.name, initial_cash=body.initialCash, base_currency=body.baseCurrency)
    except PaperError as exc:
        _raise(exc)


@router.get("/paper/accounts/{account_id}")
async def get_paper_account(account_id: str,
                            _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().get_account(account_id)
    except PaperError as exc:
        _raise(exc)


@router.post("/paper/accounts/{account_id}/binding")
async def bind_paper_strategy(account_id: str, body: BindingBody,
                              _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().bind_strategy(
            account_id, strategy_id=body.strategyId, strategy_hash=body.strategyHash,
            strategy_version=body.strategyVersion, experiment_id=body.experimentId,
            dataset_hashes=body.datasetHashes, universe=body.universe, config=body.config)
    except PaperError as exc:
        _raise(exc)


@router.get("/paper/accounts/{account_id}/orders")
async def list_paper_orders(account_id: str,
                            _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"orders": _ledger().list_orders(account_id)}
    except PaperError as exc:
        _raise(exc)


@router.post("/paper/accounts/{account_id}/orders")
async def submit_paper_order(account_id: str, body: OrderBody,
                             _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().submit_order(
            account_id, symbol=body.symbol, side=body.side, quantity=body.quantity,
            order_type=body.orderType, limit_price=body.limitPrice, stop_price=body.stopPrice,
            price=body.price, commission=body.commission,
            idempotency_key=body.idempotencyKey, time_in_force=body.timeInForce,
            market=body.market, token_id=body.tokenId, outcome=body.outcome)
    except PaperError as exc:
        _raise(exc)


@router.post("/paper/accounts/{account_id}/orders/{order_id}/cancel")
async def cancel_paper_order(account_id: str, order_id: str,
                             _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().cancel_order(account_id, order_id)
    except PaperError as exc:
        _raise(exc)


@router.get("/paper/accounts/{account_id}/fills")
async def list_paper_fills(account_id: str,
                           _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"fills": _ledger().list_fills(account_id)}
    except PaperError as exc:
        _raise(exc)


@router.get("/paper/accounts/{account_id}/marks")
async def list_paper_marks(account_id: str,
                           _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"marks": _ledger().list_marks(account_id)}
    except PaperError as exc:
        _raise(exc)


@router.post("/paper/accounts/{account_id}/marks")
async def mark_paper_account(account_id: str, body: MarkBody,
                             _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().mark(account_id, body.prices)
    except PaperError as exc:
        _raise(exc)


@router.post("/paper/accounts/{account_id}/reconcile")
async def reconcile_paper_account(account_id: str,
                                  _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return _ledger().reconcile(account_id)
    except PaperError as exc:
        _raise(exc)


@router.get("/paper/accounts/{account_id}/reconciliations")
async def list_paper_reconciliations(account_id: str,
                                     _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"reconciliations": _ledger().list_reconciliations(account_id)}
    except PaperError as exc:
        _raise(exc)


@router.get("/paper/accounts/{account_id}/export")
async def export_paper_account(account_id: str, format: str = "json",
                               _: bool = Depends(require_operator)):
    try:
        ledger = _ledger()
        payload = {
            "account": ledger.get_account(account_id),
            "orders": ledger.list_orders(account_id),
            "fills": ledger.list_fills(account_id),
            "marks": ledger.list_marks(account_id),
            "reconciliations": ledger.list_reconciliations(account_id),
            "mode": "paper", "simulation": True,
        }
        fmt = str(format or "json").lower()
        if fmt == "json":
            return payload
        if fmt == "csv":
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["fillId", "orderId", "symbol", "side", "quantity",
                             "price", "commission", "notional", "realizedPnl", "createdAt"])
            for f in payload["fills"]:
                writer.writerow([f["fillId"], f["orderId"], f["symbol"], f["side"],
                                 f["quantity"], f["price"], f["commission"],
                                 f["notional"], f["realizedPnl"], f["createdAt"]])
            return Response(content=buf.getvalue(), media_type="text/csv",
                            headers={"Content-Disposition":
                                     f'attachment; filename="{account_id}-fills.csv"'})
        raise PaperError("INVALID_FORMAT", "format must be json or csv")
    except PaperError as exc:
        _raise(exc)


class ShadowLearnBody(BaseModel):
    trades: list[dict[str, Any]] = Field(default_factory=list)
    proposedRules: Optional[dict[str, Any]] = None
    accountId: Optional[str] = None
    universe: list[str] = Field(default_factory=list)


class ShadowReplayBody(BaseModel):
    rules: dict[str, Any]
    trades: list[dict[str, Any]] = Field(default_factory=list)


class ShadowCompareBody(BaseModel):
    rules: dict[str, Any]
    trades: list[dict[str, Any]] = Field(default_factory=list)
    journalMarks: Optional[dict[str, float]] = None
    accountId: Optional[str] = None


@router.post("/paper/shadow/learn")
async def shadow_learn_route(body: ShadowLearnBody,
                             _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        result = extract_rules(body.trades, proposed_rules=body.proposedRules)
        if body.accountId:
            result["binding"] = bind_shadow_account(
                _ledger(), body.accountId, result["rules"],
                universe=body.universe or None,
            )
        return result
    except (ShadowError, PaperError) as exc:
        raise HTTPException(status_code=getattr(exc, "status_code", 400),
                            detail=exc.to_dict())


@router.post("/paper/shadow/replay")
async def shadow_replay_route(body: ShadowReplayBody,
                              _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return shadow_replay(body.rules, body.trades)
    except ShadowError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.to_dict())


@router.post("/paper/shadow/compare")
async def shadow_compare_route(body: ShadowCompareBody,
                               _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return shadow_compare(
            body.rules, body.trades, journal_marks=body.journalMarks,
            paper_ledger=_ledger(), paper_account_id=body.accountId or "",
        )
    except (ShadowError, PaperError) as exc:
        raise HTTPException(status_code=getattr(exc, "status_code", 400),
                            detail=exc.to_dict())


@router.get("/paper/accounts/{account_id}/settlements")
async def list_paper_settlements(account_id: str,
                                 _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"settlements": _ledger().list_settlements(account_id), "mode": "paper", "simulation": True}
    except PaperError as exc:
        _raise(exc)


@router.post("/paper/accounts/{account_id}/settle-polymarket")
async def settle_polymarket_account(account_id: str,
                                    _: bool = Depends(require_operator)) -> dict[str, Any]:
    from ..paper.polymarket_settlement import settle_resolved_polymarket_positions

    try:
        return await settle_resolved_polymarket_positions(_ledger(), account_id=account_id)
    except PaperError as exc:
        _raise(exc)


class SignalQualityBody(BaseModel):
    sourceType: str = "bot_signal"
    sourceId: str
    content: str
    agentId: str = ""
    title: str = ""
    symbol: str = ""
    market: str = ""
    tags: list[str] = Field(default_factory=list)
    invalidIf: Optional[str] = None
    reviewed: bool = False


@router.post("/paper/signal-quality/score")
async def score_signal_quality_route(body: SignalQualityBody,
                                     _: bool = Depends(require_operator)) -> dict[str, Any]:
    from ..trade_learning.signal_quality import get_default_signal_quality_store

    return get_default_signal_quality_store().score_and_save(
        source_type=body.sourceType,
        source_id=body.sourceId,
        content=body.content,
        agent_id=body.agentId,
        title=body.title,
        symbol=body.symbol,
        market=body.market,
        tags=body.tags,
        invalid_if=body.invalidIf,
        reviewed=body.reviewed,
    )


@router.get("/paper/signal-quality")
async def list_signal_quality_route(
    agent_id: Optional[str] = None,
    symbol: Optional[str] = None,
    source_type: Optional[str] = None,
    limit: int = 50,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    from ..trade_learning.signal_quality import get_default_signal_quality_store

    rows = get_default_signal_quality_store().list_scores(
        agent_id=agent_id, symbol=symbol, source_type=source_type, limit=limit
    )
    return {"scores": rows, "count": len(rows)}


@router.get("/paper/shootouts")
async def list_shootouts_route(
    limit: int = 25,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    from ..quant_bench.shootout import ShootoutStore

    runs = ShootoutStore(_ledger().path).list_runs(limit=limit)
    return {"runs": runs, "count": len(runs), "mode": "paper", "simulation": True}


@router.get("/paper/shootouts/{run_id}")
async def get_shootout_route(
    run_id: str,
    _: bool = Depends(require_operator),
) -> dict[str, Any]:
    from ..quant_bench.shootout import ShootoutStore

    run = ShootoutStore(_ledger().path).get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail={"code": "SHOOTOUT_NOT_FOUND", "message": f"no shootout {run_id!r}"})
    return run


@router.post("/paper/compare")
async def compare_paper_accounts(body: CompareBody,
                                 _: bool = Depends(require_operator)) -> dict[str, Any]:
    ledger = _ledger()
    rows: list[dict[str, Any]] = []
    try:
        for account_id in body.accountIds:
            account = ledger.get_account(account_id)
            marks = ledger.list_marks(account_id)
            latest_nav = marks[-1]["nav"] if marks else account["cash"] + sum(
                p["quantity"] * p["avgCost"] for p in account["positions"])
            initial = account["initialCash"]
            rows.append({
                "accountId": account_id, "name": account["name"],
                "baseCurrency": account["baseCurrency"], "initialCash": initial,
                "latestNav": latest_nav,
                "returnPct": (latest_nav - initial) / initial if initial else None,
                "maxDrawdown": max((m["drawdown"] for m in marks), default=0.0),
                "realizedPnl": account["realizedPnl"], "marksCount": len(marks),
            })
    except PaperError as exc:
        _raise(exc)
    return {"accounts": rows, "mode": "paper", "simulation": True}


__all__ = ["router"]
