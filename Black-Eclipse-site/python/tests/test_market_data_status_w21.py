"""W21: explicit live / delayed / unavailable labels in the source catalog."""

from __future__ import annotations

import pytest

from harness.market.providers import ProviderDescriptor, data_status, default_providers


def _descriptor(**overrides) -> ProviderDescriptor:
    base = dict(
        id="test-src", label="Test", capabilities=("quote",),
        timeliness="realtime", implemented=True, configured=None,
    )
    base.update(overrides)
    return ProviderDescriptor(**base)


def test_realtime_is_live_and_eod_is_delayed():
    status, reason = data_status(_descriptor(timeliness="realtime"))
    assert status == "live" and "real-time" in reason
    for timeliness in ("delayed", "eod", "reference"):
        status, reason = data_status(_descriptor(timeliness=timeliness))
        assert status == "delayed" and timeliness in reason


def test_unimplemented_or_unconfigured_sources_are_unavailable():
    status, reason = data_status(_descriptor(implemented=False))
    assert status == "unavailable" and "no adapter" in reason
    status, reason = data_status(_descriptor(configured=False))
    assert status == "unavailable" and "credential" in reason


def test_unknown_timeliness_is_unavailable_not_guessed():
    status, reason = data_status(_descriptor(timeliness="unknown"))
    assert status == "unavailable"
    assert "not declared" in reason
    # Even a "realtime" flag without a declared timeliness is not live.
    status, _ = data_status(_descriptor(realtime=True, timeliness=""))
    assert status == "unavailable"


def test_the_catalog_serialises_the_label_and_its_reason():
    payload = _descriptor(timeliness="delayed").to_dict()
    assert payload["dataStatus"] == "delayed"
    assert "delayed" in payload["dataStatusReason"]
    assert payload["timeliness"] == "delayed"


def test_the_default_catalog_labels_its_real_sources():
    providers = {provider.id: provider for provider in default_providers()}
    assert data_status(providers["binance"])[0] == "live"
    assert data_status(providers["yahoo"])[0] == "delayed"
    assert data_status(providers["defillama"])[0] == "delayed"  # eod cadence
    # Every catalogued source gets one of the three closed labels.
    for provider in providers.values():
        assert data_status(provider)[0] in ("live", "delayed", "unavailable")
