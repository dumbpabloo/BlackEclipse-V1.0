//! Alert engine: condition evaluator, data feeds, notifier and poll monitor.
//!
//! Mirrors `src/lib/alerts/{conditionEvaluator,dataFeeds,notifier,alertMonitor}.ts`.
//! Watches are persisted in `PriceAlert`; candle data in `Candles`; fired
//! alerts in `PriceAlertEvent`; channel config in SystemConfig `alert_channels`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};
use tokio::sync::Mutex as AsyncMutex;
use tokio::process::Command;

use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};
use crate::scraper_ops::get_cached_market_scan;
use crate::yahoo_bridge::{app_root, fetch_quotes, python_candidates, run_bridge_timeout, yahoo_symbol};

type SeriesMap = HashMap<String, Vec<f64>>;

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else {
                n.as_f64()
                    .map(format_js_number)
                    .unwrap_or_else(|| "NaN".to_string())
            }
        }
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn format_js_number(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    if value == 0.0 {
        return "0".to_string();
    }
    if value.fract() == 0.0 && value.abs() < 1e21 {
        return format!("{value:.0}");
    }
    format!("{value}")
}

/* ------------------------------------------------------------ condition evaluator */

#[derive(Clone, Debug, Default)]
pub(crate) struct ConditionDetail {
    pub indicator: String,
    pub op: String,
    pub target_value: Option<f64>,
    pub ok: bool,
    pub error: Option<String>,
}

pub(crate) struct EvaluationResult {
    pub triggered: bool,
    pub details: Vec<ConditionDetail>,
    pub has_error: bool,
}

fn canonical_params(params: Option<&Value>) -> String {
    match params {
        Some(Value::Object(map)) => {
            let mut sorted: BTreeMap<&String, &Value> = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k, v);
            }
            let mut out = String::from("{");
            for (idx, (k, v)) in sorted.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).unwrap_or_else(|_| "\"\"".into()));
                out.push(':');
                out.push_str(&serde_json::to_string(v).unwrap_or_else(|_| "null".into()));
            }
            out.push('}');
            out
        }
        _ => String::new(),
    }
}

fn operand_key(indicator: &str, params: Option<&Value>, field: Option<&str>) -> String {
    let p = canonical_params(params);
    match field.filter(|f| !f.is_empty()) {
        Some(field) => format!("{indicator}({p}).{field}"),
        None => format!("{indicator}({p})"),
    }
}

fn sample(series: Option<&Vec<f64>>, offset: i64) -> f64 {
    let Some(series) = series else {
        return f64::NAN;
    };
    if series.is_empty() {
        return f64::NAN;
    }
    let idx = series.len() as i64 - 1 - offset;
    if idx < 0 || idx as usize >= series.len() {
        return f64::NAN;
    }
    series[idx as usize]
}

fn level_touch(lhs: f64, rhs: f64, prev_lhs: f64, prev_rhs: f64) -> bool {
    if !lhs.is_finite() || !rhs.is_finite() {
        return false;
    }
    let tol = (rhs.abs() * 1e-6_f64).max(1e-9_f64);
    if (lhs - rhs).abs() <= tol {
        return true;
    }
    if prev_lhs.is_finite() && prev_rhs.is_finite() {
        let d_prev = prev_lhs - prev_rhs;
        let d_curr = lhs - rhs;
        return (d_prev < 0.0) != (d_curr < 0.0);
    }
    false
}

fn leaf_field<'a>(leaf: &'a Value, key: &str) -> Option<&'a Value> {
    leaf.as_object()?.get(key)
}

fn leaf_f64(leaf: &Value, key: &str) -> Option<f64> {
    leaf_field(leaf, key).and_then(|v| match v {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        _ => None,
    })
}

fn leaf_offset(leaf: &Value, key: &str, default: i64) -> i64 {
    match leaf_f64(leaf, key) {
        Some(v) => v as i64,
        None => default,
    }
}

fn evaluate_leaf(leaf: &Value, window: &SeriesMap) -> ConditionDetail {
    let indicator = leaf_field(leaf, "indicator")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let params = leaf_field(leaf, "params");
    let field = leaf_field(leaf, "field").and_then(Value::as_str);
    let op = leaf_field(leaf, "operator")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let compare_mode = leaf_field(leaf, "compareMode")
        .and_then(Value::as_str)
        .unwrap_or("value");
    let leaf_value = leaf_f64(leaf, "value");
    let leaf_value2 = leaf_f64(leaf, "value2");

    let lhs_key = operand_key(&indicator, params, field);
    let lhs_offset = leaf_offset(leaf, "offset", 0);
    let lhs_series = window.get(&lhs_key);
    let lhs = sample(lhs_series, lhs_offset);
    let prev_lhs = sample(lhs_series, lhs_offset + 1);

    let (rhs, prev_rhs) = if compare_mode == "indicator" {
        if let Some(compare_indicator) = leaf_field(leaf, "compareIndicator").and_then(Value::as_str) {
            let compare_params = leaf_field(leaf, "compareParams");
            let compare_field = leaf_field(leaf, "compareField").and_then(Value::as_str);
            let rhs_key = operand_key(compare_indicator, compare_params, compare_field);
            let rhs_offset = leaf_offset(leaf, "compareOffset", 0);
            let rhs_series = window.get(&rhs_key);
            (
                sample(rhs_series, rhs_offset),
                sample(rhs_series, rhs_offset + 1),
            )
        } else {
            let v = leaf_value.unwrap_or(f64::NAN);
            (v, v)
        }
    } else {
        let v = leaf_value.unwrap_or(f64::NAN);
        (v, v)
    };

    let mut detail = ConditionDetail {
        indicator: indicator.clone(),
        op: op.clone(),
        target_value: if compare_mode == "indicator" {
            None
        } else {
            leaf_value.or(leaf_value2)
        },
        ok: false,
        error: None,
    };

    let unary = op == "rising" || op == "falling";
    if !lhs.is_finite() || (!unary && !rhs.is_finite()) {
        detail.error = Some("non-finite or missing operand (insufficient history?)".into());
        return detail;
    }

    match op.as_str() {
        "rising" => {
            if !prev_lhs.is_finite() {
                detail.error = Some("insufficient history for rising".into());
                return detail;
            }
            detail.ok = lhs > prev_lhs;
        }
        "falling" => {
            if !prev_lhs.is_finite() {
                detail.error = Some("insufficient history for falling".into());
                return detail;
            }
            detail.ok = lhs < prev_lhs;
        }
        ">" => detail.ok = lhs > rhs,
        "<" => detail.ok = lhs < rhs,
        ">=" => detail.ok = lhs >= rhs,
        "<=" => detail.ok = lhs <= rhs,
        "==" => detail.ok = level_touch(lhs, rhs, prev_lhs, prev_rhs),
        "crosses_above" => {
            if !prev_lhs.is_finite() || !prev_rhs.is_finite() {
                detail.error = Some("insufficient history for cross".into());
                return detail;
            }
            detail.ok = prev_lhs <= prev_rhs && lhs > rhs;
        }
        "crosses_below" => {
            if !prev_lhs.is_finite() || !prev_rhs.is_finite() {
                detail.error = Some("insufficient history for cross".into());
                return detail;
            }
            detail.ok = prev_lhs >= prev_rhs && lhs < rhs;
        }
        "between" => {
            let a = leaf_value.unwrap_or(f64::NAN);
            let b = leaf_value2.unwrap_or(f64::NAN);
            let lo = a.min(b);
            let hi = a.max(b);
            if !lo.is_finite() || !hi.is_finite() {
                detail.error = Some("between requires value + value2".into());
                return detail;
            }
            detail.ok = lhs >= lo && lhs <= hi;
            detail.target_value = Some(lo);
        }
        _ => {
            detail.error = Some(format!("unknown operator: {op}"));
        }
    }
    detail
}

