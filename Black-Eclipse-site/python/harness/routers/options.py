"""Options Lab HTTP routes (operator-gated; deterministic Python analytics).

Reuses `quant.options` and `quant.vol_surface`; TypeScript only renders the
returned numbers. Saved strategies live in SQLite on `agent-memory.db`.
"""

from __future__ import annotations

import csv
import io
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from ..deps import require_operator, service
from ..market.greeks import DEFAULT_RISK_FREE
from ..options_lab import (
    OptionsLabError,
    analyze_strategy,
    compare_strategies,
    payoff_iv_grid,
    surface_view,
)

router = APIRouter(tags=["options"])


def _store() -> Any:
    store = getattr(service, "options_lab", None)
    if store is None:
        raise HTTPException(status_code=503, detail={
            "code": "OPTIONS_LAB_UNAVAILABLE",
            "message": "the Options Lab store is unavailable in this runtime",
        })
    return store


def _raise(exc: OptionsLabError) -> None:
    raise HTTPException(status_code=exc.status_code, detail=exc.to_dict())


def _market_gateway() -> Any:
    from ..market.gateway import MarketDataGateway

    return MarketDataGateway(
        service.server_bridge(),
        cache=getattr(service, "market_cache", None),
        router=getattr(service, "market_router", None),
    )


class StrategyBody(BaseModel):
    name: str
    underlying: str = ""
    description: str = ""
    legs: list[dict[str, Any]] = Field(default_factory=list)
    assumptions: dict[str, Any] = Field(default_factory=dict)


class AnalyzeBody(BaseModel):
    spotMin: float
    spotMax: float
    points: int = 201
    valuationSpot: Optional[float] = None
    timeToExpiry: Optional[float] = None
    iv: Optional[float] = None
    riskFree: Optional[float] = None


class GridBody(BaseModel):
    legs: Optional[list[dict[str, Any]]] = None
    strategyId: Optional[str] = None
    spotMin: float
    spotMax: float
    spotPoints: int = 41
    ivMin: float = 0.05
    ivMax: float = 1.0
    ivPoints: int = 9
    timeToExpiry: float
    valuationSpot: Optional[float] = None
    riskFree: Optional[float] = None


class CompareBody(BaseModel):
    strategyIds: list[str] = Field(default_factory=list)
    spotMin: float
    spotMax: float
    spotPoints: int = 41
    ivMin: float = 0.05
    ivMax: float = 1.0
    ivPoints: int = 9
    timeToExpiry: float
    valuationSpot: Optional[float] = None
    riskFree: Optional[float] = None


class SurfaceBody(BaseModel):
    slices: list[dict[str, Any]] = Field(default_factory=list)
    model: str = "svi"
    gridPoints: Optional[list[float]] = None


@router.get("/options/capabilities")
async def options_capabilities(_: bool = Depends(require_operator)) -> dict[str, Any]:
    return {
        "available": getattr(service, "options_lab", None) is not None,
        "analytics": ["chain", "strategy-crud", "payoff-grid", "compare",
                      "surface", "export"],
        "models": ["black-scholes", "svi", "sabr"],
        "labels": ["computed", "observed", "interpolated"],
    }


