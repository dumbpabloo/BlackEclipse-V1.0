//! Native `GET /api/stocks/{symbol}/intelligence` - stock-detail charts
//! (price trend, drawdown, relative performance, historical P/E and earnings
//! surprise) derived from real daily closes and reported fundamentals.
//!
//! Mirrors `src/app/api/stocks/[symbol]/intelligence/route.ts` and
//! `src/lib/stock-intelligence/charts.ts`. Fundamentals come from the JDDS
//! `FundamentalsCache` snapshot (the shared fundamentals service cache) with a
//! direct Yahoo yfinance bridge fallback; when neither is available the route
//! reports fundamentals as unavailable instead of inventing values.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::journal_broker_preview::{check_rate, client_key};
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::safe_http::safe_get;
use crate::yahoo_bridge::{app_root, python_candidates, yahoo_symbol};
use crate::yahoo_chart::{fetch_yahoo_chart_series, yahoo_chart_candidates};

const CACHE_TTL_MS: u64 = 5 * 60 * 1000;
const DAY_MS: f64 = 86_400_000.0;
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

#[derive(Clone)]
struct IntelligenceState {
    db: JddsDb,
}

pub fn build_stock_intelligence_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/stocks/{symbol}/intelligence", get(get_intelligence))
        .with_state(IntelligenceState { db })
}

/* ------------------------------------------------------------ primitives */

#[derive(Clone, Debug)]
struct PriceClosePoint {
    date: String,
    close: f64,
}

#[derive(Clone, Debug)]
struct EarningsEntry {
    date: String,
    actual: Option<f64>,
    estimate: Option<f64>,
}

#[derive(Clone, Debug)]
struct PeriodPoint {
    end_date: String,
    eps: Option<f64>,
}

#[derive(Clone, Debug)]
struct FundSubset {
    primary_source: String,
    currency: Option<String>,
    periods: Vec<PeriodPoint>,
    earnings: Vec<EarningsEntry>,
}

#[derive(Clone, Debug)]
struct Benchmark {
    symbol: String,
    label: String,
}

#[derive(Clone, Debug)]
struct SourceRef {
    id: String,
    label: String,
    tier: String,
    as_of: Option<String>,
}

impl SourceRef {
    fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("id".into(), json!(self.id));
        obj.insert("label".into(), json!(self.label));
        obj.insert("tier".into(), json!(self.tier));
        if let Some(as_of) = &self.as_of {
            obj.insert("asOf".into(), json!(as_of));
        }
        Value::Object(obj)
    }
}

