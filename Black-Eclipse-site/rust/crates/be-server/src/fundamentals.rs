//! Native `GET /api/fundamentals` - provider -> normalization -> JDDS cache ->
//! UI snapshot.
//!
//! Mirrors `src/app/api/fundamentals/route.ts`, `src/lib/fundamentals/index.ts`,
//! `normalize.ts`, `compute.ts` and the Yahoo yfinance provider into one native
//! module. JDDS `FundamentalsCache` snapshots are served as `CACHED`; a cache
//! miss or `refresh=1` runs the keyless Yahoo yfinance bridge and writes the
//! normalized snapshot back to JDDS. No values are fabricated: missing inputs
//! stay `null` and the UI renders them as unavailable.

use std::collections::{BTreeMap, HashMap};

use axum::extract::{Query, State};
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::journal::iso_z;
use crate::journal_broker_preview::{check_rate, client_key};
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::stock_intelligence::run_yfinance_fundamentals;
use crate::yahoo_bridge::yahoo_symbol;

#[derive(Clone)]
struct FundamentalsState {
    db: JddsDb,
}

pub fn build_fundamentals_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/fundamentals", get(get_fundamentals))
        .with_state(FundamentalsState { db })
}

/* ------------------------------------------------------------ value helpers */

fn num_to_json(v: f64) -> Value {
    if !v.is_finite() {
        return Value::Null;
    }
    if v == 0.0 {
        return json!(0);
    }
    if v.fract() == 0.0 && v.abs() <= i64::MAX as f64 {
        return json!(v as i64);
    }
    serde_json::Number::from_f64(v)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn opt_num_json(v: Option<f64>) -> Value {
    v.map(num_to_json).unwrap_or(Value::Null)
}

fn nval(map: &Map<String, Value>, key: &str) -> Option<f64> {
    let v = map.get(key)?;
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    }
}

fn sval(map: &Map<String, Value>, key: &str) -> Option<String> {
    map.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn sval_any(map: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| sval(map, k))
}

fn nval_any(map: &Map<String, Value>, keys: &[&str]) -> Option<f64> {
    keys.iter().find_map(|k| nval(map, k))
}

fn ratio(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    let (a, b) = (a?, b?);
    if b == 0.0 || !b.is_finite() {
        return None;
    }
    let r = a / b;
    r.is_finite().then_some(r)
}

fn fiscal_year_of(end_date: &str) -> Option<i64> {
    end_date.get(0..4).and_then(|y| y.parse::<i64>().ok())
}

fn round6(v: f64) -> f64 {
    (v * 1e6).round() / 1e6
}

fn fraction(v: Option<f64>) -> Option<f64> {
    v.map(round6)
}

/* ------------------------------------------------------------ periods */

const PERIOD_FIELDS: [&str; 28] = [
    "revenue",
    "costOfRevenue",
    "grossProfit",
    "operatingIncome",
    "ebitda",
    "netIncome",
    "eps",
    "taxProvision",
    "pretaxIncome",
    "researchDevelopment",
    "interestExpense",
    "operatingCashFlow",
    "capex",
    "freeCashFlow",
    "dividendsPaid",
    "depreciation",
    "totalAssets",
    "totalLiabilities",
    "totalEquity",
    "totalDebt",
    "netDebt",
    "cash",
    "currentAssets",
    "currentLiabilities",
    "inventory",
    "accountsReceivable",
    "sharesOutstanding",
    "costOfRevenue",
];

fn derive_period_ratios(mut p: Map<String, Value>) -> Map<String, Value> {
    if let Some(end) = p.get("endDate").and_then(Value::as_str).map(str::to_string) {
        if let Some(year) = fiscal_year_of(&end) {
            p.insert("fiscalYear".into(), json!(year));
        }
    }
    let f = |k: &str| nval(&p, k);
    let invested_capital = match (f("totalDebt"), f("totalEquity")) {
        (Some(d), Some(e)) => Some(d + e),
        _ => f("totalEquity"),
    };
    let operating_profit = f("operatingIncome").or_else(|| f("ebitda"));
    let ratios = [
        ("grossMargin", ratio(f("grossProfit"), f("revenue"))),
        ("operatingMargin", ratio(f("operatingIncome"), f("revenue"))),
        ("netMargin", ratio(f("netIncome"), f("revenue"))),
        ("roe", ratio(f("netIncome"), f("totalEquity"))),
        ("roa", ratio(f("netIncome"), f("totalAssets"))),
        ("roic", ratio(operating_profit, invested_capital)),
        ("debtToEquity", ratio(f("totalDebt"), f("totalEquity"))),
        ("currentRatio", ratio(f("currentAssets"), f("currentLiabilities"))),
        (
            "quickRatio",
            match (f("currentAssets"), f("currentLiabilities")) {
                (Some(ca), Some(cl)) => ratio(Some(ca - f("inventory").unwrap_or(0.0)), Some(cl)),
                _ => None,
            },
        ),
    ];
    for (key, val) in ratios {
        p.insert(key.to_string(), opt_num_json(val));
    }
    p
}

fn period_from_bridge(raw: &Map<String, Value>) -> Option<Map<String, Value>> {
    let end_date = raw.get("endDate")?.as_str()?.trim().to_string();
    if end_date.is_empty() {
        return None;
    }
    let mut p = Map::new();
    p.insert("endDate".into(), json!(end_date));
    p.insert(
        "fiscalYear".into(),
        fiscal_year_of(&end_date)
            .map(|y| json!(y))
            .unwrap_or(Value::Null),
    );
    if let Some(form) = sval(raw, "form") {
        p.insert("form".into(), json!(form));
    }
    if let Some(filed) = sval(raw, "filed") {
        p.insert("filed".into(), json!(filed));
    }
    for field in PERIOD_FIELDS {
        p.insert(field.to_string(), opt_num_json(nval(raw, field)));
    }
    Some(derive_period_ratios(p))
}

