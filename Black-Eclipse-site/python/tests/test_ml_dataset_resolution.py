"""The ML dataset's market resolution — gaps, short frames and provider trails.

These pin the three failures that surfaced in a real run:

  * a missing close in the aligned frame crashed with
    "float() argument must be ... not 'NoneType'" instead of becoming a NaN gap;
  * a frame too short for the horizon said only "not enough rows", hiding the
    real shape (how many dates, what horizon);
  * the market refusal named the LAST provider's key error (polygon) and hid
    that yahoo was tried first.
"""

from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pytest

from harness.market.errors import MarketError
from harness.ml.datasets import _panel_resolve
from harness.ml.models import TargetSpec
from harness.stats.base import INSUFFICIENT_DATA
from harness.ml.targets import build_target
from harness.stats.base import StatsError
from harness.stats.datasets import resolve_frame, resolve_series


def _bar(i: int, close):
    return SimpleNamespace(
        timestamp=f"2026-01-{i + 1:02d}", open=close, high=close, low=close,
        close=close, volume=100,
    )


class GapGateway:
    """A gateway whose series carries a genuine gap (a suspended session)."""

    async def get_historical_prices(self, symbol, _unused, *, start=None, end=None,
                                    interval="1d", adjusted=True):
        closes = {"AAPL": [100.0, None, 102.0, 103.0], "MSFT": [10.0, 11.0, 12.0, 13.0]}
        return SimpleNamespace(
            bars=[_bar(i, c) for i, c in enumerate(closes[symbol])],
            provider="fake", interval=interval, adjusted=adjusted, source="test",
        )


class FailingGateway:
    """The real gateway contract: a MarketError is RETURNED, not raised."""

    def __init__(self, *, raised: bool = False) -> None:
        self.error = MarketError(
            "DATA_NOT_AVAILABLE",
            "polygon requires POLYGON_API_KEY",
            provider="polygon",
            detail={"providers": [
                {"provider": "yahoo", "code": "PROVIDER_UNAVAILABLE", "message": "upstream timeout"},
                {"provider": "polygon", "code": "AUTHENTICATION_FAILED", "message": "requires POLYGON_API_KEY"},
            ]},
        )

    async def get_historical_prices(self, *_args, **_kwargs):
        return self.error


def test_a_missing_close_becomes_a_nan_gap_not_a_crash():
    # `values` is symbol-major (2 symbols x 3 dates); the panel is date-major.
    frame = {"values": [[1.0, None, 3.0], [4.0, 5.0, None]]}
    panel = _panel_resolve(frame)
    assert panel.shape == (3, 2)
    assert panel[0, 0] == 1.0 and panel[0, 1] == 4.0
    assert np.isnan(panel[1, 0])
    assert panel[1, 1] == 5.0
    assert panel[2, 0] == 3.0 and np.isnan(panel[2, 1])


async def test_resolve_frame_aligns_on_dates_both_series_actually_have():
    out = await resolve_frame(GapGateway(), ["AAPL", "MSFT"])
    assert out["symbols"] == ["AAPL", "MSFT"]
    # AAPL is missing one close, so that date is not shared: alignment drops it
    # rather than fabricating a value for one side.
    assert len(out["timestamps"]) == 3
    assert "2026-01-02" not in out["timestamps"]
    assert all(v is not None for row in out["values"] for v in row)


async def test_a_duplicate_date_keeps_the_real_reading_not_a_trailing_gap():
    class DuplicateGateway:
        async def get_historical_prices(self, symbol, _unused, **_kwargs):
            bars = [
                _bar(0, 100.0), _bar(1, 101.0),
                _bar(1, None),  # a corrected/partial duplicate of the same date
                _bar(2, 102.0), _bar(3, 103.0),
            ]
            return SimpleNamespace(bars=bars, provider="fake", interval="1d",
                                   adjusted=True, source="test")

    out = await resolve_frame(DuplicateGateway(), ["AAPL"])
    assert len(out["timestamps"]) == 4
    assert all(v is not None for v in out["values"][0])
    assert out["values"][0][1] == 101.0


async def test_no_aligned_observations_names_each_series_shape():
    class DisjointGateway:
        async def get_historical_prices(self, symbol, _unused, **_kwargs):
            start = 1 if symbol == "A" else 10
            return SimpleNamespace(
                bars=[_bar(i, float(i)) for i in range(start, start + 2)],
                provider="fake", interval="1d", adjusted=True, source="test",
            )

    with pytest.raises(StatsError) as exc:
        await resolve_frame(DisjointGateway(), ["A", "B"])
    message = exc.value.message
    assert "aligned observations" in message
    assert "A: 2/2 bars" in message and "B: 2/2 bars" in message


def test_a_short_frame_names_its_dates_and_the_horizon():
    prices = np.asarray([[100.0], [101.0], [102.0]])  # 3 dates, horizon 5
    with pytest.raises(Exception) as exc:
        build_target(prices, TargetSpec(kind="forward_return", horizon=5))
    message = str(exc.value)
    assert getattr(exc.value, "code", "") == INSUFFICIENT_DATA
    assert "3 date(s)" in message
    assert "horizon is 5" in message