@router.get("/options/chain")
async def options_chain(symbol: str, market: Optional[str] = None,
                        expiration: Optional[str] = None, greeks: bool = False,
                        _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        gateway = _market_gateway()
        result = await gateway.get_options_chain(
            symbol, market, expiration=expiration, greeks=greeks)
    except Exception as exc:  # noqa: BLE001 - provider failure is an honest refusal
        raise HTTPException(status_code=503, detail={
            "code": "OPTIONS_CHAIN_UNAVAILABLE", "message": str(exc)}) from exc
    from ..market.errors import MarketError

    if isinstance(result, MarketError):
        detail = result.to_dict() if hasattr(result, "to_dict") else {"message": str(result)}
        code = detail.get("code") if isinstance(detail, dict) else None
        raise HTTPException(status_code=503, detail={
            "code": "OPTIONS_CHAIN_UNAVAILABLE",
            "message": detail.get("message") if isinstance(detail, dict) else str(result),
            "providerError": detail, "providerCode": code,
        })
    return result


@router.get("/options/strategies")
async def list_option_strategies(_: bool = Depends(require_operator)) -> dict[str, Any]:
    return {"strategies": _store().list_strategies()}


@router.post("/options/strategies")
async def create_option_strategy(body: StrategyBody,
                                 _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"strategy": _store().save_strategy(
            name=body.name, legs=body.legs, underlying=body.underlying,
            description=body.description, assumptions=body.assumptions)}
    except OptionsLabError as exc:
        _raise(exc)


@router.get("/options/strategies/{strategy_id}")
async def get_option_strategy(strategy_id: str,
                              _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"strategy": _store().get_strategy(strategy_id)}
    except OptionsLabError as exc:
        _raise(exc)


@router.put("/options/strategies/{strategy_id}")
async def update_option_strategy(strategy_id: str, body: StrategyBody,
                                 _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return {"strategy": _store().save_strategy(
            strategy_id=strategy_id, name=body.name, legs=body.legs,
            underlying=body.underlying, description=body.description,
            assumptions=body.assumptions)}
    except OptionsLabError as exc:
        _raise(exc)


@router.delete("/options/strategies/{strategy_id}")
async def delete_option_strategy(strategy_id: str,
                                 _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        _store().get_strategy(strategy_id)
        _store().delete_strategy(strategy_id)
        return {"deleted": True, "strategyId": strategy_id}
    except OptionsLabError as exc:
        _raise(exc)


def _legs_for(body: GridBody) -> tuple[list[dict[str, Any]], Optional[str], Optional[str]]:
    if body.strategyId:
        saved = _store().get_strategy(body.strategyId)
        return saved["legs"], saved["strategyId"], saved.get("name")
    if not body.legs:
        raise OptionsLabError("INVALID_REQUEST", "legs or strategyId is required")
    return body.legs, None, None


@router.post("/options/strategies/{strategy_id}/analyze")
async def analyze_option_strategy(strategy_id: str, body: AnalyzeBody,
                                  _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        saved = _store().get_strategy(strategy_id)
        result = analyze_strategy(
            saved["legs"], spot_min=body.spotMin, spot_max=body.spotMax,
            points=body.points, valuation_spot=body.valuationSpot,
            time_to_expiry=body.timeToExpiry, iv=body.iv,
            risk_free=(body.riskFree if body.riskFree is not None else DEFAULT_RISK_FREE))
        result["strategyId"] = strategy_id
        result["name"] = saved["name"]
        return result
    except OptionsLabError as exc:
        _raise(exc)


@router.post("/options/payoff-grid")
async def option_payoff_grid(body: GridBody,
                             _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        legs, sid, name = _legs_for(body)
        result = payoff_iv_grid(
            legs, spot_min=body.spotMin, spot_max=body.spotMax,
            spot_points=body.spotPoints, iv_min=body.ivMin, iv_max=body.ivMax,
            iv_points=body.ivPoints, time_to_expiry=body.timeToExpiry,
            valuation_spot=body.valuationSpot,
            risk_free=(body.riskFree if body.riskFree is not None else DEFAULT_RISK_FREE))
        if sid:
            result["strategyId"] = sid
            result["name"] = name
        return result
    except OptionsLabError as exc:
        _raise(exc)


@router.post("/options/compare")
async def compare_option_strategies(body: CompareBody,
                                    _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        strategies = []
        for strategy_id in body.strategyIds:
            saved = _store().get_strategy(strategy_id)
            strategies.append({**saved, "id": saved["strategyId"]})
        return compare_strategies(
            strategies, spot_min=body.spotMin, spot_max=body.spotMax,
            spot_points=body.spotPoints, iv_min=body.ivMin, iv_max=body.ivMax,
            iv_points=body.ivPoints, time_to_expiry=body.timeToExpiry,
            valuation_spot=body.valuationSpot,
            risk_free=(body.riskFree if body.riskFree is not None else DEFAULT_RISK_FREE))
    except OptionsLabError as exc:
        _raise(exc)


@router.post("/options/surface")
async def option_surface(body: SurfaceBody,
                         _: bool = Depends(require_operator)) -> dict[str, Any]:
    try:
        return surface_view(body.slices, model=body.model, grid_points=body.gridPoints)
    except OptionsLabError as exc:
        _raise(exc)


@router.get("/options/strategies/{strategy_id}/export")
async def export_option_strategy(strategy_id: str, format: str = "json",
                                 spotMin: float = 80.0, spotMax: float = 120.0,
                                 points: int = 201,
                                 timeToExpiry: Optional[float] = None,
                                 iv: Optional[float] = None,
                                 riskFree: Optional[float] = None,
                                 valuationSpot: Optional[float] = None,
                                 _: bool = Depends(require_operator)):
    try:
        saved = _store().get_strategy(strategy_id)
        analysis = analyze_strategy(
            saved["legs"], spot_min=spotMin, spot_max=spotMax, points=points,
            valuation_spot=valuationSpot, time_to_expiry=timeToExpiry, iv=iv,
            risk_free=(riskFree if riskFree is not None else DEFAULT_RISK_FREE))
        payload = {
            "strategy": saved,
            "analysis": analysis,
            "provenance": {
                "engine": "black-eclipse.options_lab",
                "library": "harness.quant.options",
                "model": analysis.get("model"),
                "labels": "computed",
                "inputs": {"spotMin": spotMin, "spotMax": spotMax, "points": points,
                           "timeToExpiry": timeToExpiry, "iv": iv,
                           "riskFree": riskFree if riskFree is not None else DEFAULT_RISK_FREE,
                           "valuationSpot": valuationSpot},
            },
        }
        fmt = str(format or "json").lower()
        if fmt == "json":
            return payload
        if fmt == "csv":
            buf = io.StringIO()
            writer = csv.writer(buf)
            writer.writerow(["spot", "pnl"])
            for row in analysis.get("payoffCurve") or []:
                writer.writerow([row["spot"], row["pnl"]])
            return Response(content=buf.getvalue(), media_type="text/csv",
                            headers={"Content-Disposition":
                                     f'attachment; filename="{strategy_id}-payoff.csv"'})
        raise OptionsLabError("INVALID_FORMAT", "format must be json or csv")
    except OptionsLabError as exc:
        _raise(exc)


__all__ = ["router"]