fn is_group(node: &Value) -> bool {
    node.as_object()
        .and_then(|o| o.get("children"))
        .map(Value::is_array)
        .unwrap_or(false)
}

fn evaluate_group(nodes: &[Value], logic: &str, window: &SeriesMap) -> EvaluationResult {
    let mut details: Vec<ConditionDetail> = Vec::new();
    let mut has_error = false;

    let mut eval_node = |node: &Value| -> bool {
        if is_group(node) {
            let children = node
                .get("children")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let inner_logic = node
                .get("logic")
                .and_then(Value::as_str)
                .filter(|l| *l == "OR" || *l == "AND")
                .unwrap_or("AND");
            let inner = evaluate_group(&children, inner_logic, window);
            details.extend(inner.details);
            if inner.has_error {
                has_error = true;
            }
            let negate = node.get("negate").and_then(Value::as_bool) == Some(true);
            if negate {
                !inner.triggered
            } else {
                inner.triggered
            }
        } else {
            let d = evaluate_leaf(node, window);
            if d.error.is_some() {
                has_error = true;
            }
            let ok = d.ok;
            details.push(d);
            ok
        }
    };

    let mut triggered = logic == "AND";
    for node in nodes {
        let r = eval_node(node);
        if logic == "AND" {
            if !r {
                triggered = false;
                break;
            }
        } else if r {
            triggered = true;
            break;
        }
    }
    EvaluationResult {
        triggered,
        details,
        has_error,
    }
}

pub(crate) fn evaluate_conditions(
    conditions: &Value,
    top_logic: &str,
    window: &SeriesMap,
) -> EvaluationResult {
    if let Some(arr) = conditions.as_array() {
        return evaluate_group(arr, top_logic, window);
    }
    if is_group(conditions) {
        let children = conditions
            .get("children")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let logic = conditions
            .get("logic")
            .and_then(Value::as_str)
            .filter(|l| *l == "OR" || *l == "AND")
            .unwrap_or("AND");
        let mut r = evaluate_group(&children, logic, window);
        if conditions.get("negate").and_then(Value::as_bool) == Some(true) {
            r.triggered = !r.triggered;
        }
        return r;
    }
    evaluate_group(std::slice::from_ref(conditions), top_logic, window)
}

fn snapshot_indicators() -> &'static [&'static str] {
    &[
        "CLOSE",
        "VOLUME",
        "CHANGE_PCT",
        "MARKET_CAP",
        "PE",
        "EPS",
        "SECTOR",
    ]
}

pub(crate) fn needs_candles(conditions: &Value) -> bool {
    fn walk(node: &Value) -> bool {
        if let Some(arr) = node.as_array() {
            return arr.iter().any(walk);
        }
        let Some(obj) = node.as_object() else {
            return false;
        };
        if let Some(children) = obj.get("children").and_then(Value::as_array) {
            return children.iter().any(walk);
        }
        let indicator = obj.get("indicator").and_then(Value::as_str).unwrap_or("");
        !snapshot_indicators().contains(&indicator)
    }
    walk(conditions)
}

fn describe_fire(symbol: &str, details: &[ConditionDetail]) -> String {
    let parts: Vec<String> = details
        .iter()
        .map(|d| {
            let target = match d.target_value {
                Some(tv) => format!(" {}", format_js_number(tv)),
                None => String::new(),
            };
            format!("{} {}{}", d.indicator, d.op, target)
        })
        .collect();
    format!("{symbol} \u{2014} {}", parts.join(" & "))
}

/* ------------------------------------------------------------ data feeds */

#[derive(Clone, Debug, Default)]
pub(crate) struct SymbolSnapshot {
    #[allow(dead_code)]
    pub symbol: String,
    pub close: Option<f64>,
    pub open: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub volume: Option<f64>,
    pub change_pct: Option<f64>,
    pub market_cap: Option<f64>,
    pub pe_ratio: Option<f64>,
    pub eps: Option<f64>,
    pub sector: Option<String>,
}

const MAX_CANDLE_CHUNK: usize = 50;
const MIN_INTERVAL_SEC: i64 = 30;

fn normalize_data_source(value: Option<&str>) -> &'static str {
    let v = value.unwrap_or("").trim().to_lowercase();
    if v == "tradingview" || v == "tv" {
        "TradingView"
    } else if v == "yfinance" || v == "yahoo" {
        "yfinance"
    } else {
        "Auto"
    }
}