fn normalize_bridge_periods(raw: &Value) -> Vec<Map<String, Value>> {
    let mut by_date: BTreeMap<String, Map<String, Value>> = BTreeMap::new();
    if let Some(arr) = raw.as_array() {
        for item in arr {
            if let Some(obj) = item.as_object() {
                if let Some(p) = period_from_bridge(obj) {
                    if let Some(date) = p.get("endDate").and_then(Value::as_str) {
                        by_date.insert(date.to_string(), p);
                    }
                }
            }
        }
    }
    by_date.into_values().collect()
}

fn pget(p: Option<&Map<String, Value>>, key: &str) -> Option<f64> {
    p.and_then(|m| nval(m, key))
}

fn latest_reporting_period(periods: &[Map<String, Value>]) -> Option<&Map<String, Value>> {
    for p in periods.iter().rev() {
        if nval(p, "revenue").is_some() || nval(p, "netIncome").is_some() {
            return Some(p);
        }
    }
    periods.last()
}

/* ------------------------------------------------------------ compute */

fn cagr(start: Option<f64>, end: Option<f64>, years: f64) -> Option<f64> {
    let (start, end) = (start?, end?);
    if years <= 0.0 || start <= 0.0 || end < 0.0 {
        return None;
    }
    let r = (end / start).powf(1.0 / years) - 1.0;
    r.is_finite().then_some(r)
}

fn growth(prev: Option<f64>, curr: Option<f64>) -> Option<f64> {
    let (prev, curr) = (prev?, curr?);
    if prev == 0.0 {
        return None;
    }
    let g = (curr - prev) / prev.abs();
    g.is_finite().then_some(g)
}

fn latest_yoy(periods: &[Map<String, Value>], field: &str) -> Option<f64> {
    if periods.len() < 2 {
        return None;
    }
    let curr = periods.last()?;
    let prev = periods.get(periods.len() - 2)?;
    growth(nval(prev, field), nval(curr, field))
}

fn build_growth(periods: &[Map<String, Value>]) -> Value {
    let series = |field: &str| -> Vec<Value> {
        periods
            .iter()
            .map(|p| {
                json!({
                    "period": p.get("endDate").and_then(Value::as_str).unwrap_or(""),
                    "value": opt_num_json(nval(p, field)),
                })
            })
            .collect()
    };
    json!({
        "revenue": series("revenue"),
        "eps": series("eps"),
        "freeCashFlow": series("freeCashFlow"),
    })
}

#[allow(clippy::too_many_arguments)]
fn push_metric(
    out: &mut Vec<Value>,
    key: &str,
    label: &str,
    value: Option<f64>,
    unit: &str,
    polarity: &str,
    yoy: Option<f64>,
    source: &str,
    period: Option<&str>,
    updated_at: &str,
    reference: Option<&Value>,
) {
    let mut obj = Map::new();
    obj.insert("key".into(), json!(key));
    obj.insert("label".into(), json!(label));
    obj.insert("value".into(), opt_num_json(value));
    obj.insert("unit".into(), json!(unit));
    obj.insert(
        "period".into(),
        period.map(|s| json!(s)).unwrap_or(Value::Null),
    );
    obj.insert("yoy".into(), opt_num_json(yoy));
    obj.insert("source".into(), json!(source));
    obj.insert("updatedAt".into(), json!(updated_at));
    obj.insert("polarity".into(), json!(polarity));
    if let Some(reference) = reference {
        obj.insert("ref".into(), reference.clone());
    }
    out.push(Value::Object(obj));
}