def test_an_explicit_null_target_field_is_the_default_not_a_crash():
    from harness.ml.service import _dataset_spec

    spec = _dataset_spec({
        "source": "market",
        "symbols": ["AAPL"],
        "featureNames": ["ret_5"],
        "interval": None,
        "missingPolicy": None,
        "minCoverage": None,
        "target": {
            "kind": "forward_return",
            "horizon": 5,
            "threshold": None,
            "neutralBand": None,
            "nClasses": None,
            "column": None,
        },
    })
    assert spec.interval == "1d"
    assert spec.missing_policy == "drop"
    assert spec.min_coverage == 0.5
    assert spec.target.threshold == 0.0
    assert spec.target.neutral_band == 0.0
    assert spec.target.n_classes == 3
    assert spec.target.column == "target"


def test_an_experiment_id_resolves_to_its_newest_run():
    from harness.ml import service as S

    class _FakeRuns:
        def get_run_result(self, identifier):
            return {"result": {"task": "regression"}} if identifier == "mlr_1" else None

        def list_runs(self, experiment_id, limit=1):
            return [{"id": "mlr_2"}] if experiment_id == "mle_1" else []

    previous = S.get_ml_store()
    S.set_ml_store(_FakeRuns())
    try:
        assert S.resolve_run_identifier("mlr_1") == "mlr_1"
        assert S.resolve_run_identifier("mle_1") == "mlr_2"
        assert S.resolve_run_identifier("unknown") == "unknown"
    finally:
        S.set_ml_store(previous)


def test_the_dataset_route_does_not_drop_the_provider_pin():
    from harness.routers.ml import DatasetBody

    body = DatasetBody(source="market", provider="yahoo")
    payload = body.model_dump()
    assert payload["provider"] == "yahoo"


async def test_a_dataset_can_pin_the_market_route_and_records_it():
    from harness.ml.datasets import build_dataset
    from harness.ml.models import DatasetSpec

    class RecordingGateway:
        def __init__(self) -> None:
            self.providers: list[object] = []

        async def get_historical_prices(self, symbol, _unused, *, start=None, end=None,
                                        interval="1d", adjusted=True, provider=None):
            self.providers.append(provider)
            bars = [
                SimpleNamespace(
                    timestamp=f"2026-02-01T{i:04d}", open=100.0 + i, high=101.0 + i,
                    low=99.0 + i, close=100.0 + i, volume=1_000 + i,
                )
                for i in range(90)
            ]
            return SimpleNamespace(bars=bars, provider=provider or "fake",
                                   interval=interval, adjusted=adjusted, source="test")

    gateway = RecordingGateway()
    spec = DatasetSpec(
        symbols=["AAPL"],
        feature_names=["ret_5"],
        target=TargetSpec(kind="forward_return", horizon=1),
        min_coverage=0.1,
        provider="yahoo",
    )
    out = await build_dataset(gateway, spec)
    # Close and volume are both fetched through the pinned route.
    assert gateway.providers == ["yahoo", "yahoo"]
    assert out["manifest"]["spec"]["provider"] == "yahoo"
    # The panel is date-major: 90 dates, one symbol — not one date, 90 symbols.
    assert out["manifest"]["dates"] == 90
    assert out["manifest"]["rows"] == 90


async def test_a_three_symbol_dataset_is_dates_by_symbols_not_the_reverse():
    from harness.ml.datasets import build_dataset
    from harness.ml.models import DatasetSpec

    class MultiGateway:
        async def get_historical_prices(self, symbol, _unused, **_kwargs):
            base = {"AAPL": 100.0, "MSFT": 200.0, "NVDA": 50.0}[symbol]
            bars = [
                SimpleNamespace(
                    timestamp=f"2020-01-01T{i:04d}", open=base + i, high=base + i + 1,
                    low=base + i - 1, close=base + i, volume=1_000 + i,
                )
                for i in range(200)
            ]
            return SimpleNamespace(bars=bars, provider="fake", interval="1d",
                                   adjusted=True, source="test")

    spec = DatasetSpec(
        symbols=["AAPL", "MSFT", "NVDA"],
        feature_names=["ret_5", "ret_21"],
        target=TargetSpec(kind="forward_return", horizon=5),
        min_coverage=0.1,
    )
    out = await build_dataset(MultiGateway(), spec)
    # 200 dates, 3 symbols — the orientation the whole pipeline depends on.
    assert out["manifest"]["dates"] == 200
    assert out["manifest"]["rows"] == 600
    assert out["arrays"]["X"].shape == (600, 2)
    assert out["arrays"]["y"].shape == (600,)


async def test_a_market_refusal_shows_the_whole_provider_trail():
    with pytest.raises(StatsError) as exc:
        await resolve_series(FailingGateway(raised=False), "AAPL", interval="1d")
    message = exc.value.message
    assert "polygon" in message
    assert "routes tried:" in message
    assert "yahoo" in message and "upstream timeout" in message