pub(crate) async fn fetch_snapshots(
    pool: &SqlitePool,
    market: &str,
    symbols: &[String],
    data_source: Option<&str>,
) -> Vec<(String, SymbolSnapshot)> {
    let _ = pool;
    let mut out = Vec::new();
    if symbols.is_empty() {
        return out;
    }
    let source = normalize_data_source(data_source);
    let use_tv = source != "yfinance";
    let use_yf = source != "TradingView";
    let mut by_symbol: HashMap<String, SymbolSnapshot> = HashMap::new();

    if use_tv {
        if let Ok(rows) = get_cached_market_scan(market).await {
            for r in rows {
                if r.price > 0.0 {
                    by_symbol.insert(
                        r.symbol.clone(),
                        SymbolSnapshot {
                            symbol: r.symbol,
                            close: Some(r.price),
                            volume: r.volume,
                            change_pct: Some(r.change_pct),
                            market_cap: r.market_cap,
                            pe_ratio: r.pe_ratio,
                            eps: r.eps,
                            sector: r.sector,
                            ..SymbolSnapshot::default()
                        },
                    );
                }
            }
        }
    }
    if use_yf {
        let missing: Vec<String> = symbols
            .iter()
            .filter(|s| !by_symbol.contains_key(*s))
            .cloned()
            .collect();
        for batch in missing.chunks(MAX_CANDLE_CHUNK) {
            let Ok(payload) = fetch_quotes(batch, market).await else {
                continue;
            };
            let quotes = payload.get("quotes").and_then(Value::as_object);
            let Some(quotes) = quotes else { continue };
            for sym in batch {
                let ticker = yahoo_symbol(sym, market);
                let Some(q) = quotes.get(&ticker).or_else(|| quotes.get(sym)) else {
                    continue;
                };
                let price = q.get("price").and_then(Value::as_f64).unwrap_or(0.0);
                if !(price > 0.0) {
                    continue;
                }
                let volume = q.get("volume").and_then(Value::as_f64);
                let change_pct = q.get("changePct").and_then(Value::as_f64).unwrap_or(0.0);
                let market_cap = q.get("marketCap").and_then(Value::as_f64);
                by_symbol.insert(
                    sym.clone(),
                    SymbolSnapshot {
                        symbol: sym.clone(),
                        close: Some(price),
                        volume,
                        change_pct: Some(change_pct),
                        market_cap,
                        ..SymbolSnapshot::default()
                    },
                );
            }
        }
    }
    for sym in symbols {
        if let Some(snap) = by_symbol.get(sym) {
            if snap.close.map(|c| c > 0.0).unwrap_or(false) {
                out.push((sym.clone(), snap.clone()));
            }
        }
    }
    out
}

fn put_series(window: &mut SeriesMap, key: &str, value: Option<f64>) {
    if let Some(v) = value {
        if v.is_finite() {
            window.insert(key.to_string(), vec![v]);
        }
    }
}

pub(crate) fn snapshot_window(snap: &SymbolSnapshot) -> SeriesMap {
    let mut w: SeriesMap = HashMap::new();
    put_series(&mut w, &operand_key("CLOSE", None, None), snap.close);
    put_series(&mut w, &operand_key("OPEN", None, None), snap.open);
    put_series(&mut w, &operand_key("HIGH", None, None), snap.high);
    put_series(&mut w, &operand_key("LOW", None, None), snap.low);
    put_series(&mut w, &operand_key("VOLUME", None, None), snap.volume);
    put_series(&mut w, &operand_key("CHANGE_PCT", None, None), snap.change_pct);
    put_series(&mut w, &operand_key("MARKET_CAP", None, None), snap.market_cap);
    put_series(&mut w, &operand_key("PE", None, None), snap.pe_ratio);
    put_series(&mut w, &operand_key("EPS", None, None), snap.eps);
    if let Some(sector) = &snap.sector {
        if !sector.is_empty() {
            let mut h: i32 = 0;
            for unit in sector.encode_utf16() {
                h = h.wrapping_mul(31).wrapping_add(unit as i32);
            }
            w.insert(
                operand_key("SECTOR", None, None),
                vec![h as f64],
            );
        }
    }
    w
}

fn referenced_indicators(conditions: &Value) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    fn walk(node: &Value, found: &mut Vec<String>) {
        if let Some(arr) = node.as_array() {
            for v in arr {
                walk(v, found);
            }
            return;
        }
        let Some(obj) = node.as_object() else {
            return;
        };
        if let Some(children) = obj.get("children").and_then(Value::as_array) {
            for c in children {
                walk(c, found);
            }
            return;
        }
        if let Some(ind) = obj.get("indicator").and_then(Value::as_str) {
            if !ind.is_empty() && !found.iter().any(|f| f == ind) {
                found.push(ind.to_string());
            }
        }
        if let Some(ind) = obj.get("compareIndicator").and_then(Value::as_str) {
            if !ind.is_empty() && !found.iter().any(|f| f == ind) {
                found.push(ind.to_string());
            }
        }
    }
    walk(conditions, &mut found);
    found
}

fn candle_interval_period(timeframe: &str) -> (&'static str, &'static str) {
    match timeframe {
        "1m" => ("1m", "5d"),
        "5m" => ("5m", "1mo"),
        "15m" => ("15m", "1mo"),
        "1h" => ("60m", "3mo"),
        "1d" => ("1d", "6mo"),
        _ => ("1d", "6mo"),
    }
}