fn js_number(v: f64) -> Value {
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

fn js_round(value: f64, digits: i32) -> f64 {
    let factor = 10f64.powi(digits);
    let shifted = value * factor;
    if !shifted.is_finite() {
        return f64::NAN;
    }
    // JS Math.round: half-up toward +infinity (not Rust's half-away-from-zero).
    (shifted + 0.5).floor() / factor
}

fn round_js(value: f64, digits: i32) -> Value {
    js_number(js_round(value, digits))
}

fn provenance(state: &str, sources: &[SourceRef]) -> Value {
    json!({
        "state": state,
        "sources": sources.iter().map(SourceRef::to_json).collect::<Vec<_>>(),
    })
}

fn unavailable_chart(
    id: &str,
    title: &str,
    subtitle: &str,
    unit: &str,
    reason: &str,
    sources: &[SourceRef],
) -> Value {
    json!({
        "id": id,
        "title": title,
        "subtitle": subtitle,
        "unit": unit,
        "state": "UNAVAILABLE",
        "labels": [],
        "series": [],
        "provenance": provenance("UNAVAILABLE", sources),
        "reason": reason,
    })
}

fn finite_bars(bars: &[PriceClosePoint]) -> Vec<PriceClosePoint> {
    let mut out: Vec<PriceClosePoint> = bars
        .iter()
        .filter(|b| !b.date.is_empty() && b.close.is_finite() && b.close > 0.0)
        .cloned()
        .collect();
    out.sort_by(|a, b| a.date.cmp(&b.date));
    out
}

fn downsample<T: Clone>(rows: &[T], max_points: usize) -> Vec<T> {
    if rows.len() <= max_points || max_points <= 1 {
        return rows.to_vec();
    }
    let step = (rows.len() - 1) as f64 / (max_points - 1) as f64;
    let mut out = Vec::with_capacity(max_points);
    for i in 0..max_points {
        let index = js_round(i as f64 * step, 0) as usize;
        if let Some(row) = rows.get(index.min(rows.len() - 1)) {
            out.push(row.clone());
        }
    }
    out
}

fn price_source(ref_: Option<&SourceRef>, fallback_id: &str, fallback_label: &str) -> SourceRef {
    ref_.cloned().unwrap_or_else(|| SourceRef {
        id: fallback_id.to_string(),
        label: fallback_label.to_string(),
        tier: "provider".to_string(),
        as_of: None,
    })
}

/* ------------------------------------------------------------ chart builders */

fn build_price_trend(
    bars: &[PriceClosePoint],
    source: &SourceRef,
    symbol: &str,
    currency: Option<&str>,
) -> Value {
    let all = finite_bars(bars);
    let prices: Vec<PriceClosePoint> = if all.len() > 260 {
        all[all.len() - 260..].to_vec()
    } else {
        all
    };
    if prices.len() < 2 {
        return unavailable_chart(
            "price-trend",
            "Price trend",
            "1Y daily closes",
            "price",
            "Daily price history is unavailable for this symbol.",
            &[source.clone()],
        );
    }
    let points = downsample(&prices, 160);
    let subtitle = match currency {
        Some(c) if !c.is_empty() => format!("1Y daily closes · {c}"),
        _ => "1Y daily closes".to_string(),
    };
    json!({
        "id": "price-trend",
        "title": "Price trend",
        "subtitle": subtitle,
        "unit": "price",
        "state": "READY",
        "labels": points.iter().map(|p| p.date.clone()).collect::<Vec<_>>(),
        "series": [{
            "name": symbol,
            "values": points.iter().map(|p| round_js(p.close, 4)).collect::<Vec<_>>(),
        }],
        "provenance": provenance("HISTORICAL", &[source.clone()]),
        "note": "Close price only; splits and dividends are shown as reported by the provider.",
    })
}

fn build_drawdown(bars: &[PriceClosePoint], source: &SourceRef) -> Value {
    let all = finite_bars(bars);
    let prices: Vec<PriceClosePoint> = if all.len() > 260 {
        all[all.len() - 260..].to_vec()
    } else {
        all
    };
    if prices.len() < 2 {
        return unavailable_chart(
            "drawdown",
            "Drawdown",
            "1Y decline from the running high",
            "percent",
            "Daily price history is unavailable for this symbol.",
            &[source.clone()],
        );
    }
    let mut peak = prices[0].close;
    let mut points: Vec<(String, f64)> = Vec::with_capacity(prices.len());
    for bar in &prices {
        if bar.close > peak {
            peak = bar.close;
        }
        let dd = js_round((bar.close / peak - 1.0) * 100.0, 2);
        points.push((bar.date.clone(), dd));
    }
    let sampled = downsample(&points, 160);
    json!({
        "id": "drawdown",
        "title": "Drawdown",
        "subtitle": "1Y decline from the running high",
        "unit": "percent",
        "state": "READY",
        "labels": sampled.iter().map(|(d, _)| d.clone()).collect::<Vec<_>>(),
        "series": [{
            "name": "Drawdown",
            "values": sampled.iter().map(|(_, v)| js_number(*v)).collect::<Vec<_>>(),
        }],
        "provenance": provenance("DERIVED", &[source.clone()]),
        "note": "0% is a new 1Y high; negative values are below that high.",
    })
}

fn build_relative_performance(
    stock_bars: &[PriceClosePoint],
    benchmark_bars: &[PriceClosePoint],
    benchmark: &Benchmark,
    months: i32,
    symbol: &str,
    stock_source: Option<&SourceRef>,
    benchmark_source: Option<&SourceRef>,
) -> Value {
    let stock_ref = price_source(stock_source, "stock-price", &format!("{symbol} daily closes"));
    let bench_ref = price_source(
        benchmark_source,
        "benchmark-price",
        &format!("{} daily closes", benchmark.label),
    );
    let sources = vec![stock_ref, bench_ref];
    let stock = finite_bars(stock_bars);
    let bench = finite_bars(benchmark_bars);
    let title = format!("Relative performance vs {}", benchmark.label);
    let subtitle = format!("{months}M total return, both rebased to 0%");
    if stock.len() < 2 || bench.len() < 2 {
        return unavailable_chart(
            "relative-performance",
            &title,
            &subtitle,
            "percent",
            "Daily price history is not available for both the stock and its benchmark.",
            &sources,
        );
    }
    let bench_by_date: HashMap<String, f64> =
        bench.iter().map(|b| (b.date.clone(), b.close)).collect();
    let latest = stock[stock.len() - 1].date.clone();
    let Some(latest_ms) = parse_ms(&latest) else {
        return unavailable_chart(
            "relative-performance",
            &title,
            &subtitle,
            "percent",
            "Daily price history is not available for both the stock and its benchmark.",
            &sources,
        );
    };
    let cutoff_ms = latest_ms as f64 - months as f64 * 30.44 * DAY_MS;
    let mut common: Vec<(String, f64, f64)> = Vec::new();
    for bar in &stock {
        let Some(ms) = parse_ms(&bar.date) else {
            continue;
        };
        if (ms as f64) >= cutoff_ms {
            if let Some(b) = bench_by_date.get(&bar.date) {
                common.push((bar.date.clone(), bar.close, *b));
            }
        }
    }
    if common.len() < 8 {
        return unavailable_chart(
            "relative-performance",
            &title,
            &subtitle,
            "percent",
            "Too few overlapping trading days to compare the stock with its benchmark.",
            &sources,
        );
    }
    let points = downsample(&common, 90);
    let stock_base = points[0].1;
    let bench_base = points[0].2;
    json!({
        "id": "relative-performance",
        "title": title,
        "subtitle": subtitle,
        "unit": "percent",
        "state": "READY",
        "labels": points.iter().map(|p| p.0.clone()).collect::<Vec<_>>(),
        "series": [
            {
                "name": symbol,
                "values": points.iter().map(|p| round_js((p.1 / stock_base - 1.0) * 100.0, 2)).collect::<Vec<_>>(),
            },
            {
                "name": benchmark.label,
                "values": points.iter().map(|p| round_js((p.2 / bench_base - 1.0) * 100.0, 2)).collect::<Vec<_>>(),
            }
        ],
        "provenance": provenance("HISTORICAL", &sources),
        "note": "Total return from daily closes; no dividends or fees are included.",
    })
}

fn nearest_close_on_or_before(bars: &[PriceClosePoint], end_date: &str, max_gap_days: f64) -> Option<f64> {
    let end_ms = parse_ms(end_date)?;
    for bar in bars.iter().rev() {
        if bar.date.as_str() > end_date {
            continue;
        }
        let Some(bar_ms) = parse_ms(&bar.date) else {
            continue;
        };
        let gap = (end_ms - bar_ms) as f64 / DAY_MS;
        if gap.is_finite() && gap >= 0.0 && gap <= max_gap_days {
            return Some(bar.close);
        }
        if gap > max_gap_days {
            return None;
        }
    }
    None
}

fn build_valuation_band(
    periods: &[PeriodPoint],
    bars: &[PriceClosePoint],
    source_label: &str,
    source_tier: &str,
    price_ref: Option<&SourceRef>,
) -> Value {
    let sources = vec![
        SourceRef {
            id: "fundamentals".into(),
            label: source_label.to_string(),
            tier: source_tier.to_string(),
            as_of: None,
        },
        price_source(price_ref, "price-history", "Daily price closes"),
    ];
    let prices = finite_bars(bars);
    let mut points: Vec<(String, f64)> = Vec::new();
    for period in periods {
        let Some(eps) = period.eps.filter(|v| v.is_finite() && *v > 0.0) else {
            continue;
        };
        let Some(close) = nearest_close_on_or_before(&prices, &period.end_date, 45.0) else {
            continue;
        };
        let pe = close / eps;
        if !pe.is_finite() || pe <= 0.0 || pe > 500.0 {
            continue;
        }
        points.push((period.end_date.clone(), pe));
    }
    points.sort_by(|a, b| a.0.cmp(&b.0));
    if points.len() < 2 {
        return unavailable_chart(
            "valuation-band",
            "Historical P/E",
            "Price at fiscal year-end · reported EPS",
            "ratio",
            "At least two profitable fiscal years with matching price history are required.",
            &sources,
        );
    }
    json!({
        "id": "valuation-band",
        "title": "Historical P/E",
        "subtitle": "Price at fiscal year-end · reported EPS",
        "unit": "ratio",
        "state": "READY",
        "labels": points.iter().map(|p| p.0.clone()).collect::<Vec<_>>(),
        "series": [{
            "name": "Trailing P/E",
            "values": points.iter().map(|p| round_js(p.1, 2)).collect::<Vec<_>>(),
        }],
        "provenance": provenance("DERIVED", &sources),
        "note": "Loss-making years are excluded. This is a historical multiple, not a forecast.",
    })
}

fn build_earnings_surprise(history: &[EarningsEntry], source_label: &str, source_tier: &str) -> Value {
    let sources = vec![SourceRef {
        id: "earnings-history".into(),
        label: source_label.to_string(),
        tier: source_tier.to_string(),
        as_of: None,
    }];
    let mut points: Vec<(String, f64)> = Vec::new();
    for entry in history {
        let (Some(actual), Some(estimate)) = (entry.actual, entry.estimate) else {
            continue;
        };
        if !actual.is_finite() || !estimate.is_finite() || estimate.abs() <= 0.0 {
            continue;
        }
        let surprise = js_round((actual - estimate) / estimate.abs() * 100.0, 2);
        if surprise.is_finite() {
            points.push((entry.date.clone(), surprise));
        }
    }
    points.sort_by(|a, b| a.0.cmp(&b.0));
    if points.len() > 8 {
        points = points[points.len() - 8..].to_vec();
    }
    if points.is_empty() {
        return unavailable_chart(
            "earnings-surprise",
            "Earnings surprise",
            "Actual EPS vs consensus estimate",
            "percent",
            "No reported actual-versus-estimate pairs are available.",
            &sources,
        );
    }
    json!({
        "id": "earnings-surprise",
        "title": "Earnings surprise",
        "subtitle": "Actual EPS vs consensus estimate",
        "unit": "percent",
        "state": "READY",
        "labels": points.iter().map(|p| p.0.clone()).collect::<Vec<_>>(),
        "series": [{
            "name": "Surprise",
            "values": points.iter().map(|p| js_number(p.1)).collect::<Vec<_>>(),
        }],
        "provenance": provenance("DERIVED", &sources),
        "note": "Positive = reported EPS above consensus. Estimates are provider-reported, not Eclipse forecasts.",
    })
}

/* ------------------------------------------------------------ data fetchers */

struct FetchedBars {
    bars: Vec<PriceClosePoint>,
    source: SourceRef,
}

fn unavailable_source(label: &str) -> SourceRef {
    SourceRef {
        id: "price-history".into(),
        label: label.to_string(),
        tier: "none".into(),
        as_of: None,
    }
}

fn stooq_symbol(symbol: &str, market: &str) -> Option<String> {
    let clean = symbol.trim().to_lowercase();
    if clean.is_empty() || market != "US" {
        return None;
    }
    if clean.starts_with('^') || clean.contains('.') {
        return Some(clean);
    }
    Some(format!("{clean}.us"))
}

fn range_start(range: &str) -> String {
    let days: i64 = match range {
        "5y" => 1827,
        "1y" => 366,
        "6mo" => 183,
        _ => 92,
    };
    let date = iso_from_ms(now_ms() - days * 86_400_000);
    date.chars().take(10).collect::<String>().replace('-', "")
}

fn parse_stooq_csv(csv: &str) -> Vec<PriceClosePoint> {
    let text = csv.trim();
    let mut lines = text.lines();
    let Some(header) = lines.next() else {
        return Vec::new();
    };
    let lower = header.to_lowercase();
    if !lower.contains("date") || !lower.contains("close") {
        return Vec::new();
    }
    let mut out = Vec::new();
    for line in lines {
        let cols: Vec<&str> = line.split(',').collect();
        if cols.len() < 5 {
            continue;
        }
        let Ok(close) = cols[4].trim().parse::<f64>() else {
            continue;
        };
        if !close.is_finite() || close <= 0.0 {
            continue;
        }
        let date = cols[0].trim();
        let valid_date = date.len() == 10
            && date.as_bytes()[4] == b'-'
            && date.as_bytes()[7] == b'-'
            && date.chars().enumerate().all(|(i, c)| {
                if i == 4 || i == 7 {
                    c == '-'
                } else {
                    c.is_ascii_digit()
                }
            });
        if !valid_date {
            continue;
        }
        out.push(PriceClosePoint {
            date: date.to_string(),
            close,
        });
    }
    out.sort_by(|a, b| a.date.cmp(&b.date));
    out
}

async fn fetch_stooq_daily_series(symbol: &str, market: &str, range: &str) -> Vec<PriceClosePoint> {
    let Some(ticker) = stooq_symbol(symbol, market) else {
        return Vec::new();
    };
    let d1 = range_start(range);
    let d2 = iso_from_ms(now_ms())
        .chars()
        .take(10)
        .collect::<String>()
        .replace('-', "");
    let url = format!(
        "https://stooq.com/q/d/l/?s={}&i=d&d1={}&d2={}",
        ticker, d1, d2
    );
    let Ok(res) = safe_get(
        &url,
        12_000,
        4 * 1024 * 1024,
        &[("User-Agent", BROWSER_UA), ("Accept", "text/csv,text/plain,*/*")],
    )
    .await
    else {
        return Vec::new();
    };
    if !(200..300).contains(&res.status) {
        return Vec::new();
    }
    let text = res.text;
    if text.is_empty() || text.chars().take(200).collect::<String>().to_lowercase().contains("exceeded") {
        return Vec::new();
    }
    if text.chars().take(200).collect::<String>().to_lowercase().contains("no data") {
        return Vec::new();
    }
    parse_stooq_csv(&text)
}

async fn fetch_bars(symbol: &str, market: &str, range: &str) -> FetchedBars {
    for ticker in yahoo_chart_candidates(symbol, market) {
        let chart = fetch_yahoo_chart_series(&ticker, range, "1d", None).await;
        if let Some(chart) = chart {
            let mut points: Vec<PriceClosePoint> = Vec::new();
            for bar in &chart.bars {
                let date = bar.get("date").and_then(Value::as_str).unwrap_or("");
                let close = bar.get("close").and_then(Value::as_f64).unwrap_or(0.0);
                if !date.is_empty() && close.is_finite() && close > 0.0 {
                    points.push(PriceClosePoint {
                        date: date.to_string(),
                        close,
                    });
                }
            }
            if points.len() >= 2 {
                let as_of = points.iter().map(|p| p.date.clone()).max();
                return FetchedBars {
                    bars: points,
                    source: SourceRef {
                        id: "yahoo".into(),
                        label: format!("Yahoo Finance · {ticker}"),
                        tier: "provider".into(),
                        as_of,
                    },
                };
            }
        }
    }
    let stooq = fetch_stooq_daily_series(symbol, market, range).await;
    if stooq.len() >= 2 {
        let as_of = stooq.iter().map(|p| p.date.clone()).max();
        return FetchedBars {
            bars: stooq,
            source: SourceRef {
                id: "stooq".into(),
                label: "Stooq daily closes".into(),
                tier: "provider".into(),
                as_of,
            },
        };
    }
    FetchedBars {
        bars: Vec::new(),
        source: unavailable_source("No daily price provider returned a series"),
    }
}

fn parse_fundamental_periods(value: &Value) -> Vec<PeriodPoint> {
    value
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|p| {
                    let end_date = p.get("endDate")?.as_str()?.to_string();
                    if end_date.is_empty() {
                        return None;
                    }
                    let eps = p.get("eps").and_then(Value::as_f64);
                    Some(PeriodPoint { end_date, eps })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_earnings_history(value: &Value) -> Vec<EarningsEntry> {
    value
        .get("history")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|e| {
                    let date = e.get("date")?.as_str()?.to_string();
                    if date.is_empty() {
                        return None;
                    }
                    Some(EarningsEntry {
                        date,
                        actual: e.get("actual").and_then(Value::as_f64),
                        estimate: e.get("estimate").and_then(Value::as_f64),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn fund_subset_from_snapshot(payload: &Value) -> Option<FundSubset> {
    let periods = parse_fundamental_periods(payload.get("periods").unwrap_or(&Value::Null));
    let earnings = parse_earnings_history(payload.get("earnings").unwrap_or(&Value::Null));
    let primary_source = payload
        .get("primarySource")
        .and_then(Value::as_str)
        .unwrap_or("derived")
        .to_string();
    let currency = payload
        .get("currency")
        .and_then(Value::as_str)
        .map(str::to_string);
    Some(FundSubset {
        primary_source,
        currency,
        periods,
        earnings,
    })
}

pub(crate) async fn run_yfinance_fundamentals(ticker: &str) -> Option<Value> {
    let root = app_root();
    let script = root.join("scripts").join("yfinance_fundamentals.py");
    if !script.exists() || ticker.trim().is_empty() {
        return None;
    }
    for candidate in python_candidates(&root) {
        let mut cmd = tokio::process::Command::new(&candidate);
        cmd.arg(&script)
            .arg(ticker)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let fut = cmd.output();
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(45), fut).await else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        if let Ok(value) = serde_json::from_str::<Value>(stdout.trim()) {
            if value.get("error").is_none() {
                return Some(value);
            }
        }
    }
    None
}

async fn load_fundamentals(pool: &sqlx::SqlitePool, symbol: &str, market: &str) -> Option<FundSubset> {
    let row = sqlx::query("SELECT payload FROM FundamentalsCache WHERE symbol = ?1 AND market = ?2 LIMIT 1")
        .bind(symbol)
        .bind(market)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    if let Some(row) = row {
        if let Ok(payload) = row.try_get::<String, _>("payload") {
            if let Ok(value) = serde_json::from_str::<Value>(&payload) {
                if let Some(subset) = fund_subset_from_snapshot(&value) {
                    return Some(subset);
                }
            }
        }
    }
    let ticker = yahoo_symbol(symbol, market);
    let bridge = run_yfinance_fundamentals(&ticker).await?;
    if bridge.get("error").is_some() {
        return None;
    }
    let periods = parse_fundamental_periods(bridge.get("periods").unwrap_or(&Value::Null));
    let earnings = parse_earnings_history(bridge.get("earnings").unwrap_or(&Value::Null));
    let currency = bridge
        .get("currency")
        .and_then(Value::as_str)
        .map(str::to_string);
    let has_info = bridge.get("info").and_then(Value::as_object).map(|m| !m.is_empty()).unwrap_or(false);
    if periods.is_empty() && earnings.is_empty() && !has_info {
        return None;
    }
    Some(FundSubset {
        primary_source: "yahoo".into(),
        currency,
        periods,
        earnings,
    })
}

async fn resolve_market(pool: &sqlx::SqlitePool, symbol: &str, hinted: &str) -> String {
    let rows = sqlx::query(
        "SELECT marketId, securityType FROM Asset WHERE symbol = ?1 AND isActive = 1 LIMIT 40",
    )
    .bind(symbol)
    .fetch_all(pool)
    .await;
    let Ok(rows) = rows else {
        return hinted.to_string();
    };
    if rows.is_empty() {
        return hinted.to_string();
    }
    let mut present: Vec<String> = Vec::new();
    let mut types: HashMap<String, Option<String>> = HashMap::new();
    for row in &rows {
        if let Ok(market) = row.try_get::<String, _>("marketId") {
            if !present.contains(&market) {
                present.push(market.clone());
            }
            let sec = row.try_get::<Option<String>, _>("securityType").ok().flatten();
            let entry = types.entry(market).or_insert(None);
            if entry.is_none() && sec.is_some() {
                *entry = sec;
            }
        }
    }
    if present.iter().any(|m| m == hinted) {
        return hinted.to_string();
    }
    for market in &present {
        if let Some(Some(sec)) = types.get(market) {
            if sec.to_lowercase().contains("stock") {
                return market.clone();
            }
        }
    }
    present.first().cloned().unwrap_or_else(|| hinted.to_string())
}

fn benchmark_for(market: &str) -> Option<Benchmark> {
    if market == "CRYPTO" {
        return Some(Benchmark {
            symbol: "BTC-USD".into(),
            label: "Bitcoin".into(),
        });
    }
    if market == "GLOBAL" {
        return Some(Benchmark {
            symbol: "^GSPC".into(),
            label: "S&P 500".into(),
        });
    }
    crate::index_registry::first_yahoo_index_for_market(market).map(|(symbol, name)| Benchmark {
        symbol,
        label: name,
    })
}

fn fundamentals_source(primary: &str) -> (String, String) {
    if primary == "derived" {
        return ("Derived from reported statements".into(), "derived".into());
    }
    let label = match primary {
        "sec-edgar" => "SEC EDGAR",
        "financialmodelingprep" => "Financial Modeling Prep",
        "yahoo" => "Yahoo Finance",
        "eclipse-filings" => "Eclipse Filings (exchange)",
        other => other,
    };
    let tier = if primary == "sec-edgar" || primary == "eclipse-filings" {
        "filing"
    } else {
        "provider"
    };
    (label.to_string(), tier.to_string())
}

fn assemble_intelligence(
    symbol: &str,
    requested_market: &str,
    market: &str,
    fund: Option<&FundSubset>,
    stock_history: &FetchedBars,
    benchmark: Option<&Benchmark>,
    benchmark_history: Option<&FetchedBars>,
) -> Value {
    let mut warnings: Vec<String> = Vec::new();
    if fund.is_none() {
        warnings.push("Fundamentals are unavailable for this symbol.".into());
    }
    if stock_history.bars.len() < 2 {
        warnings.push("Daily price history is unavailable for this symbol.".into());
    }
    if let Some(bench) = benchmark {
        let bench_len = benchmark_history.map(|h| h.bars.len()).unwrap_or(0);
        if bench_len < 2 {
            warnings.push(format!("Benchmark history is unavailable for {}.", bench.label));
        }
    } else {
        warnings.push(format!("No benchmark is registered for the {market} market."));
    }
    if market != requested_market {
        warnings.push(format!(
            "Listing market resolved from JDdS: {} -> {market}.",
            if requested_market.is_empty() { "unknown" } else { requested_market }
        ));
    }
    let (source_label, source_tier) = match fund {
        Some(f) => fundamentals_source(&f.primary_source),
        None => ("Unavailable".to_string(), "none".to_string()),
    };
    let currency = fund.and_then(|f| f.currency.clone());
    let stock_points: Vec<PriceClosePoint> = stock_history.bars.clone();
    let benchmark_points: Vec<PriceClosePoint> = benchmark_history
        .map(|h| h.bars.clone())
        .unwrap_or_default();

    let price_trend = build_price_trend(
        &stock_points,
        &stock_history.source,
        symbol,
        currency.as_deref(),
    );
    let drawdown = build_drawdown(&stock_points, &stock_history.source);
    let relative = match benchmark {
        Some(bench) => build_relative_performance(
            &stock_points,
            &benchmark_points,
            bench,
            6,
            symbol,
            Some(&stock_history.source),
            benchmark_history.map(|h| &h.source),
        ),
        None => unavailable_chart(
            "relative-performance",
            "Relative performance",
            "6M total return vs the home-market benchmark",
            "percent",
            &format!("No benchmark is registered for the {market} market."),
            &[],
        ),
    };
    let valuation = match fund {
        Some(f) => build_valuation_band(
            &f.periods,
            &stock_points,
            &source_label,
            &source_tier,
            Some(&stock_history.source),
        ),
        None => unavailable_chart(
            "valuation-band",
            "Historical P/E",
            "Price at fiscal year-end · reported EPS",
            "ratio",
            "Fundamentals are unavailable for this symbol.",
            &[],
        ),
    };
    let earnings = match fund {
        Some(f) => build_earnings_surprise(&f.earnings, &source_label, &source_tier),
        None => unavailable_chart(
            "earnings-surprise",
            "Earnings surprise",
            "Actual EPS vs consensus estimate",
            "percent",
            "Fundamentals are unavailable for this symbol.",
            &[],
        ),
    };
    let charts = vec![price_trend, drawdown, relative, valuation, earnings];
    let any_ready = charts
        .iter()
        .any(|c| c.get("state").and_then(Value::as_str) == Some("READY"));
    let available = any_ready || fund.is_some();
    json!({
        "available": available,
        "symbol": symbol,
        "market": market,
        "currency": currency,
        "generatedAt": iso_from_ms(now_ms()),
        "charts": charts,
        "warnings": warnings,
    })
}

async fn build_intelligence(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    requested_market: &str,
) -> Value {
    let market = resolve_market(pool, symbol, requested_market).await;
    let benchmark = benchmark_for(&market);
    let (fund, stock_history, benchmark_history) = tokio::join!(
        load_fundamentals(pool, symbol, &market),
        fetch_bars(symbol, &market, "5y"),
        async {
            match &benchmark {
                Some(bench) => Some(fetch_bars(&bench.symbol, &market, "1y").await),
                None => None,
            }
        }
    );
    assemble_intelligence(
        symbol,
        requested_market,
        &market,
        fund.as_ref(),
        &stock_history,
        benchmark.as_ref(),
        benchmark_history.as_ref(),
    )
}

/* ------------------------------------------------------------ cache + route */

struct CacheEntry {
    at: Instant,
    payload: Value,
}

fn response_cache() -> &'static Mutex<HashMap<String, CacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key_locks() -> &'static Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn get_intelligence(
    State(state): State<IntelligenceState>,
    Path(raw_symbol): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let symbol = raw_symbol.trim().to_uppercase();
    let market = query
        .get("market")
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "US".to_string());
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "reason": "A symbol is required."})),
        )
            .into_response();
    }
    let rate_key = format!("stock-intelligence:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 30, Duration::from_secs(60)) {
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
    let key = format!("{symbol}|{market}");
    if let Ok(cache) = response_cache().lock() {
        if let Some(hit) = cache.get(&key) {
            if hit.at.elapsed().as_millis() < CACHE_TTL_MS as u128 {
                let payload = hit.payload.clone();
                return Json(payload).into_response();
            }
        }
    }
    let lock = {
        let mut map = key_locks().lock().unwrap_or_else(|e| e.into_inner());
        map.entry(key.clone())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().await;
    if let Ok(cache) = response_cache().lock() {
        if let Some(hit) = cache.get(&key) {
            if hit.at.elapsed().as_millis() < CACHE_TTL_MS as u128 {
                let payload = hit.payload.clone();
                return Json(payload).into_response();
            }
        }
    }
    let payload = build_intelligence(state.db.pool(), &symbol, &market).await;
    drop(_guard);
    if let Ok(mut map) = key_locks().lock() {
        if map.get(&key).is_some_and(|lock| std::sync::Arc::strong_count(lock) <= 2) {
            map.remove(&key);
        }
    }
    if let Ok(mut cache) = response_cache().lock() {
        if cache.len() > 200 {
            cache.clear();
        }
        cache.insert(
            key,
            CacheEntry {
                at: Instant::now(),
                payload: payload.clone(),
            },
        );
    }
    Json(payload).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source() -> SourceRef {
        SourceRef {
            id: "yahoo".into(),
            label: "Yahoo Finance".into(),
            tier: "provider".into(),
            as_of: None,
        }
    }

    fn series(start: &str, values: &[f64]) -> Vec<PriceClosePoint> {
        let start_ms = parse_ms(&format!("{start}T00:00:00Z")).unwrap();
        values
            .iter()
            .enumerate()
            .map(|(i, close)| PriceClosePoint {
                date: iso_from_ms(start_ms + i as i64 * 86_400_000)
                    .chars()
                    .take(10)
                    .collect(),
                close: *close,
            })
            .collect()
    }

    fn period(end_date: &str, eps: f64) -> PeriodPoint {
        PeriodPoint {
            end_date: end_date.to_string(),
            eps: Some(eps),
        }
    }

    fn values(chart: &Value, series_index: usize) -> Vec<f64> {
        chart["series"][series_index]["values"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect()
    }

    #[test]
    fn relative_performance_rebases_on_common_dates() {
        let stock = series("2026-01-01", &(0..40).map(|i| 100.0 + i as f64 * 0.5).collect::<Vec<_>>());
        let bench = series("2026-01-01", &(0..40).map(|i| 200.0 + i as f64 * 0.5).collect::<Vec<_>>());
        let chart = build_relative_performance(
            &stock,
            &bench,
            &Benchmark {
                symbol: "^GSPC".into(),
                label: "S&P 500".into(),
            },
            6,
            "TEST",
            None,
            None,
        );
        assert_eq!(chart["state"], "READY");
        assert_eq!(chart["provenance"]["state"], "HISTORICAL");
        assert_eq!(chart["series"][0]["values"][0], 0);
        assert_eq!(chart["series"][1]["values"][0], 0);
        let stock_last = values(&chart, 0).last().copied().unwrap();
        let bench_last = values(&chart, 1).last().copied().unwrap();
        assert!((stock_last - 19.5).abs() < 0.2);
        assert!((bench_last - 9.75).abs() < 0.2);

        let unavailable = build_relative_performance(
            &series("2026-01-01", &[100.0, 101.0, 102.0]),
            &[],
            &Benchmark {
                symbol: "^GSPC".into(),
                label: "S&P 500".into(),
            },
            6,
            "TEST",
            None,
            None,
        );
        assert_eq!(unavailable["state"], "UNAVAILABLE");
        assert!(unavailable["reason"].as_str().unwrap().to_lowercase().contains("not available"));
    }

    #[test]
    fn valuation_band_uses_fiscal_year_end_close_and_excludes_losses() {
        let bars = vec![
            PriceClosePoint {
                date: "2023-12-29".into(),
                close: 150.0,
            },
            PriceClosePoint {
                date: "2024-12-31".into(),
                close: 180.0,
            },
        ];
        let chart = build_valuation_band(
            &[period("2023-12-29", 5.0), period("2024-12-31", 6.0)],
            &bars,
            "SEC EDGAR",
            "filing",
            None,
        );
        assert_eq!(chart["state"], "READY");
        assert_eq!(chart["series"][0]["values"], json!([30, 30]));
        assert_eq!(chart["provenance"]["sources"][0]["tier"], "filing");

        let loss = build_valuation_band(
            &[period("2023-12-31", -1.0), period("2024-12-31", 5.0)],
            &series("2023-12-20", &[100.0, 100.0, 100.0]),
            "SEC EDGAR",
            "filing",
            None,
        );
        assert_eq!(loss["state"], "UNAVAILABLE");
        assert!(loss["reason"].as_str().unwrap().to_lowercase().contains("profitable"));
    }

    #[test]
    fn price_trend_drawdown_and_earnings_surprise_match_contracts() {
        let trend = build_price_trend(
            &series("2026-01-01", &[100.0, 101.0, 103.0]),
            &source(),
            "TEST",
            Some("USD"),
        );
        assert_eq!(trend["state"], "READY");
        assert_eq!(trend["unit"], "price");
        assert_eq!(trend["series"][0]["values"], json!([100, 101, 103]));
        assert_eq!(trend["provenance"]["sources"][0]["tier"], "provider");
        let empty = build_price_trend(&[], &unavailable_source("None"), "TEST", None);
        assert_eq!(empty["state"], "UNAVAILABLE");
        assert!(empty["reason"].as_str().unwrap().to_lowercase().contains("price history"));

        let dd = build_drawdown(
            &series("2026-01-01", &[100.0, 120.0, 90.0, 60.0]),
            &source(),
        );
        assert_eq!(dd["state"], "READY");
        assert_eq!(dd["series"][0]["values"], json!([0, 0, -25, -50]));
        assert_eq!(dd["provenance"]["state"], "DERIVED");

        let history = vec![
            EarningsEntry {
                date: "2025-03-31".into(),
                actual: Some(1.1),
                estimate: Some(1.0),
            },
            EarningsEntry {
                date: "2025-06-30".into(),
                actual: Some(0.9),
                estimate: Some(1.0),
            },
            EarningsEntry {
                date: "2025-09-30".into(),
                actual: None,
                estimate: Some(1.0),
            },
        ];
        let surprise = build_earnings_surprise(&history, "Yahoo Finance", "provider");
        assert_eq!(surprise["state"], "READY");
        assert_eq!(surprise["series"][0]["values"], json!([10, -10]));
        assert_eq!(surprise["provenance"]["state"], "DERIVED");
        let none = build_earnings_surprise(&[], "Yahoo Finance", "provider");
        assert_eq!(none["state"], "UNAVAILABLE");
    }

    #[test]
    fn stooq_csv_parsing_and_assembly_warnings_are_honest() {
        let csv = "Date,Open,High,Low,Close,Volume\n2026-01-02,100,101,99,100.5,10\nbad,1,2,3,4,5\n2026-01-03,101,102,100,102,20\n";
        let bars = parse_stooq_csv(csv);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].date, "2026-01-02");
        assert_eq!(bars[2 - 1].close, 102.0);
        assert_eq!(stooq_symbol("AAPL", "US").as_deref(), Some("aapl.us"));
        assert_eq!(stooq_symbol("AAPL", "PK"), None);

        let stock_history = FetchedBars {
            bars: Vec::new(),
            source: unavailable_source("No daily price provider returned a series"),
        };
        let chart = assemble_intelligence(
            "TEST",
            "PK",
            "PK",
            None,
            &stock_history,
            None,
            None,
        );
        assert_eq!(chart["available"], false);
        assert_eq!(chart["symbol"], "TEST");
        assert_eq!(chart["market"], "PK");
        assert_eq!(chart["currency"], Value::Null);
        let warnings = chart["warnings"].as_array().unwrap();
        assert!(warnings.iter().any(|w| w.as_str().unwrap().contains("Fundamentals are unavailable")));
        assert!(warnings.iter().any(|w| w.as_str().unwrap().contains("Daily price history")));
        assert!(warnings.iter().any(|w| w.as_str().unwrap().contains("No benchmark is registered for the PK")));
        let charts = chart["charts"].as_array().unwrap();
        assert_eq!(charts.len(), 5);
        assert!(charts.iter().all(|c| c["state"] == "UNAVAILABLE"));
    }

    #[tokio::test]
    async fn route_rejects_blank_symbol_before_fetching() {
        let path = std::env::temp_dir().join(format!(
            "be-stock-intel-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = be_db::JddsDb::open(&path, true).await.unwrap();
        let app = build_stock_intelligence_router(db.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let resp = reqwest::get(format!("http://{addr}/api/stocks/%20/intelligence"))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["available"], false);
        assert_eq!(body["reason"], "A symbol is required.");
        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