#[allow(clippy::too_many_arguments)]
fn build_metrics(
    periods: &[Map<String, Value>],
    latest: Option<&Map<String, Value>>,
    quote: Option<&Map<String, Value>>,
    valuation: &Map<String, Value>,
    valuation_source: &str,
    primary: &str,
    updated_at: &str,
    reference: Option<&Value>,
) -> Vec<Value> {
    let period = latest.and_then(|p| p.get("endDate").and_then(Value::as_str));
    let q = |k: &str| quote.and_then(|m| nval(m, k));
    let v = |k: &str| nval(valuation, k);
    let shares = q("sharesOutstanding").or_else(|| pget(latest, "sharesOutstanding"));
    let market_cap = q("marketCap").or_else(|| match (q("price"), shares) {
        (Some(price), Some(sh)) if sh > 0.0 => Some(price * sh),
        _ => None,
    });
    let price = q("price");
    let eps = v("trailingEps").or_else(|| pget(latest, "eps"));
    let revenue = pget(latest, "revenue");
    let ebitda = pget(latest, "ebitda");
    let equity = pget(latest, "totalEquity");
    let total_debt = pget(latest, "totalDebt");
    let cash = pget(latest, "cash");
    let net_debt = pget(latest, "netDebt").or_else(|| match (total_debt, cash) {
        (Some(d), Some(c)) => Some(d - c),
        _ => None,
    });
    let fcf = pget(latest, "freeCashFlow");
    let enterprise_value = q("enterpriseValue").or_else(|| match (market_cap, net_debt) {
        (Some(mc), Some(nd)) => Some(mc + nd),
        (Some(mc), None) => Some(mc),
        _ => None,
    });
    let pe = v("trailingPE").or_else(|| match (price, eps) {
        (Some(p), Some(e)) if e != 0.0 => Some(p / e),
        _ => None,
    });
    let forward_pe = v("forwardPE").or_else(|| match (price, v("forwardEps")) {
        (Some(p), Some(e)) if e != 0.0 => Some(p / e),
        _ => None,
    });
    let ps = v("priceToSales").or_else(|| ratio(market_cap, revenue));
    let pb = v("priceToBook").or_else(|| ratio(market_cap, equity));
    let ev_ebitda = v("evToEbitda").or_else(|| ratio(enterprise_value, ebitda));
    let ev_revenue = v("evToRevenue").or_else(|| ratio(enterprise_value, revenue));
    let fcf_yield = v("fcfYield").or_else(|| ratio(fcf, market_cap));
    let peg = v("peg").or_else(|| {
        let pe = pe?;
        let values: Vec<f64> = periods
            .iter()
            .filter_map(|p| nval(p, "eps"))
            .collect();
        if values.len() < 2 || values[0] <= 0.0 {
            return None;
        }
        let last = *values.last()?;
        let prev = values[values.len() - 2];
        if prev <= 0.0 {
            return None;
        }
        let g = ((last - prev) / prev) * 100.0;
        if g <= 0.0 {
            return None;
        }
        Some(pe / g)
    });
    let payout = v("payoutRatio");
    let rev3 = cagr(
        pget(periods.get(periods.len().saturating_sub(4)), "revenue"),
        revenue,
        3.0,
    );
    let rev5 = cagr(
        pget(periods.get(periods.len().saturating_sub(6)), "revenue"),
        revenue,
        5.0,
    );
    let eps3 = cagr(
        pget(periods.get(periods.len().saturating_sub(4)), "eps"),
        pget(latest, "eps"),
        3.0,
    );
    let fcf3 = cagr(
        pget(periods.get(periods.len().saturating_sub(4)), "freeCashFlow"),
        fcf,
        3.0,
    );
    let src = |provider_key: &str| -> String {
        if v(provider_key).is_some() {
            valuation_source.to_string()
        } else {
            "derived".to_string()
        }
    };
    let mut out = Vec::new();
    push_metric(&mut out, "revenue", "Revenue", revenue, "currency", "higher", latest_yoy(periods, "revenue"), primary, period, updated_at, reference);
    push_metric(&mut out, "grossProfit", "Gross Profit", pget(latest, "grossProfit"), "currency", "higher", latest_yoy(periods, "grossProfit"), primary, period, updated_at, reference);
    push_metric(&mut out, "operatingIncome", "Operating Income", pget(latest, "operatingIncome"), "currency", "higher", latest_yoy(periods, "operatingIncome"), primary, period, updated_at, reference);
    push_metric(&mut out, "ebitda", "EBITDA", ebitda, "currency", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "netIncome", "Net Income", pget(latest, "netIncome"), "currency", "higher", latest_yoy(periods, "netIncome"), primary, period, updated_at, reference);
    push_metric(&mut out, "eps", "EPS (Diluted)", pget(latest, "eps"), "number", "higher", latest_yoy(periods, "eps"), primary, period, updated_at, reference);
    push_metric(&mut out, "operatingCashFlow", "Operating Cash Flow", pget(latest, "operatingCashFlow"), "currency", "higher", latest_yoy(periods, "operatingCashFlow"), primary, period, updated_at, reference);
    push_metric(&mut out, "capex", "Capital Expenditure", pget(latest, "capex"), "currency", "lower", None, primary, period, updated_at, reference);
    push_metric(&mut out, "freeCashFlow", "Free Cash Flow", fcf, "currency", "higher", latest_yoy(periods, "freeCashFlow"), primary, period, updated_at, reference);
    push_metric(&mut out, "grossMargin", "Gross Margin", fraction(pget(latest, "grossMargin")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "operatingMargin", "Operating Margin", fraction(pget(latest, "operatingMargin")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "netMargin", "Net Margin", fraction(pget(latest, "netMargin")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "roe", "ROE", fraction(pget(latest, "roe")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "roa", "ROA", fraction(pget(latest, "roa")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "roic", "ROIC", fraction(pget(latest, "roic")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "debt", "Total Debt", total_debt, "currency", "lower", None, primary, period, updated_at, reference);
    push_metric(&mut out, "cash", "Cash & Equivalents", cash, "currency", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "netDebt", "Net Debt", net_debt, "currency", "lower", None, primary, period, updated_at, reference);
    push_metric(&mut out, "debtToEquity", "Debt / Equity", pget(latest, "debtToEquity"), "ratio", "lower", None, primary, period, updated_at, reference);
    push_metric(&mut out, "currentRatio", "Current Ratio", pget(latest, "currentRatio"), "ratio", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "quickRatio", "Quick Ratio", pget(latest, "quickRatio"), "ratio", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "revenueGrowth", "Revenue Growth (YoY)", fraction(latest_yoy(periods, "revenue")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "epsGrowth", "EPS Growth (YoY)", fraction(latest_yoy(periods, "eps")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "fcfGrowth", "FCF Growth (YoY)", fraction(latest_yoy(periods, "freeCashFlow")), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "revenueCagr3", "Revenue CAGR (3Y)", fraction(rev3), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "revenueCagr5", "Revenue CAGR (5Y)", fraction(rev5), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "epsCagr3", "EPS CAGR (3Y)", fraction(eps3), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "fcfCagr3", "FCF CAGR (3Y)", fraction(fcf3), "percent", "higher", None, primary, period, updated_at, reference);
    push_metric(&mut out, "pe", "P/E", pe, "ratio", "lower", None, &src("trailingPE"), period, updated_at, reference);
    push_metric(&mut out, "forwardPE", "Forward P/E", forward_pe, "ratio", "lower", None, &src("forwardPE"), period, updated_at, reference);
    push_metric(&mut out, "peg", "PEG", peg, "ratio", "lower", None, &src("peg"), period, updated_at, reference);
    push_metric(&mut out, "ps", "P/S", ps, "ratio", "lower", None, &src("priceToSales"), period, updated_at, reference);
    push_metric(&mut out, "pb", "P/B", pb, "ratio", "lower", None, &src("priceToBook"), period, updated_at, reference);
    push_metric(&mut out, "evEbitda", "EV / EBITDA", ev_ebitda, "ratio", "lower", None, &src("evToEbitda"), period, updated_at, reference);
    push_metric(&mut out, "evRevenue", "EV / Revenue", ev_revenue, "ratio", "lower", None, &src("evToRevenue"), period, updated_at, reference);
    push_metric(&mut out, "fcfYield", "FCF Yield", fraction(fcf_yield), "percent", "higher", None, &src("fcfYield"), period, updated_at, reference);
    push_metric(&mut out, "dividendRate", "Dividend / Share", v("dividendRate"), "currency", "higher", None, &src("dividendRate"), period, updated_at, reference);
    push_metric(&mut out, "dividendYield", "Dividend Yield", fraction(v("dividendYield")), "percent", "higher", None, &src("dividendYield"), period, updated_at, reference);
    push_metric(&mut out, "payoutRatio", "Payout Ratio", fraction(payout), "percent", "neutral", None, &src("payoutRatio"), period, updated_at, reference);
    out
}

fn metric_value<'a>(metrics: &'a [Value], key: &str) -> Option<f64> {
    metrics
        .iter()
        .find(|m| m.get("key").and_then(Value::as_str) == Some(key))
        .and_then(|m| m.get("value"))
        .and_then(Value::as_f64)
}

#[allow(clippy::too_many_arguments)]
fn synthesize_insights(
    periods: &[Map<String, Value>],
    latest: Option<&Map<String, Value>>,
    metrics: &[Value],
    net_debt: Option<f64>,
    ebitda: Option<f64>,
    fcf: Option<f64>,
    market_cap: Option<f64>,
    cash: Option<f64>,
) -> Vec<Value> {
    let Some(latest) = latest else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let push = |out: &mut Vec<Value>, id: &str, tone: &str, title: String, detail: String, evidence: Vec<&str>| {
        out.push(json!({
            "id": id,
            "tone": tone,
            "title": title,
            "detail": detail,
            "evidence": evidence,
        }));
    };
    if let Some(rev_yoy) = metric_value(metrics, "revenueGrowth") {
        let tone = if rev_yoy >= 0.1 { "positive" } else if rev_yoy < 0.0 { "negative" } else { "neutral" };
        let title = if rev_yoy >= 0.1 {
            format!("Revenue expanding {:.1}% YoY", rev_yoy * 100.0)
        } else if rev_yoy < 0.0 {
            format!("Revenue contracting {:.1}% YoY", rev_yoy * 100.0)
        } else {
            "Revenue roughly flat YoY".into()
        };
        let end = latest.get("endDate").and_then(Value::as_str).unwrap_or("");
        push(&mut out, "revenue-trend", tone, title, format!("Latest reporting period ({end}) revenue {} {:.1}% versus the prior year.", if rev_yoy >= 0.0 { "grew" } else { "fell" }, (rev_yoy * 100.0).abs()), vec!["revenue", "revenueGrowth"]);
    }
    if let Some(rev3) = metric_value(metrics, "revenueCagr3") {
        if periods.len() >= 4 {
            let tone = if rev3 >= 0.08 { "positive" } else if rev3 < 0.0 { "negative" } else { "neutral" };
            push(&mut out, "compounding", tone, format!("3Y revenue CAGR {:.1}%", rev3 * 100.0), if rev3 >= 0.08 { "Revenue has compounded at a healthy rate across the last three fiscal years.".into() } else if rev3 < 0.0 { "Revenue has declined on a 3-year compounded basis.".into() } else { "Revenue growth has been modest over three years.".into() }, vec!["revenueCagr3", "revenue"]);
        }
    }
    if let Some(margin) = metric_value(metrics, "netMargin") {
        let tone = if margin >= 0.15 { "positive" } else if margin < 0.0 { "negative" } else { "neutral" };
        push(&mut out, "net-margin", tone, format!("Net margin {:.1}%", margin * 100.0), if margin < 0.0 { "The company is unprofitable on a net basis in the latest period.".into() } else { format!("The company converts {:.1}% of revenue into net income.", margin * 100.0) }, vec!["netMargin", "netIncome"]);
    }
    if let Some(roic) = metric_value(metrics, "roic") {
        let tone = if roic >= 0.1 { "positive" } else if roic < 0.0 { "negative" } else { "warning" };
        push(&mut out, "roic", tone, format!("ROIC {:.1}%", roic * 100.0), if roic < 0.0 { "Operating profit is negative relative to invested capital - value is being destroyed.".into() } else if roic < 0.1 { "Return on invested capital is below a typical 10% hurdle; check competitive position.".into() } else { "Return on invested capital is above a typical 10% hurdle.".into() }, vec!["roic", "operatingIncome"]);
    }
    let net_debt_to_ebitda = match (net_debt, ebitda) {
        (Some(nd), Some(e)) if e > 0.0 => Some(nd / e),
        _ => None,
    };
    if let Some(v) = net_debt_to_ebitda {
        let tone = if v <= 2.0 { "positive" } else if v <= 4.0 { "warning" } else { "negative" };
        push(&mut out, "leverage", tone, format!("Net debt {:.1}x EBITDA", v), if v <= 2.0 { "Leverage is conservative relative to earnings power.".into() } else if v <= 4.0 { "Leverage is moderate - monitor refinancing risk if rates rise.".into() } else { "Leverage is elevated; net debt exceeds four years of EBITDA.".into() }, vec!["netDebt", "ebitda"]);
    } else if let Some(de) = metric_value(metrics, "debtToEquity") {
        let tone = if de <= 1.0 { "positive" } else if de <= 2.0 { "warning" } else { "negative" };
        push(&mut out, "leverage", tone, format!("Debt / Equity {:.2}", de), if de > 2.0 { "Debt materially exceeds shareholders' equity - balance-sheet risk.".into() } else { "Debt is within a moderate range relative to equity.".into() }, vec!["debtToEquity", "debt"]);
    }
    let interest_cover = match (pget(Some(latest), "operatingIncome"), pget(Some(latest), "interestExpense")) {
        (Some(oi), Some(ie)) if ie != 0.0 => Some((oi / ie).abs()),
        _ => None,
    };
    if let Some(v) = interest_cover {
        let tone = if v >= 6.0 { "positive" } else if v >= 2.0 { "warning" } else { "negative" };
        push(&mut out, "interest-cover", tone, format!("Interest cover {:.1}x", v), if v < 2.0 { "Operating income barely covers interest expense - earnings are sensitive to rates.".into() } else { "Operating income comfortably covers interest expense.".into() }, vec!["operatingIncome", "interestExpense"]);
    }
    if let (Some(fcf), Some(mc)) = (fcf, market_cap) {
        if mc > 0.0 {
            let y = (fcf / mc) * 100.0;
            let tone = if y >= 4.0 { "positive" } else if y < 0.0 { "negative" } else { "neutral" };
            push(&mut out, "fcf-yield", tone, format!("FCF yield {:.1}%", y), if fcf < 0.0 { "Free cash flow is negative - the business is consuming cash after capital spending.".into() } else { "Free cash flow provides a positive yield against the current market value.".into() }, vec!["freeCashFlow", "fcfYield"]);
        }
    }
    if let (Some(fcf), Some(cash)) = (fcf, cash) {
        if fcf < 0.0 && fcf != 0.0 {
            let runway = (cash / fcf).abs();
            if runway < 5.0 {
                push(&mut out, "cash-runway", "warning", format!("Cash runway ~{:.1} years", runway), "Free cash flow is negative; cash covers less than five years at the current burn.".into(), vec!["freeCashFlow", "cash"]);
            }
        }
    }
    out
}

/* ------------------------------------------------------------ yahoo provider */

fn officer_rows(raw: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(arr) = raw.as_array() {
        for row in arr {
            let Some(obj) = row.as_object() else { continue };
            let Some(name) = sval(obj, "name") else { continue };
            let Some(title) = sval(obj, "title") else { continue };
            out.push(json!({
                "name": name,
                "title": title,
                "age": opt_num_json(nval(obj, "age")),
                "yearBorn": opt_num_json(nval(obj, "yearBorn")),
                "totalPay": opt_num_json(nval(obj, "totalPay")),
                "source": "yahoo",
            }));
            if out.len() >= 12 {
                break;
            }
        }
    }
    out
}

fn parse_yahoo_snapshot(symbol: &str, market: &str, data: &Value) -> Option<Value> {
    let obj = data.as_object()?;
    let periods_raw = obj.get("periods").cloned().unwrap_or(Value::Null);
    let periods = normalize_bridge_periods(&periods_raw);
    let info = obj.get("info").and_then(Value::as_object).cloned().unwrap_or_default();
    if periods.is_empty() && info.is_empty() {
        return None;
    }
    let currency = obj
        .get("currency")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| sval_any(&info, &["financialCurrency", "currency"]));
    let company = json!({
        "name": sval_any(&info, &["longName", "shortName"]),
        "sector": sval(&info, "sector"),
        "industry": sval(&info, "industry"),
        "country": sval(&info, "country"),
        "website": sval(&info, "website"),
        "description": sval(&info, "longBusinessSummary"),
        "employees": opt_num_json(nval(&info, "fullTimeEmployees")),
        "exchange": sval_any(&info, &["fullExchangeName", "exchange"]),
        "leadership": officer_rows(obj.get("officers").unwrap_or(&Value::Null)),
    });

    let mut valuation = Map::new();
    let val_keys: [(&str, Vec<&str>); 13] = [
        ("trailingPE", vec!["trailingPE"]),
        ("forwardPE", vec!["forwardPE"]),
        ("peg", vec!["pegRatio", "trailingPegRatio"]),
        ("priceToSales", vec!["priceToSalesTrailing12Months"]),
        ("priceToBook", vec!["priceToBook"]),
        ("evToEbitda", vec!["enterpriseToEbitda"]),
        ("evToRevenue", vec!["enterpriseToRevenue"]),
        ("fcfYield", vec![]),
        ("dividendYield", vec!["trailingAnnualDividendYield"]),
        ("dividendRate", vec!["dividendRate", "trailingAnnualDividendRate"]),
        ("payoutRatio", vec!["payoutRatio"]),
        ("trailingEps", vec!["epsTrailingTwelveMonths", "trailingEps"]),
        ("forwardEps", vec!["epsForward", "forwardEps"]),
    ];
    let mut any_valuation = false;
    for (key, sources) in val_keys {
        let val = nval_any(&info, &sources);
        if val.is_some() {
            any_valuation = true;
        }
        valuation.insert(key.to_string(), opt_num_json(val));
    }
    let valuation_source = if any_valuation { "yahoo" } else { "derived" };

    let quote_vals = [
        ("price", nval(&info, "currentPrice")),
        ("previousClose", nval(&info, "previousClose")),
        ("marketCap", nval(&info, "marketCap")),
        ("enterpriseValue", nval(&info, "enterpriseValue")),
        ("sharesOutstanding", nval(&info, "sharesOutstanding")),
        ("beta", nval(&info, "beta")),
        ("fiftyTwoWeekHigh", None),
        ("fiftyTwoWeekLow", None),
    ];
    let any_quote = quote_vals.iter().any(|(_, v)| v.is_some());
    let quote = if any_quote {
        let mut q = Map::new();
        for (k, v) in quote_vals {
            q.insert(k.to_string(), opt_num_json(v));
        }
        q.insert("source".into(), json!("yahoo"));
        q.insert("updatedAt".into(), Value::Null);
        Some(q)
    } else {
        None
    };

    let own_vals = [
        ("institutionalPercent", nval(&info, "heldPercentInstitutions")),
        ("insiderPercent", nval(&info, "heldPercentInsiders")),
        ("shortPercentOfFloat", nval(&info, "shortPercentOfFloat")),
        ("sharesShort", nval(&info, "sharesShort")),
        ("floatShares", nval(&info, "floatShares")),
    ];
    let any_own = own_vals.iter().any(|(_, v)| v.is_some());
    let ownership = if any_own {
        let mut o = Map::new();
        for (k, v) in own_vals {
            o.insert(k.to_string(), opt_num_json(v));
        }
        o.insert("source".into(), json!("yahoo"));
        Some(o)
    } else {
        None
    };

    let mut earnings_history: Vec<Value> = Vec::new();
    if let Some(arr) = obj
        .get("earnings")
        .and_then(|e| e.get("history"))
        .and_then(Value::as_array)
    {
        for row in arr {
            if let Some(r) = row.as_object() {
                if let Some(date) = sval(r, "date") {
                    earnings_history.push(json!({
                        "date": date,
                        "actual": opt_num_json(nval(r, "actual")),
                        "estimate": opt_num_json(nval(r, "estimate")),
                    }));
                }
            }
        }
    }
    let mut timeline: Vec<Value> = Vec::new();
    if let Some(last_fiscal) = nval(&info, "lastFiscalYearEnd") {
        if last_fiscal > 0.0 {
            let date: String = iso_from_ms((last_fiscal * 1000.0) as i64).chars().take(10).collect();
            timeline.push(json!({"date": date, "label": "Fiscal year end (Yahoo)"}));
        }
    }

    let retrieved_at = iso_from_ms(now_ms());
    let reference = timeline
        .iter()
        .find(|t| t.get("url").and_then(Value::as_str).is_some())
        .cloned();
    let latest = latest_reporting_period(&periods);
    let growth = build_growth(&periods);
    let metrics = build_metrics(
        &periods,
        latest,
        quote.as_ref(),
        &valuation,
        valuation_source,
        "yahoo",
        &retrieved_at,
        reference.as_ref(),
    );
    let latest_ref = latest;
    let q = |k: &str| quote.as_ref().and_then(|m| nval(m, k));
    let shares = q("sharesOutstanding").or_else(|| pget(latest_ref, "sharesOutstanding"));
    let market_cap = q("marketCap").or_else(|| match (q("price"), shares) {
        (Some(price), Some(sh)) => Some(price * sh),
        _ => None,
    });
    let total_debt = pget(latest_ref, "totalDebt");
    let cash = pget(latest_ref, "cash");
    let net_debt = pget(latest_ref, "netDebt").or_else(|| match (total_debt, cash) {
        (Some(d), Some(c)) => Some(d - c),
        _ => None,
    });
    let insights = synthesize_insights(
        &periods,
        latest_ref,
        &metrics,
        net_debt,
        pget(latest_ref, "ebitda"),
        pget(latest_ref, "freeCashFlow"),
        market_cap,
        cash,
    );
    let fiscal_year_end = latest_ref
        .and_then(|p| p.get("endDate").and_then(Value::as_str))
        .map(|s| json!(s))
        .unwrap_or(Value::Null);

    Some(json!({
        "symbol": symbol,
        "market": market,
        "currency": currency,
        "company": company,
        "primarySource": "yahoo",
        "contributors": ["yahoo"],
        "provenance": "LIVE",
        "retrievedAt": retrieved_at,
        "fiscalYearEnd": fiscal_year_end,
        "periods": periods,
        "growth": growth,
        "quote": quote,
        "metrics": metrics,
        "earnings": {"history": earnings_history, "estimates": []},
        "ownership": ownership,
        "insights": insights,
        "timeline": timeline,
    }))
}

/* ------------------------------------------------------------ cache + route */

async fn read_cache(pool: &sqlx::SqlitePool, symbol: &str, market: &str) -> Option<(Value, String)> {
    let row = sqlx::query("SELECT payload, fetchedAt FROM FundamentalsCache WHERE symbol = ?1 AND market = ?2 LIMIT 1")
        .bind(symbol)
        .bind(market)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()?;
    let payload: String = row.try_get("payload").ok()?;
    let fetched_at: String = row.try_get("fetchedAt").unwrap_or_default();
    let mut value: Value = serde_json::from_str(&payload).ok()?;
    if let Some(obj) = value.as_object_mut() {
        obj.insert("provenance".into(), json!("CACHED"));
        obj.insert("retrievedAt".into(), json!(iso_z(&fetched_at)));
    }
    Some((value, fetched_at))
}

async fn write_cache(pool: &sqlx::SqlitePool, symbol: &str, market: &str, snapshot: &Value) {
    let payload = snapshot.to_string();
    let fetched_at = snapshot
        .get("retrievedAt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let primary = snapshot
        .get("primarySource")
        .and_then(Value::as_str)
        .unwrap_or("derived")
        .to_string();
    let now = iso_from_ms(now_ms());
    let sql = "INSERT INTO FundamentalsCache (id, symbol, market, primarySource, payload, fetchedAt, updatedAt) \
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) \
               ON CONFLICT(symbol, market) DO UPDATE SET primarySource = excluded.primarySource, \
               payload = excluded.payload, fetchedAt = excluded.fetchedAt, updatedAt = excluded.updatedAt";
    let _ = sqlx::query(sql)
        .bind(new_id("fc"))
        .bind(symbol)
        .bind(market)
        .bind(&primary)
        .bind(&payload)
        .bind(&fetched_at)
        .execute(pool)
        .await;
    let _ = now;
}

async fn fetch_fundamentals(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    market: &str,
    force: bool,
) -> Result<Option<Value>, String> {
    if !force {
        if let Some((snapshot, _)) = read_cache(pool, symbol, market).await {
            return Ok(Some(snapshot));
        }
    }
    let ticker = yahoo_symbol(symbol, market);
    let bridge = run_yfinance_fundamentals(&ticker).await;
    if let Some(data) = bridge {
        if let Some(snapshot) = parse_yahoo_snapshot(symbol, market, &data) {
            write_cache(pool, symbol, market, &snapshot).await;
            return Ok(Some(snapshot));
        }
    }
    if let Some((snapshot, _)) = read_cache(pool, symbol, market).await {
        return Ok(Some(snapshot));
    }
    Ok(None)
}

async fn get_fundamentals(
    State(state): State<FundamentalsState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let symbol = query
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let market = query
        .get("market")
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "US".to_string());
    let force = query.get("refresh").map(|s| s.as_str()) == Some("1");
    if symbol.is_empty() {
        return Json(json!({
            "available": false,
            "symbol": Value::Null,
            "market": market,
            "reason": "A symbol is required.",
        }))
        .into_response();
    }
    let rate_key = format!("fundamentals:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 40, std::time::Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "available": false,
                "symbol": symbol,
                "market": market,
                "reason": "Too many requests - slow down.",
            })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    match fetch_fundamentals(state.db.pool(), &symbol, &market, force).await {
        Ok(Some(snapshot)) => {
            let mut obj = Map::new();
            obj.insert("available".into(), json!(true));
            if let Some(fields) = snapshot.as_object() {
                for (k, v) in fields {
                    obj.insert(k.clone(), v.clone());
                }
            }
            Json(Value::Object(obj)).into_response()
        }
        Ok(None) => Json(json!({
            "available": false,
            "symbol": symbol,
            "market": market,
            "reason": "No fundamentals provider returned data for this symbol.",
        }))
        .into_response(),
        Err(_) => Json(json!({
            "available": false,
            "symbol": symbol,
            "market": market,
            "reason": "Fundamentals fetch failed.",
        }))
        .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn period_obj() -> Map<String, Value> {
        let mut p = Map::new();
        p.insert("endDate".into(), json!("2024-12-31"));
        p
    }

    #[test]
    fn cagr_and_ratio_derivation_match_contracts() {
        assert!((cagr(Some(100.0), Some(121.0), 2.0).unwrap() - 0.1).abs() < 1e-6);
        assert_eq!(cagr(Some(0.0), Some(100.0), 2.0), None);
        assert_eq!(cagr(Some(-5.0), Some(100.0), 2.0), None);
        assert_eq!(cagr(Some(100.0), Some(200.0), 0.0), None);
        let mut p = period_obj();
        p.insert("revenue".into(), json!(1000));
        p.insert("grossProfit".into(), json!(400));
        p.insert("operatingIncome".into(), json!(200));
        p.insert("netIncome".into(), json!(100));
        p.insert("totalAssets".into(), json!(2000));
        p.insert("totalEquity".into(), json!(500));
        p.insert("totalDebt".into(), json!(500));
        p.insert("currentAssets".into(), json!(300));
        p.insert("currentLiabilities".into(), json!(150));
        p.insert("inventory".into(), json!(50));
        let derived = derive_period_ratios(p);
        assert!((nval(&derived, "grossMargin").unwrap() - 0.4).abs() < 1e-9);
        assert!((nval(&derived, "operatingMargin").unwrap() - 0.2).abs() < 1e-9);
        assert!((nval(&derived, "netMargin").unwrap() - 0.1).abs() < 1e-9);
        assert!((nval(&derived, "roe").unwrap() - 0.2).abs() < 1e-9);
        assert!((nval(&derived, "roa").unwrap() - 0.05).abs() < 1e-9);
        assert!((nval(&derived, "roic").unwrap() - 0.2).abs() < 1e-9);
        assert!((nval(&derived, "debtToEquity").unwrap() - 1.0).abs() < 1e-9);
        assert!((nval(&derived, "currentRatio").unwrap() - 2.0).abs() < 1e-9);
        assert!((nval(&derived, "quickRatio").unwrap() - 250.0 / 150.0).abs() < 1e-9);
        assert_eq!(nval(&derived, "fiscalYear").unwrap(), 2024.0);
    }

    #[test]
    fn yahoo_bridge_snapshot_normalizes_and_flags_insights() {
        let bridge = json!({
            "currency": "USD",
            "info": {
                "longName": "Apple Inc.",
                "sector": "Technology",
                "trailingPE": 30,
                "trailingAnnualDividendYield": 0.005,
                "heldPercentInstitutions": 0.66,
                "currentPrice": 200,
                "marketCap": 3e12
            },
            "periods": [
                {"endDate": "2024-09-30", "revenue": 4e11, "grossProfit": 1.8e11, "netIncome": 1e11, "eps": 6.5}
            ],
            "earnings": {"history": [{"date": "2025-03-31", "actual": 1.1, "estimate": 1.0}]},
            "officers": [
                {"name": "Jane Doe", "title": "Chief Executive Officer", "age": 54, "totalPay": 12000000},
                {"name": "  ", "title": "Chief Financial Officer"},
                {"name": "No Title"}
            ]
        });
        let snap = parse_yahoo_snapshot("AAPL", "US", &bridge).unwrap();
        assert_eq!(snap["symbol"], "AAPL");
        assert_eq!(snap["currency"], "USD");
        assert_eq!(snap["company"]["name"], "Apple Inc.");
        assert_eq!(snap["company"]["leadership"].as_array().unwrap().len(), 1);
        assert_eq!(snap["company"]["leadership"][0]["name"], "Jane Doe");
        assert_eq!(snap["periods"].as_array().unwrap().len(), 1);
        assert_eq!(snap["periods"][0]["fiscalYear"], 2024);
        assert!((snap["periods"][0]["grossMargin"].as_f64().unwrap() - 0.45).abs() < 1e-9);
        let metrics = snap["metrics"].as_array().unwrap();
        let pe = metrics.iter().find(|m| m["key"] == "pe").unwrap();
        assert_eq!(pe["value"], 30);
        assert_eq!(pe["source"], "yahoo");
        let dy = metrics.iter().find(|m| m["key"] == "dividendYield").unwrap();
        assert_eq!(dy["value"], 0.005);
        assert_eq!(snap["ownership"]["institutionalPercent"], 0.66);
        assert_eq!(snap["insights"].as_array().unwrap().is_empty(), false);
        assert_eq!(parse_yahoo_snapshot("X", "US", &json!({"periods": [], "info": {}})), None);

        // Negative-margin + elevated-leverage insight mirror.
        let loss = json!({
            "info": {"longName": "Loss Co"},
            "periods": [
                {"endDate": "2023-12-31", "revenue": 1000},
                {"endDate": "2024-12-31", "revenue": 800, "netIncome": -100, "totalEquity": 100, "totalDebt": 900, "ebitda": 100, "netDebt": 800}
            ]
        });
        let snap = parse_yahoo_snapshot("X", "US", &loss).unwrap();
        let ids: Vec<&str> = snap["insights"].as_array().unwrap().iter().filter_map(|i| i["id"].as_str()).collect();
        assert!(ids.contains(&"leverage"));
        assert!(ids.contains(&"net-margin"));
        let rev = snap["metrics"].as_array().unwrap().iter().find(|m| m["key"] == "revenueGrowth").unwrap();
        assert!((rev["value"].as_f64().unwrap() + 0.2).abs() < 1e-9);
    }

    #[tokio::test]
    async fn route_serves_cached_snapshot_and_validates_symbol() {
        let path = std::env::temp_dir().join(format!(
            "be-fundamentals-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = be_db::JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE FundamentalsCache (id TEXT PRIMARY KEY, symbol TEXT, market TEXT, primarySource TEXT, payload TEXT, fetchedAt TEXT, updatedAt TEXT, UNIQUE(symbol, market))")
            .execute(db.pool())
            .await
            .unwrap();
        let snapshot = parse_yahoo_snapshot(
            "AAPL",
            "US",
            &json!({"currency": "USD", "info": {"longName": "Apple Inc.", "trailingPE": 30}, "periods": [{"endDate": "2024-09-30", "revenue": 4e11, "eps": 6.5}]}),
        )
        .unwrap();
        sqlx::query("INSERT INTO FundamentalsCache (id, symbol, market, primarySource, payload, fetchedAt, updatedAt) VALUES ('c1','AAPL','US','yahoo',?1,'2026-12-21T10:00:00.000+00:00','2026-12-21T10:00:00.000+00:00')")
            .bind(snapshot.to_string())
            .execute(db.pool())
            .await
            .unwrap();
        let app = build_fundamentals_router(db.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let body: Value = reqwest::get(format!("{base}/api/fundamentals?symbol=AAPL&market=US"))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["available"], true);
        assert_eq!(body["symbol"], "AAPL");
        assert_eq!(body["provenance"], "CACHED");
        assert_eq!(body["retrievedAt"], "2026-12-21T10:00:00.000Z");
        assert_eq!(body["company"]["name"], "Apple Inc.");
        let missing = reqwest::get(format!("{base}/api/fundamentals"))
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::OK);
        let missing_body: Value = missing.json().await.unwrap();
        assert_eq!(missing_body["available"], false);
        assert_eq!(missing_body["symbol"], Value::Null);
        assert_eq!(missing_body["reason"], "A symbol is required.");
        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