pub(crate) async fn update_candle_cache(
    pool: &SqlitePool,
    market: &str,
    symbols: &[String],
    timeframe: &str,
    lookback: usize,
) -> usize {
    let (interval, period) = candle_interval_period(timeframe);
    let mut written = 0usize;
    for batch in symbols.chunks(MAX_CANDLE_CHUNK) {
        let args = vec![
            market.to_string(),
            batch.join(","),
            interval.to_string(),
            period.to_string(),
        ];
        let Ok(raw) = run_bridge_timeout(&args, Duration::from_secs(70)).await else {
            continue;
        };
        let Some(history) = raw.get("history").and_then(Value::as_object) else {
            continue;
        };
        for sym in batch {
            let ticker = yahoo_symbol(sym, market);
            let rows = history
                .get(&ticker)
                .or_else(|| history.get(sym))
                .and_then(Value::as_array);
            let Some(rows) = rows else {
                continue;
            };
            let start = rows.len().saturating_sub(lookback);
            for r in &rows[start..] {
                let close = r.get("close").and_then(Value::as_f64).unwrap_or(0.0);
                let open = r.get("open").and_then(Value::as_f64).unwrap_or(0.0);
                let high = r.get("high").and_then(Value::as_f64).unwrap_or(0.0);
                let low = r.get("low").and_then(Value::as_f64).unwrap_or(0.0);
                if !(close > 0.0 && open > 0.0 && high > 0.0 && low > 0.0) {
                    continue;
                }
                if !(close.is_finite() && open.is_finite() && high.is_finite() && low.is_finite()) {
                    continue;
                }
                let raw_date = r.get("date").or_else(|| r.get("ts"));
                let ts_ms = match raw_date {
                    Some(Value::String(s)) if !s.trim().is_empty() => parse_ms(s),
                    Some(Value::Number(n)) => n.as_f64().map(|v| v as i64),
                    _ => None,
                };
                let Some(ts_ms) = ts_ms else {
                    continue;
                };
                let volume = r
                    .get("volume")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite());
                let ts = iso_from_ms(ts_ms);
                if sqlx::query(
                    "INSERT INTO Candles (symbol, timeframe, ts, o, h, l, c, v) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) \
                     ON CONFLICT(symbol, timeframe, ts) DO UPDATE SET \
                       o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, v = excluded.v",
                )
                .bind(sym)
                .bind(timeframe)
                .bind(&ts)
                .bind(open)
                .bind(high)
                .bind(low)
                .bind(close)
                .bind(volume)
                .execute(pool)
                .await
                .is_ok()
                {
                    written += 1;
                }
            }
        }
    }
    written
}

fn sma(values: &[f64], n: usize) -> Vec<f64> {
    if n == 0 {
        return vec![f64::NAN; values.len()];
    }
    let mut out = Vec::with_capacity(values.len());
    let mut sum = 0.0;
    for (i, v) in values.iter().enumerate() {
        sum += *v;
        if i >= n {
            sum -= values[i - n];
        }
        out.push(if i + 1 >= n {
            sum / n as f64
        } else {
            f64::NAN
        });
    }
    out
}

fn ema(values: &[f64], n: usize) -> Vec<f64> {
    let mut out = Vec::with_capacity(values.len());
    let k = 2.0 / (n as f64 + 1.0);
    let mut prev = f64::NAN;
    for (i, v) in values.iter().enumerate() {
        if i + 1 == n {
            let sum: f64 = values[..n].iter().sum();
            prev = sum / n as f64;
        } else if i >= n {
            prev = *v * k + prev * (1.0 - k);
        }
        out.push(if i + 1 >= n { prev } else { f64::NAN });
    }
    out
}

fn rsi(values: &[f64], n: usize) -> Vec<f64> {
    let mut out = vec![f64::NAN; values.len()];
    if n == 0 || values.len() <= n {
        return out;
    }
    let mut gain = 0.0;
    let mut loss = 0.0;
    for i in 1..=n {
        let d = values[i] - values[i - 1];
        if d >= 0.0 {
            gain += d;
        } else {
            loss -= d;
        }
    }
    let mut avg_gain = gain / n as f64;
    let mut avg_loss = loss / n as f64;
    out[n] = if avg_loss == 0.0 {
        100.0
    } else {
        100.0 - 100.0 / (1.0 + avg_gain / avg_loss)
    };
    for i in (n + 1)..values.len() {
        let d = values[i] - values[i - 1];
        let g = if d > 0.0 { d } else { 0.0 };
        let l = if d < 0.0 { -d } else { 0.0 };
        avg_gain = (avg_gain * (n as f64 - 1.0) + g) / n as f64;
        avg_loss = (avg_loss * (n as f64 - 1.0) + l) / n as f64;
        out[i] = if avg_loss == 0.0 {
            100.0
        } else {
            100.0 - 100.0 / (1.0 + avg_gain / avg_loss)
        };
    }
    out
}

pub(crate) async fn indicator_window(
    pool: &SqlitePool,
    symbol: &str,
    timeframe: &str,
    conditions: &Value,
) -> SeriesMap {
    let mut window: SeriesMap = HashMap::new();
    let needed = referenced_indicators(conditions);
    let ohl: HashSet<&str> = needed
        .iter()
        .filter(|i| matches!(i.as_str(), "OPEN" | "HIGH" | "LOW"))
        .map(String::as_str)
        .collect();
    let candle_inds: Vec<&String> = needed
        .iter()
        .filter(|i| {
            i.as_str() != "CLOSE"
                && !matches!(
                    i.as_str(),
                    "OPEN" | "HIGH" | "LOW" | "VOLUME" | "CHANGE_PCT" | "MARKET_CAP" | "PE" | "EPS" | "SECTOR"
                )
        })
        .collect();
    if candle_inds.is_empty() && ohl.is_empty() && !needs_candles(conditions) {
        return window;
    }
    let rows = sqlx::query(
        "SELECT o, h, l, c FROM Candles WHERE symbol = ?1 AND timeframe = ?2 ORDER BY ts ASC",
    )
    .bind(symbol)
    .bind(timeframe)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    if rows.is_empty() {
        return window;
    }
    let closes: Vec<f64> = rows
        .iter()
        .map(|r| r.try_get::<f64, _>("c").unwrap_or(0.0))
        .collect();
    let opens: Vec<f64> = rows
        .iter()
        .map(|r| r.try_get::<f64, _>("o").unwrap_or(0.0))
        .collect();
    let highs: Vec<f64> = rows
        .iter()
        .map(|r| r.try_get::<f64, _>("h").unwrap_or(0.0))
        .collect();
    let lows: Vec<f64> = rows
        .iter()
        .map(|r| r.try_get::<f64, _>("l").unwrap_or(0.0))
        .collect();
    window.insert(operand_key("CLOSE", None, None), closes.clone());
    if ohl.contains("OPEN") {
        window.insert(operand_key("OPEN", None, None), opens);
    }
    if ohl.contains("HIGH") {
        window.insert(operand_key("HIGH", None, None), highs);
    }
    if ohl.contains("LOW") {
        window.insert(operand_key("LOW", None, None), lows);
    }
    for ind in candle_inds {
        let bytes = ind.as_bytes();
        let name_end = bytes
            .iter()
            .position(|b| !b.is_ascii_uppercase())
            .unwrap_or(bytes.len());
        let name = &ind[..name_end];
        let mut n: usize = 14;
        let rest = ind[name_end..].trim();
        if rest.starts_with("({") && rest.ends_with("})") {
            let json_text = rest[1..rest.len() - 1].replace('\'', "\"");
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&json_text) {
                if let Some(v) = map.get("n").and_then(Value::as_f64) {
                    n = v.floor().clamp(2.0, 400.0) as usize;
                }
            }
        }
        let mut params = Map::new();
        params.insert("n".into(), json!(n));
        let key = operand_key(name, Some(&Value::Object(params)), None);
        match name {
            "SMA" => {
                window.insert(key, sma(&closes, n));
            }
            "EMA" => {
                window.insert(key, ema(&closes, n));
            }
            "RSI" => {
                window.insert(key, rsi(&closes, n));
            }
            _ => {}
        }
    }
    window
}

