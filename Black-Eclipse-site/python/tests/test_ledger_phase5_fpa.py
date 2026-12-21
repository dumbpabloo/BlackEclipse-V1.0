"""Phase 5 tests: 13-week cash forecast, financial KPIs, and anomaly scanner."""

from __future__ import annotations

from harness.ledger.fpa import compute_kpis, forecast_13_week_cash, scan_anomalies


def test_forecast_13_week_cash_tracks_floor_breach_and_outside_events():
    res = forecast_13_week_cash(
        opening_cash="10000",
        start_date="2026-01-05",
        min_cash_threshold="5000",
        events=[
            {"date": "2026-01-07", "amount": "-6000", "label": "Payroll"},
            {"date": "2026-01-14", "amount": "4000", "label": "Customer A"},
            {"date": "2026-12-31", "amount": "999", "label": "Outside horizon"},
        ],
    )
    assert res["weeks"] == 13
    assert res["floorBreachWeeks"] == [1]
    assert res["minCash"] == "4000.00000000"
    assert res["minCashWeek"] == 1
    assert res["closingCash"] == "8000.00000000"
    assert res["outsideHorizonCount"] == 1


def test_compute_kpis_returns_none_for_zero_or_missing_denominators():
    bs = {
        "assets": {"total": "20000"},
        "liabilities": {"total": "5000"},
        "equity": {"total": "15000"},
    }
    pnl = {
        "revenue": {"total": "10000"},
        "costOfSales": {"total": "4000"},
        "grossProfit": "6000",
        "operatingExpenses": {"total": "3000"},
        "netIncome": "3000",
    }
    kpis = compute_kpis(
        bs, pnl,
        current_assets="10000", current_liabilities="4000",
        inventory="2000", cash="5000",
        accounts_receivable="2500", accounts_payable="1000",
        days_in_period=30,
    )
    assert kpis["liquidity"]["currentRatio"] == "2.50"
    assert kpis["liquidity"]["quickRatio"] == "2.00"
    assert kpis["liquidity"]["cashRatio"] == "1.25"
    assert kpis["profitability"]["grossMarginPct"] == "60.00"
    assert kpis["profitability"]["operatingMarginPct"] == "30.00"
    assert kpis["profitability"]["netMarginPct"] == "30.00"
    assert kpis["profitability"]["roaPct"] == "15.00"
    assert kpis["profitability"]["roePct"] == "20.00"
    assert kpis["leverage"]["debtToEquity"] == "0.33"
    assert kpis["efficiency"]["dsoDays"] == "7.50"

    empty = compute_kpis(
        {"assets": {"total": "0"}, "liabilities": {"total": "0"}, "equity": {"total": "0"}},
        {"revenue": {"total": "0"}, "costOfSales": {"total": "0"}, "grossProfit": "0",
         "operatingExpenses": {"total": "0"}, "netIncome": "0"},
    )
    assert empty["liquidity"]["currentRatio"] is None
    assert empty["profitability"]["netMarginPct"] is None
    assert empty["leverage"]["debtToEquity"] is None


def test_scan_anomalies_detects_duplicates_weekend_round_and_spike():
    entries = [
        {"id": "e1", "entryDate": "2026-03-07", "memo": "Consulting", "source": "manual", "totalDebit": "1000"},  # Saturday + round
        {"id": "e2", "entryDate": "2026-03-07", "memo": "Consulting", "source": "manual", "totalDebit": "1000"},  # duplicate
        {"id": "e3", "entryDate": "2026-03-09", "memo": "Office", "source": "manual", "totalDebit": "500"},
        {"id": "e4", "entryDate": "2026-03-10", "memo": "Huge transfer", "source": "manual", "totalDebit": "5000"},  # spike
    ]
    res = scan_anomalies(entries, round_number_threshold="1000", spike_multiplier="3.0")
    codes = {f["code"] for f in res["findings"]}
    assert "POSSIBLE_DUPLICATE" in codes
    assert "WEEKEND_MANUAL_POSTING" in codes
    assert "LARGE_ROUND_NUMBER" in codes
    assert "AMOUNT_SPIKE" in codes
