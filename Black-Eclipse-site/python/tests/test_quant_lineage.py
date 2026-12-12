"""Strict research lineage DAG."""

from __future__ import annotations

import sqlite3
from types import SimpleNamespace

import pytest

from harness.quant.lineage import LineageError, LineageGraph


def _graph():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    return LineageGraph(SimpleNamespace(_db=db))


def _build(g):
    g.record_node("dataset_version", "ds1", label="prices@2024-01")
    g.record_node("feature_set", "fs1")
    g.record_node("hypothesis", "hyp1")
    g.record_node("backtest_run", "bt1")
    g.record_node("paper_bot", "pb1")
    g.record_node("live_bot", "lb1")
    g.link(("dataset_version", "ds1"), ("feature_set", "fs1"))
    g.link(("feature_set", "fs1"), ("hypothesis", "hyp1"))
    g.link(("hypothesis", "hyp1"), ("backtest_run", "bt1"))
    g.link(("backtest_run", "bt1"), ("paper_bot", "pb1"))
    g.link(("paper_bot", "pb1"), ("live_bot", "lb1"))


def test_chain_and_trace_back_full_stage_list():
    g = _graph()
    _build(g)
    chain = g.chain("dataset_version", "ds1")
    assert chain["nNodes"] == 6
    back = g.trace_back("live_bot", "lb1")
    assert back["nAncestors"] == 5
    kinds = {n["kind"] for n in back["ancestors"]}
    assert kinds == {"dataset_version", "feature_set", "hypothesis",
                     "backtest_run", "paper_bot"}


def test_record_node_is_idempotent():
    g = _graph()
    g.record_node("hypothesis", "h1", label="first")
    g.record_node("hypothesis", "h1", label="second")
    assert g.chain("hypothesis", "h1")["nNodes"] == 1


def test_link_requires_recorded_nodes():
    g = _graph()
    g.record_node("hypothesis", "h1")
    with pytest.raises(LineageError):
        g.link(("hypothesis", "h1"), ("backtest_run", "missing"))


def test_unknown_kind_rejected():
    g = _graph()
    with pytest.raises(LineageError):
        g.record_node("weather", "x")


def test_chain_dedupes_diamond():
    g = _graph()
    g.record_node("dataset_version", "d")
    g.record_node("feature_set", "f1")
    g.record_node("feature_set", "f2")
    g.record_node("hypothesis", "h")
    g.link(("dataset_version", "d"), ("feature_set", "f1"))
    g.link(("dataset_version", "d"), ("feature_set", "f2"))
    g.link(("feature_set", "f1"), ("hypothesis", "h"))
    g.link(("feature_set", "f2"), ("hypothesis", "h"))
    assert g.chain("dataset_version", "d")["nNodes"] == 4