pub(crate) async fn has_warmup_bars(
    pool: &SqlitePool,
    symbol: &str,
    timeframe: &str,
    conditions: &Value,
    min_bars: i64,
) -> bool {
    if !needs_candles(conditions) {
        return true;
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM Candles WHERE symbol = ?1 AND timeframe = ?2",
    )
    .bind(symbol)
    .bind(timeframe)
    .fetch_one(pool)
    .await
    .unwrap_or(0);
    count >= min_bars
}

/* ------------------------------------------------------------ notifier */

const CHANNELS_KEY: &str = "alert_channels";
const CHANNEL_IDS: [&str; 5] = ["telegram", "discord", "ntfy", "email", "webhook"];

fn nonempty(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn channel_configured(id: &str, c: Option<&Map<String, Value>>) -> bool {
    let Some(c) = c else {
        return false;
    };
    if c.get("enabled").and_then(Value::as_bool) != Some(true) {
        return false;
    }
    match id {
        "telegram" => {
            nonempty(c.get("telegramBotToken")).is_some()
                && nonempty(c.get("telegramChatId")).is_some()
        }
        "discord" => nonempty(c.get("discordWebhookUrl")).is_some(),
        "ntfy" => nonempty(c.get("ntfyTopic")).is_some(),
        "email" => nonempty(c.get("smtpHost")).is_some() && nonempty(c.get("emailTo")).is_some(),
        "webhook" => nonempty(c.get("webhookUrl")).is_some(),
        _ => false,
    }
}

async fn load_alert_channels(pool: &SqlitePool) -> Map<String, Value> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
            .bind(CHANNELS_KEY)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn http_post(url: &str, body: String, headers: &[(&str, &str)]) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "HTTP client unavailable".to_string())?;
    let mut req = client.post(url).body(body);
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let res = req.send().await.map_err(|e| format!("Request failed: {e}"))?;
    if !(200..300).contains(&res.status().as_u16()) {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    Ok(())
}

async fn send_email(c: &Map<String, Value>, msg: &str) -> Result<(), String> {
    let host = nonempty(c.get("smtpHost")).ok_or_else(|| "missing smtpHost".to_string())?;
    let to = nonempty(c.get("emailTo")).ok_or_else(|| "missing emailTo".to_string())?;
    let port = c
        .get("smtpPort")
        .and_then(Value::as_i64)
        .unwrap_or(587);
    let user = nonempty(c.get("smtpUser"));
    let pass = nonempty(c.get("smtpPass"));
    let from = user.clone().unwrap_or_else(|| to.clone());
    let payload = json!({
        "host": host, "port": port, "secure": port == 465,
        "user": user, "pass": pass, "from": from, "to": to, "msg": msg,
    });
    let root = app_root();
    let script = root.join("scripts").join("smtp_send.py");
    if !script.exists() {
        return Err("email send failed (SMTP helper missing)".to_string());
    }
    for candidate in python_candidates(&root) {
        let mut cmd = Command::new(&candidate);
        cmd.arg(&script)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let Ok(mut child) = cmd.spawn() else {
            continue;
        };
        if let Some(mut stdin) = child.stdin.take() {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(payload.to_string().as_bytes()).await;
        }
        let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(25), child.wait_with_output()).await else {
            continue;
        };
        if output.status.success() {
            return Ok(());
        }
    }
    Err("email send failed (check SMTP host/port/credentials)".to_string())
}

async fn send_channel(id: &str, c: &Map<String, Value>, msg: &str) -> Result<(), String> {
    match id {
        "telegram" => {
            let token = nonempty(c.get("telegramBotToken")).unwrap_or_default();
            let chat = nonempty(c.get("telegramChatId")).unwrap_or_default();
            let url = format!("https://api.telegram.org/bot{token}/sendMessage");
            http_post(
                &url,
                json!({ "chat_id": chat, "text": msg }).to_string(),
                &[("content-type", "application/json")],
            )
            .await
        }
        "discord" => {
            let url = nonempty(c.get("discordWebhookUrl")).unwrap_or_default();
            http_post(
                &url,
                json!({ "content": msg }).to_string(),
                &[("content-type", "application/json")],
            )
            .await
        }
        "ntfy" => {
            let server = nonempty(c.get("ntfyServer")).unwrap_or_else(|| "https://ntfy.sh".into());
            let server = server.trim_end_matches('/');
            let topic = nonempty(c.get("ntfyTopic")).unwrap_or_default();
            let url = format!("{server}/{topic}");
            http_post(
                &url,
                msg.to_string(),
                &[
                    ("content-type", "application/json"),
                    ("Title", "Black Eclipse Alert"),
                ],
            )
            .await
        }
        "webhook" => {
            let url = nonempty(c.get("webhookUrl")).unwrap_or_default();
            http_post(
                &url,
                json!({ "text": msg, "message": msg }).to_string(),
                &[("content-type", "application/json")],
            )
            .await
        }
        "email" => send_email(c, msg).await,
        _ => Ok(()),
    }
}

async fn send_to_channels(pool: &SqlitePool, msg: &str) -> (Vec<String>, Vec<String>) {
    let cfg = load_alert_channels(pool).await;
    let channels = cfg.get("channels").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut delivered = Vec::new();
    let mut failed = Vec::new();
    for id in CHANNEL_IDS {
        let Some(c) = channels.get(id).and_then(Value::as_object) else {
            continue;
        };
        if !channel_configured(id, Some(c)) {
            continue;
        }
        match send_channel(id, c, msg).await {
            Ok(()) => delivered.push(id.to_string()),
            Err(err) => failed.push(format!("{id}: {err}")),
        }
    }
    (delivered, failed)
}

pub(crate) async fn dispatch_alert(
    pool: &SqlitePool,
    alert_id: &str,
    alert_name: &str,
    symbols: &[String],
    details: &[ConditionDetail],
    test: bool,
) -> Value {
    let symbol = symbols
        .first()
        .cloned()
        .unwrap_or_else(|| "TEST".to_string());
    let described = describe_fire(&symbol, details);
    let msg = if test {
        format!("TEST \u{2014} {alert_name}: {described}")
    } else {
        described
    };
    let (delivered, failed) = send_to_channels(pool, &msg).await;
    let detail = if failed.is_empty() {
        msg
    } else {
        format!("{msg} [delivery failed: {}]", failed.join("; "))
    };
    let now = iso_from_ms(now_ms());
    let _ = sqlx::query(
        "INSERT INTO PriceAlertEvent (id, alertId, symbol, detail, firedAt) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(new_id("pae"))
    .bind(alert_id)
    .bind(&symbol)
    .bind(&detail)
    .bind(&now)
    .execute(pool)
    .await;
    json!({ "delivered": delivered, "failed": failed })
}

#[allow(dead_code)]
pub(crate) async fn dispatch_news_alert(
    pool: &SqlitePool,
    id: &str,
    headline: &str,
    level: &str,
    score: i64,
    source: &str,
    reasons: &[String],
    age_minutes: i64,
    ticker: Option<&str>,
    url: Option<&str>,
) -> Value {
    let _ = id;
    let label = if level == "critical" {
        "CRITICAL"
    } else {
        "HIGH ALERT"
    };
    let reasons_text = reasons
        .iter()
        .filter(|r| !r.is_empty())
        .take(4)
        .cloned()
        .collect::<Vec<_>>()
        .join(" \u{00b7} ");
    let mut lines: Vec<String> = vec![format!("[{label}] {headline}")];
    if !reasons_text.is_empty() {
        lines.push(format!("Why: {reasons_text}"));
    }
    let ticker_part = match ticker.filter(|t| !t.is_empty()) {
        Some(t) => format!(" \u{00b7} {t}"),
        None => String::new(),
    };
    lines.push(format!(
        "{source}{ticker_part} \u{00b7} {age_minutes}m ago \u{00b7} score {score}"
    ));
    if let Some(u) = url.filter(|u| !u.is_empty()) {
        lines.push(u.to_string());
    }
    let msg = lines.join("\n");
    let (delivered, failed) = send_to_channels(pool, &msg).await;
    let detail = if failed.is_empty() {
        msg
    } else {
        format!("{msg} [delivery failed: {}]", failed.join("; "))
    };
    let symbol = ticker
        .filter(|t| !t.is_empty())
        .unwrap_or("NEWS")
        .to_uppercase();
    let _ = sqlx::query(
        "INSERT INTO PriceAlertEvent (id, alertId, symbol, detail, firedAt) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(new_id("pae"))
    .bind("news-alerts")
    .bind(&symbol)
    .bind(&detail)
    .bind(iso_from_ms(now_ms()))
    .execute(pool)
    .await;
    json!({ "delivered": delivered, "failed": failed })
}

/* ------------------------------------------------------------ monitor */

struct WatchRuntime {
    running: AtomicBool,
    removed: AtomicBool,
    armed: AsyncMutex<HashMap<String, bool>>,
    armed_loaded: AtomicBool,
}

fn runtimes() -> &'static Mutex<HashMap<String, Arc<WatchRuntime>>> {
    static MAP: OnceLock<Mutex<HashMap<String, Arc<WatchRuntime>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn headless_env() -> bool {
    std::env::var("BE_HEADLESS_SELFTEST").ok().as_deref() == Some("1")
}

fn armed_key(id: &str) -> String {
    format!("alerts:armed:{id}")
}

async fn load_armed(pool: &SqlitePool, id: &str) -> HashMap<String, bool> {
    let key = armed_key(id);
    let raw: Option<String> =
        sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
            .bind(&key)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();
    let mut out = HashMap::new();
    if let Some(Value::Object(map)) = raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
        for (sym, val) in map {
            let truthy = match val {
                Value::Bool(b) => b,
                Value::Number(n) => n.as_f64().map(|v| v != 0.0).unwrap_or(false),
                Value::String(s) => !s.is_empty(),
                Value::Null => false,
                _ => true,
            };
            out.insert(sym, truthy);
        }
    }
    out
}

async fn save_armed(pool: &SqlitePool, id: &str, armed: &HashMap<String, bool>) {
    let mut obj = Map::new();
    for (k, v) in armed {
        obj.insert(k.clone(), json!(v));
    }
    let value = Value::Object(obj).to_string();
    let key = armed_key(id);
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&key)
    .bind(&value)
    .execute(pool)
    .await;
}

pub(crate) fn stop_watch(id: &str) {
    let removed = {
        let mut map = runtimes().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(id)
    };
    if let Some(rt) = removed {
        rt.removed.store(true, Ordering::SeqCst);
    }
}

pub(crate) fn running_watch_count() -> usize {
    runtimes().lock().unwrap_or_else(|e| e.into_inner()).len()
}

/// Resume every active poll watch on server boot. The old Next
/// `alertMonitor.startAlertMonitor()` loaded active watches at startup; without
/// this, persisted alerts never fired again after a desktop restart.
pub fn resume_active_watches(db: JddsDb) {
    if headless_env() {
        return;
    }
    tokio::spawn(async move {
        let rows = sqlx::query(
            "SELECT id FROM PriceAlert WHERE active = 1 AND mode = 'poll'",
        )
        .fetch_all(db.pool())
        .await
        .unwrap_or_default();
        for row in rows {
            if let Ok(id) = row.try_get::<String, _>("id") {
                if !id.is_empty() {
                    start_watch(db.clone(), &id);
                }
            }
        }
    });
}

pub(crate) fn start_watch(db: JddsDb, id: &str) {
    if headless_env() {
        return;
    }
    stop_watch(id);
    let rt = Arc::new(WatchRuntime {
        running: AtomicBool::new(false),
        removed: AtomicBool::new(false),
        armed: AsyncMutex::new(HashMap::new()),
        armed_loaded: AtomicBool::new(false),
    });
    {
        let mut map = runtimes().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(id.to_string(), rt.clone());
    }
    let watch_id = id.to_string();
    tokio::spawn(async move {
        loop {
            if rt.removed.load(Ordering::SeqCst) {
                break;
            }
            evaluate_once(&db, &watch_id, Some(rt.clone())).await;
            if rt.removed.load(Ordering::SeqCst) {
                break;
            }
            let row = sqlx::query("SELECT active, intervalSec FROM PriceAlert WHERE id = ?1 LIMIT 1")
                .bind(&watch_id)
                .fetch_optional(db.pool())
                .await
                .ok()
                .flatten();
            let Some(row) = row else {
                break;
            };
            let active = row.try_get::<i64, _>("active").unwrap_or(0) != 0;
            if !active {
                break;
            }
            let interval = row.try_get::<i64, _>("intervalSec").unwrap_or(60).max(MIN_INTERVAL_SEC);
            tokio::time::sleep(Duration::from_secs(interval as u64)).await;
        }
        // If this task is still the registered runtime and the watch was
        // deactivated/deleted, drop the map entry.
        let mut map = runtimes().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cur) = map.get(&watch_id) {
            if Arc::ptr_eq(cur, &rt) {
                map.remove(&watch_id);
            }
        }
    });
}

async fn set_status(pool: &SqlitePool, id: &str, status: &str, msg: Option<&str>) {
    let _ = sqlx::query(
        "UPDATE PriceAlert SET status = ?1, statusMsg = ?2, lastEvalAt = ?3 WHERE id = ?4",
    )
    .bind(status)
    .bind(msg)
    .bind(iso_from_ms(now_ms()))
    .bind(id)
    .execute(pool)
    .await;
}

async fn evaluate_once(db: &JddsDb, id: &str, rt: Option<Arc<WatchRuntime>>) {
    let pool = db.pool();
    if let Some(rt) = &rt {
        if rt
            .running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
    }
    struct RunningGuard<'a>(Option<&'a Arc<WatchRuntime>>);
    impl Drop for RunningGuard<'_> {
        fn drop(&mut self) {
            if let Some(rt) = self.0 {
                rt.running.store(false, Ordering::SeqCst);
            }
        }
    }
    let _running_guard = RunningGuard(rt.as_ref());

    if let Some(rt) = &rt {
        if rt.removed.load(Ordering::SeqCst) {
            return;
        }
    }
    let row = match sqlx::query(
        "SELECT id, name, symbols, market, conditions, logic, timeframe, dataSource, active, cooldownMin, lastFiredAt \
         FROM PriceAlert WHERE id = ?1 LIMIT 1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    {
        Ok(Some(row)) => row,
        _ => return,
    };
    let active = row.try_get::<i64, _>("active").unwrap_or(0) != 0;
    if !active {
        return;
    }

    let outcome: Result<(), String> = async {
        if let Some(rt) = &rt {
            if !rt.armed_loaded.load(Ordering::SeqCst) {
                let stored = load_armed(pool, id).await;
                *rt.armed.lock().await = stored;
                rt.armed_loaded.store(true, Ordering::SeqCst);
            }
        }
        let symbols_raw: String = row.try_get("symbols").unwrap_or_else(|_| "[]".into());
        let symbols_val: Value = serde_json::from_str(&symbols_raw).unwrap_or_else(|_| json!([]));
        let symbols: Vec<String> = symbols_val
            .as_array()
            .map(|arr| {
                arr.iter()
                    .map(|v| js_string(Some(v)))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let conditions_raw: String = row.try_get("conditions").unwrap_or_else(|_| "[]".into());
        let conditions: Value = serde_json::from_str(&conditions_raw).unwrap_or_else(|_| json!([]));
        let logic = match row.try_get::<String, _>("logic").unwrap_or_default().as_str() {
            "OR" => "OR",
            _ => "AND",
        };
        let market: String = row.try_get("market").unwrap_or_else(|_| "US".into());
        let timeframe: String = row.try_get("timeframe").unwrap_or_else(|_| "1d".into());
        let data_source: String = row.try_get("dataSource").unwrap_or_else(|_| "Auto".into());
        let alert_name: String = row.try_get("name").unwrap_or_default();
        let cooldown_min: i64 = row.try_get("cooldownMin").unwrap_or(15);
        let last_fired_at = row
            .try_get::<Option<String>, _>("lastFiredAt")
            .ok()
            .flatten()
            .and_then(|s| parse_ms(&s));

        let needs_candle_data = needs_candles(&conditions);
        if needs_candle_data {
            let mut warmed = true;
            for sym in &symbols {
                if !has_warmup_bars(pool, sym, &timeframe, &conditions, 3).await {
                    warmed = false;
                    break;
                }
            }
            if !warmed {
                update_candle_cache(pool, &market, &symbols, &timeframe, 60).await;
                let mut rewarmed = true;
                for sym in &symbols {
                    if !has_warmup_bars(pool, sym, &timeframe, &conditions, 3).await {
                        rewarmed = false;
                        break;
                    }
                }
                if !rewarmed {
                    set_status(pool, id, "warming", Some("collecting candle history")).await;
                    return Ok(());
                }
            }
        }

        let snaps = fetch_snapshots(pool, &market, &symbols, Some(&data_source)).await;
        if snaps.is_empty() {
            set_status(pool, id, "error", Some("no snapshot data available")).await;
            return Ok(());
        }

        let mut fired_now: Vec<(String, Vec<ConditionDetail>)> = Vec::new();
        let mut any_error = false;
        let mut armed_changed = false;

        for (symbol, snap) in &snaps {
            let mut window = snapshot_window(snap);
            if needs_candle_data {
                let iw = indicator_window(pool, symbol, &timeframe, &conditions).await;
                for (k, v) in iw {
                    window.insert(k, v);
                }
            }
            let result = evaluate_conditions(&conditions, logic, &window);
            if result.has_error {
                any_error = true;
            }
            let prev_armed = if let Some(rt) = &rt {
                let armed = rt.armed.lock().await;
                *armed.get(symbol).unwrap_or(&false)
            } else {
                false
            };
            let edge_ok = !prev_armed;
            if let Some(rt) = &rt {
                let mut armed = rt.armed.lock().await;
                if *armed.get(symbol).unwrap_or(&false) != result.triggered {
                    armed_changed = true;
                }
                armed.insert(symbol.clone(), result.triggered);
            }
            if !result.triggered || !edge_ok {
                continue;
            }
            if let Some(last) = last_fired_at {
                let since = now_ms() - last;
                if since < cooldown_min * 60_000 {
                    continue;
                }
            }
            fired_now.push((symbol.clone(), result.details));
        }

        if let Some(rt) = &rt {
            if armed_changed {
                let armed = rt.armed.lock().await.clone();
                save_armed(pool, id, &armed).await;
            }
        }

        if !fired_now.is_empty() {
            for (symbol, details) in &fired_now {
                let _ = dispatch_alert(
                    pool,
                    id,
                    &alert_name,
                    std::slice::from_ref(symbol),
                    details,
                    false,
                )
                .await;
            }
            let first = &fired_now[0];
            let fired_at = iso_from_ms(now_ms());
            let _ = sqlx::query(
                "UPDATE PriceAlert SET status = 'triggered', statusMsg = ?1, lastFiredAt = ?2, active = 0 WHERE id = ?3",
            )
            .bind(describe_fire(&first.0, &first.1))
            .bind(&fired_at)
            .bind(id)
            .execute(pool)
            .await;
            save_armed(pool, id, &HashMap::new()).await;
            stop_watch(id);
            return Ok(());
        }

        set_status(
            pool,
            id,
            if any_error { "error" } else { "watching" },
            if any_error {
                Some("some conditions had non-finite/missing data")
            } else {
                None
            },
        )
        .await;
        Ok(())
    }
    .await;
    if let Err(err) = outcome {
        set_status(pool, id, "error", Some(&err)).await;
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    fn js_round_int(value: f64) -> i64 {
        if value >= 0.0 {
            (value + 0.5).floor() as i64
        } else {
            -((-value + 0.5).floor() as i64)
        }
    }

    fn win(key: &str, vals: Vec<f64>) -> SeriesMap {
        let mut w = HashMap::new();
        w.insert(key.to_string(), vals);
        w
    }

    #[test]
    fn evaluator_operators_and_needs_candles() {
        let key = operand_key("CLOSE", None, None);
        let w = win(&key, vec![10.0, 12.0]);
        let leaf = |op: &str, value: f64| {
            json!({"indicator":"CLOSE","operator":op,"compareMode":"value","value":value})
        };
        let r = evaluate_conditions(&json!([leaf(">", 11.0)]), "AND", &w);
        assert!(r.triggered && !r.has_error);
        let r = evaluate_conditions(&json!([leaf("<", 11.0)]), "AND", &w);
        assert!(!r.triggered);
        // Offset reads N bars back.
        let r = evaluate_conditions(
            &json!([{"indicator":"CLOSE","operator":">","compareMode":"value","value":11.0,"offset":1}]),
            "AND",
            &w,
        );
        assert!(!r.triggered);
        // Rising/falling.
        let r = evaluate_conditions(
            &json!([{"indicator":"CLOSE","operator":"rising","compareMode":"value"}]),
            "AND",
            &w,
        );
        assert!(r.triggered);
        // crosses_above.
        let mut w2 = win(&key, vec![9.0, 11.0]);
        let r = evaluate_conditions(
            &json!([{"indicator":"CLOSE","operator":"crosses_above","compareMode":"value","value":10.0}]),
            "AND",
            &w2,
        );
        assert!(r.triggered);
        w2.get_mut(&key).unwrap().push(12.0);
        let r = evaluate_conditions(
            &json!([{"indicator":"CLOSE","operator":"crosses_above","compareMode":"value","value":10.0}]),
            "AND",
            &w2,
        );
        assert!(!r.triggered);
        // == level touch: skipped level fires via sign change.
        let w3 = win(&key, vec![10.0, 11.0]);
        let r = evaluate_conditions(
            &json!([{"indicator":"CLOSE","operator":"==","compareMode":"value","value":10.5}]),
            "AND",
            &w3,
        );
        assert!(r.triggered);
        // between order-independent.
        let r = evaluate_conditions(
            &json!([{"indicator":"CLOSE","operator":"between","compareMode":"value","value":13.0,"value2":11.0}]),
            "AND",
            &w,
        );
        assert!(r.triggered);
        // AND/OR + nested negate.
        let cond = json!({
            "logic":"AND",
            "children":[
                {"children":[leaf(">", 11.0), leaf(">", 99.0)], "logic":"OR"},
                {"indicator":"CLOSE","operator":">","compareMode":"value","value":11.0}
            ]
        });
        assert!(evaluate_conditions(&cond, "AND", &w).triggered);
        let neg = json!({"logic":"AND","negate":true,"children":[leaf(">", 11.0)]});
        assert!(!evaluate_conditions(&neg, "AND", &w).triggered);

        // Non-finite guard.
        let empty: SeriesMap = HashMap::new();
        let r = evaluate_conditions(&json!([leaf(">", 1.0)]), "AND", &empty);
        assert!(!r.triggered && r.has_error);

        assert!(!needs_candles(&json!([{"indicator":"CHANGE_PCT","operator":">","compareMode":"value","value":2}])));
        assert!(needs_candles(&json!([{"indicator":"RSI","operator":"<","compareMode":"value","value":30}])));

        // Indicator math.
        let sma_v = sma(&[1.0, 2.0, 3.0, 4.0], 2);
        assert!(sma_v[0].is_nan() && (sma_v[1] - 1.5).abs() < 1e-9 && (sma_v[3] - 3.5).abs() < 1e-9);
        let ema_v = ema(&[1.0, 2.0, 3.0, 4.0], 2);
        assert!(ema_v[0].is_nan() && (ema_v[1] - 1.5).abs() < 1e-9);
        let rsi_v = rsi(&[1.0, 2.0, 3.0, 4.0], 2);
        assert!(rsi_v[0].is_nan() && (rsi_v[2] - 100.0).abs() < 1e-9);
    }

    #[test]
    fn alert_number_and_string_helpers() {
        assert_eq!(format_js_number(2.0), "2");
        assert_eq!(format_js_number(2.5), "2.5");
        assert_eq!(js_round_int(1.5), 2);
        assert_eq!(js_string(Some(&json!("x"))), "x");
        let d = ConditionDetail {
            indicator: "CLOSE".into(),
            op: ">".into(),
            target_value: Some(10.0),
            ok: true,
            error: None,
        };
        assert_eq!(describe_fire("AAPL", &[d]), "AAPL \u{2014} CLOSE > 10");
    }
}
