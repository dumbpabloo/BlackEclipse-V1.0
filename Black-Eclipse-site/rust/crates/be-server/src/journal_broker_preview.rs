//! Native `GET /api/journal/broker/preview` (read-only dry run).
//!
//! Mirrors `src/lib/journal/broker/{project,source,sync,links}.ts` preview path
//! and `src/app/api/journal/broker/preview/route.ts`. Reads the Python harness
//! broker mirror through the operator-token-protected `/trading/*` routes,
//! projects deals/positions into journal trades in memory, and compares with
//! existing rows without writing anything.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Query, State};
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::journal_trades::guest_profile;

const TIMEOUT_MS: u64 = 45_000;
const EPSILON_DEFAULT: f64 = 1e-8;

#[derive(Clone)]
struct BrokerPreviewState {
    db: JddsDb,
    python_base: String,
}

pub fn build_broker_preview_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/journal/broker/preview", get(preview_route))
        .with_state(BrokerPreviewState {
            db,
            python_base: python_base.into(),
        })
}

/* ------------------------------------------------------------ helpers */

pub(crate) fn js_string(value: Option<&Value>) -> String {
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
                    .unwrap_or_else(|| "NaN".into())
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

pub(crate) fn format_js_number(v: f64) -> String {
    if v.is_nan() {
        return "NaN".into();
    }
    if v == 0.0 {
        return "0".into();
    }
    if v.fract() == 0.0 && v.abs() < 1e21 {
        return format!("{v:.0}");
    }
    format!("{v}")
}

pub(crate) fn num(value: Option<&Value>, fallback: f64) -> f64 {
    match value {
        Some(Value::Number(n)) => n
            .as_f64()
            .filter(|v| v.is_finite())
            .unwrap_or(fallback),
        Some(Value::String(s)) => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .unwrap_or(fallback),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => fallback,
    }
}

pub(crate) fn is_valid_connection_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(crate) fn client_key(headers: &HeaderMap) -> String {
    if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = v.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let t = v.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown");
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        if (8..=64).contains(&tab.len())
            && tab.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return format!("{host}:{tab}");
        }
    }
    if host.is_empty() {
        "unknown".into()
    } else {
        host.to_string()
    }
}

fn rate_buckets() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn check_rate(key: &str, limit: u32, window: Duration) -> Result<(), u64> {
    let now = Instant::now();
    let mut buckets = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entry = buckets.entry(key.to_string()).or_insert((0, now));
    if now.duration_since(entry.1) >= window {
        entry.0 = 0;
        entry.1 = now;
    }
    entry.0 += 1;
    if entry.0 > limit {
        let remaining = window.saturating_sub(now.duration_since(entry.1)).as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    Ok(())
}

/* ------------------------------------------------------------ source mirror */

#[derive(Clone, Debug, Default)]
pub(crate) struct BrokerDeal {
    pub(crate) deal_ticket: f64,
    pub(crate) order_ticket: Option<f64>,
    pub(crate) position_ticket: Option<f64>,
    pub(crate) symbol: String,
    pub(crate) side: String,
    pub(crate) entry: Option<String>,
    pub(crate) volume: f64,
    pub(crate) price: f64,
    pub(crate) commission: f64,
    pub(crate) swap: f64,
    pub(crate) profit: f64,
    pub(crate) magic: f64,
    pub(crate) comment: Option<String>,
    pub(crate) dealt_at: i64,
    pub(crate) pnl_basis: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct BrokerOpenPosition {
    ticket: f64,
    symbol: String,
    side: String,
    volume: f64,
    open_price: f64,
    #[allow(dead_code)]
    current_price: f64,
    stop_loss: Option<f64>,
    take_profit: Option<f64>,
    #[allow(dead_code)]
    profit: f64,
    #[allow(dead_code)]
    swap: f64,
    magic: f64,
    comment: Option<String>,
    opened_at: i64,
}

pub(crate) struct BrokerMirror {
    pub(crate) deals: Vec<BrokerDeal>,
    pub(crate) positions: Vec<BrokerOpenPosition>,
}

pub(crate) enum SourceError {
    RuntimeUnavailable(String),
    BrokerUnavailable(String),
    RequestFailed(String),
}

impl SourceError {
    pub(crate) fn message(&self) -> &str {
        match self {
            SourceError::RuntimeUnavailable(m)
            | SourceError::BrokerUnavailable(m)
            | SourceError::RequestFailed(m) => m,
        }
    }
}

pub(crate) async fn runtime_request(
    python_base: &str,
    path: &str,
    method: reqwest::Method,
    body: Option<Value>,
) -> Result<Value, SourceError> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(TIMEOUT_MS))
        .build()
        .map_err(|_| SourceError::RuntimeUnavailable("broker runtime request failed".into()))?;
    let url = format!("{}{}", python_base.trim_end_matches('/'), path);
    let mut req = client.request(method, url);
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    if let Some(body) = body {
        req = req.header("Content-Type", "application/json").body(body.to_string());
    }
    let res = req.send().await.map_err(|err| {
        SourceError::RuntimeUnavailable(format!("broker runtime request failed: {err}"))
    })?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let msg = body
            .get("error")
            .and_then(Value::as_str)
            .or_else(|| body.get("detail").and_then(Value::as_str))
            .map(str::to_string)
            .unwrap_or_else(|| format!("runtime HTTP {}", status.as_u16()));
        return Err(SourceError::RequestFailed(msg));
    }
    Ok(body)
}

fn to_deal(row: &Value) -> BrokerDeal {
    let obj = row.as_object();
    let get = |k: &str| obj.and_then(|o| o.get(k));
    let opt_num = |k: &str| -> Option<f64> {
        let v = get(k)?;
        if v.is_null() {
            return None;
        }
        let n = num(Some(v), f64::NAN);
        if n.is_finite() {
            Some(n)
        } else {
            None
        }
    };
    BrokerDeal {
        deal_ticket: num(get("dealTicket"), 0.0),
        order_ticket: opt_num("orderTicket"),
        position_ticket: opt_num("positionTicket"),
        symbol: js_string(get("symbol")),
        side: js_string(get("side")),
        entry: match get("entry") {
            None | Some(Value::Null) => None,
            Some(v) => Some(js_string(Some(v))),
        },
        volume: num(get("volume"), 0.0),
        price: num(get("price"), 0.0),
        commission: num(get("commission"), 0.0),
        swap: num(get("swap"), 0.0),
        profit: num(get("profit"), 0.0),
        magic: num(get("magic"), 0.0),
        comment: match get("comment") {
            None | Some(Value::Null) => None,
            Some(v) => Some(js_string(Some(v))),
        },
        dealt_at: num(get("dealtAt"), 0.0) as i64,
        pnl_basis: get("pnlBasis").and_then(Value::as_str).map(str::to_string),
    }
}

fn to_position(row: &Value) -> BrokerOpenPosition {
    let obj = row.as_object();
    let get = |k: &str| obj.and_then(|o| o.get(k));
    let opt_num = |k: &str| -> Option<f64> {
        let v = get(k)?;
        if v.is_null() {
            return None;
        }
        let n = num(Some(v), f64::NAN);
        if n.is_finite() {
            Some(n)
        } else {
            None
        }
    };
    BrokerOpenPosition {
        ticket: num(get("ticket"), 0.0),
        symbol: js_string(get("symbol")),
        side: js_string(get("side")),
        volume: num(get("volume"), 0.0),
        open_price: num(get("openPrice"), 0.0),
        current_price: num(get("currentPrice"), 0.0),
        stop_loss: opt_num("stopLoss"),
        take_profit: opt_num("takeProfit"),
        profit: num(get("profit"), 0.0),
        swap: num(get("swap"), 0.0),
        magic: num(get("magic"), 0.0),
        comment: match get("comment") {
            None | Some(Value::Null) => None,
            Some(v) => Some(js_string(Some(v))),
        },
        opened_at: num(get("openedAt"), 0.0) as i64,
    }
}

pub(crate) async fn read_broker_mirror(python_base: &str, connection_id: &str) -> Result<BrokerMirror, SourceError> {
    let base = format!(
        "/trading/connections/{}",
        percent_encode_component(connection_id)
    );
    let meta = runtime_request(
        python_base,
        &format!("{base}/reconciliation?limit=1"),
        reqwest::Method::GET,
        None,
    )
    .await?;
    if meta.get("available").and_then(Value::as_bool) == Some(false) {
        let msg = meta
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("The broker mirror is unavailable.")
            .to_string();
        return Err(SourceError::BrokerUnavailable(msg));
    }
    if let Some(state) = meta.get("state").and_then(Value::as_object) {
        let status = state.get("status").and_then(Value::as_str).unwrap_or("");
        if status == "unavailable" || status == "error" {
            let msg = state
                .get("error")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("The broker is not available; showing no live mirror.")
                .to_string();
            return Err(SourceError::BrokerUnavailable(msg));
        }
    }
    let positions: Vec<BrokerOpenPosition> = meta
        .get("positions")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(to_position).collect())
        .unwrap_or_default();

    let per_page: usize = 1000;
    let mut deals: Vec<BrokerDeal> = Vec::new();
    let mut before_dealt_at: Option<i64> = None;
    let mut before_id: Option<i64> = None;
    for _page in 0..20 {
        let mut query = format!("limit={per_page}");
        if let (Some(at), Some(id)) = (before_dealt_at, before_id) {
            query.push_str(&format!("&beforeDealtAt={at}&beforeId={id}"));
        }
        let body = runtime_request(
            python_base,
            &format!("{base}/fills?{query}"),
            reqwest::Method::GET,
            None,
        )
        .await?;
        let rows = body
            .get("fills")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for row in &rows {
            deals.push(to_deal(row));
        }
        if rows.len() < per_page {
            break;
        }
        let last = rows.last().and_then(Value::as_object);
        let last_at = last.and_then(|r| r.get("dealtAt")).map(|v| num(Some(v), f64::NAN));
        let last_id = last.and_then(|r| r.get("id")).map(|v| num(Some(v), f64::NAN));
        match (last_at, last_id) {
            (Some(a), Some(i)) if a.is_finite() && i.is_finite() => {
                before_dealt_at = Some(a as i64);
                before_id = Some(i as i64);
            }
            _ => break,
        }
    }
    Ok(BrokerMirror { deals, positions })
}

/// Refresh the broker's reconciled mirror through the Python harness.
pub(crate) async fn sync_broker_mirror(
    python_base: &str,
    connection_id: &str,
    days: Option<f64>,
) -> Result<Value, SourceError> {
    let path = format!(
        "/trading/connections/{}/sync",
        percent_encode_component(connection_id)
    );
    let body = match days {
        Some(d) => json!({ "days": d }),
        None => json!({}),
    };
    runtime_request(python_base, &path, reqwest::Method::POST, Some(body)).await
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        let c = *b;
        if c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'~') {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

/* ------------------------------------------------------------ projection */

#[derive(Clone, Debug)]
pub(crate) struct AttributionRule {
    #[allow(dead_code)]
    connection_id: Option<String>,
    magic: Option<f64>,
    comment_match: Option<String>,
    symbol_match: Option<String>,
    strategy_id: Option<String>,
    setup_id: Option<String>,
    tag_names: Vec<String>,
    priority: f64,
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub(crate) struct ProjectedFill {
    pub(crate) deal_ticket: f64,
    pub(crate) order_ticket: Option<f64>,
    pub(crate) position_ticket: f64,
    pub(crate) side: String,
    pub(crate) entry: String,
    pub(crate) volume: f64,
    pub(crate) price: f64,
    pub(crate) commission: f64,
    pub(crate) swap: f64,
    pub(crate) profit: f64,
    pub(crate) magic: f64,
    pub(crate) comment: Option<String>,
    pub(crate) dealt_at_ms: i64,
    pub(crate) dealt_at: String,
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub(crate) struct ProjectedTrade {
    pub(crate) external_id: String,
    pub(crate) broker_connection_id: String,
    pub(crate) broker_position_ticket: f64,
    pub(crate) symbol: String,
    pub(crate) direction: String,
    pub(crate) entry: f64,
    pub(crate) exit: Option<f64>,
    pub(crate) stop_loss: Option<f64>,
    pub(crate) take_profit: Option<f64>,
    pub(crate) quantity: f64,
    pub(crate) entry_time: String,
    pub(crate) exit_time: Option<String>,
    pub(crate) status: String,
    pub(crate) net_pnl: f64,
    #[allow(dead_code)]
    pub(crate) gross_pnl: f64,
    #[allow(dead_code)]
    pub(crate) commission: f64,
    #[allow(dead_code)]
    pub(crate) fee: f64,
    #[allow(dead_code)]
    pub(crate) magic: f64,
    #[allow(dead_code)]
    pub(crate) comment: Option<String>,
    #[allow(dead_code)]
    pub(crate) pnl_basis: String,
    #[allow(dead_code)]
    pub(crate) contract_multiplier: Option<f64>,
    #[allow(dead_code)]
    pub(crate) tick_size: Option<f64>,
    #[allow(dead_code)]
    pub(crate) fill_count: usize,
    #[allow(dead_code)]
    pub(crate) fills: Vec<ProjectedFill>,
    pub(crate) strategy_id: Option<String>,
    pub(crate) setup_id: Option<String>,
    pub(crate) tag_names: Vec<String>,
}

pub(crate) struct ProjectionResult {
    pub(crate) trades: Vec<ProjectedTrade>,
    pub(crate) warnings: Vec<String>,
    pub(crate) skipped_deals: usize,
}

fn normalize_entry(raw: Option<&str>) -> &'static str {
    let v = raw
        .unwrap_or("")
        .trim()
        .to_lowercase()
        .replace([' ', '-'], "_");
    match v.as_str() {
        "in" => "in",
        "out" => "out",
        "inout" | "in_out" => "inout",
        "out_by" | "outby" => "out_by",
        _ => "unknown",
    }
}

fn side_direction(side: &str) -> Option<&'static str> {
    match side.trim().to_lowercase().as_str() {
        "buy" | "long" => Some("LONG"),
        "sell" | "short" => Some("SHORT"),
        _ => None,
    }
}

fn iso_ms(ms: Option<i64>) -> Option<String> {
    let ms = ms?;
    Some(iso_from_ms_local(ms))
}

fn iso_from_ms_local(ms: i64) -> String {
    // Reuse the shared formatter.
    crate::journal_trades::iso_from_ms(ms)
}

pub(crate) fn iso_str(ms: f64) -> Option<String> {
    if !ms.is_finite() {
        return None;
    }
    Some(crate::journal_trades::iso_from_ms(ms as i64))
}

fn map_symbol(symbol: &str, map: &HashMap<String, String>) -> String {
    let raw = symbol.trim();
    if let Some(v) = map.get(raw) {
        return v.clone();
    }
    let upper = raw.to_uppercase();
    for (k, v) in map {
        if k.trim().to_uppercase() == upper {
            return v.clone();
        }
    }
    raw.to_string()
}

fn glob_match(pattern: &str, value: &str) -> bool {
    let pat: Vec<char> = pattern.to_lowercase().chars().collect();
    let val: Vec<char> = value.to_lowercase().chars().collect();
    fn rec(p: &[char], v: &[char]) -> bool {
        if p.is_empty() {
            return v.is_empty();
        }
        match p[0] {
            '*' => {
                if rec(&p[1..], v) {
                    return true;
                }
                if v.is_empty() {
                    return false;
                }
                rec(p, &v[1..])
            }
            '?' => !v.is_empty() && rec(&p[1..], &v[1..]),
            c => !v.is_empty() && c == v[0] && rec(&p[1..], &v[1..]),
        }
    }
    rec(&pat, &val)
}

fn match_attribution(
    magic: f64,
    comment: Option<&str>,
    symbol: &str,
    rules: &[AttributionRule],
) -> Option<AttributionRule> {
    let mut ordered: Vec<&AttributionRule> = rules.iter().collect();
    ordered.sort_by(|a, b| {
        b.priority
            .partial_cmp(&a.priority)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    for rule in ordered {
        if let Some(m) = rule.magic {
            if m != magic {
                continue;
            }
        }
        if let Some(comment_match) = &rule.comment_match {
            if !comment_match.is_empty() {
                let needle = comment_match.trim().to_lowercase();
                if !needle.is_empty()
                    && !comment
                        .unwrap_or("")
                        .to_lowercase()
                        .contains(&needle)
                {
                    continue;
                }
            }
        }
        if let Some(symbol_match) = &rule.symbol_match {
            if !symbol_match.is_empty() {
                let pattern = symbol_match.trim();
                if !pattern.is_empty() && !glob_match(pattern, symbol) {
                    continue;
                }
            }
        }
        return Some(rule.clone());
    }
    None
}

struct Accumulator {
    position_ticket: f64,
    symbol: String,
    magic: f64,
    comment: Option<String>,
    direction: Option<&'static str>,
    in_volume: f64,
    in_notional: f64,
    out_volume: f64,
    out_notional: f64,
    first_dealt_at: f64,
    first_in_at: Option<f64>,
    last_out_at: Option<f64>,
    commission: f64,
    swap: f64,
    profit: f64,
    fill_count: usize,
    fills: Vec<ProjectedFill>,
    pnl_basis: &'static str,
}

fn accumulate(groups: &mut Vec<Accumulator>, deal: &BrokerDeal, warnings: &mut Vec<String>) {
    let ticket = deal.position_ticket.unwrap_or(0.0);
    if !(ticket > 0.0) || !ticket.is_finite() {
        warnings.push(format!(
            "deal {}: no position ticket, skipped",
            format_js_number(deal.deal_ticket)
        ));
        return;
    }
    let price = deal.price;
    let volume = deal.volume;
    let dealt_at = deal.dealt_at as f64;
    if !price.is_finite()
        || price <= 0.0
        || !volume.is_finite()
        || volume <= 0.0
        || !dealt_at.is_finite()
    {
        warnings.push(format!(
            "deal {}: invalid price/volume/time, skipped",
            format_js_number(deal.deal_ticket)
        ));
        return;
    }
    let entry = normalize_entry(deal.entry.as_deref());
    let side = side_direction(&deal.side);
    let idx = if let Some(i) = groups.iter().position(|g| g.position_ticket == ticket) {
        i
    } else {
        groups.push(Accumulator {
            position_ticket: ticket,
            symbol: deal.symbol.trim().to_string(),
            magic: if deal.magic.is_finite() {
                deal.magic
            } else {
                0.0
            },
            comment: deal.comment.clone(),
            direction: None,
            in_volume: 0.0,
            in_notional: 0.0,
            out_volume: 0.0,
            out_notional: 0.0,
            first_dealt_at: dealt_at,
            first_in_at: None,
            last_out_at: None,
            commission: 0.0,
            swap: 0.0,
            profit: 0.0,
            fill_count: 0,
            fills: Vec::new(),
            pnl_basis: "broker",
        });
        groups.len() - 1
    };
    let acc = &mut groups[idx];
    if acc.symbol.is_empty() && !deal.symbol.trim().is_empty() {
        acc.symbol = deal.symbol.trim().to_string();
    }
    if let Some(c) = deal.comment.as_deref().filter(|s| !s.is_empty()) {
        acc.comment = Some(c.to_string());
    }
    if deal.magic != 0.0 && deal.magic.is_finite() {
        acc.magic = deal.magic;
    }
    acc.fill_count += 1;
    acc.first_dealt_at = acc.first_dealt_at.min(dealt_at);
    acc.commission += if deal.commission.is_finite() {
        deal.commission
    } else {
        0.0
    };
    acc.swap += if deal.swap.is_finite() { deal.swap } else { 0.0 };
    acc.profit += if deal.profit.is_finite() {
        deal.profit
    } else {
        0.0
    };
    if deal.pnl_basis.as_deref() == Some("computed") {
        acc.pnl_basis = "computed";
    }
    acc.fills.push(ProjectedFill {
        deal_ticket: deal.deal_ticket,
        order_ticket: deal.order_ticket,
        position_ticket: deal.position_ticket.unwrap_or(ticket),
        side: deal.side.to_lowercase(),
        entry: entry.to_string(),
        volume,
        price,
        commission: if deal.commission.is_finite() {
            deal.commission
        } else {
            0.0
        },
        swap: if deal.swap.is_finite() { deal.swap } else { 0.0 },
        profit: if deal.profit.is_finite() {
            deal.profit
        } else {
            0.0
        },
        magic: if deal.magic.is_finite() { deal.magic } else { 0.0 },
        comment: deal.comment.clone(),
        dealt_at_ms: dealt_at as i64,
        dealt_at: iso_from_ms_local(dealt_at as i64),
    });

    let is_in = entry == "in" || entry == "inout";
    let is_out = entry == "out" || entry == "out_by" || entry == "inout";
    if entry == "unknown" {
        if acc.direction == Some("LONG") && side == Some("SHORT") {
            acc.out_volume += volume;
            acc.out_notional += price * volume;
            acc.last_out_at = Some(acc.last_out_at.unwrap_or(dealt_at).max(dealt_at));
            return;
        }
        if acc.direction == Some("SHORT") && side == Some("LONG") {
            acc.out_volume += volume;
            acc.out_notional += price * volume;
            acc.last_out_at = Some(acc.last_out_at.unwrap_or(dealt_at).max(dealt_at));
            return;
        }
        if let Some(s) = side {
            acc.direction = Some(s);
        }
        acc.in_volume += volume;
        acc.in_notional += price * volume;
        acc.first_in_at = Some(acc.first_in_at.unwrap_or(dealt_at).min(dealt_at));
        return;
    }
    if is_in {
        if let Some(s) = side {
            acc.direction = Some(s);
        }
        acc.in_volume += volume;
        acc.in_notional += price * volume;
        acc.first_in_at = Some(acc.first_in_at.unwrap_or(dealt_at).min(dealt_at));
    }
    if is_out {
        if acc.direction.is_none() {
            if let Some(s) = side {
                acc.direction = Some(if s == "LONG" { "SHORT" } else { "LONG" });
            }
        }
        acc.out_volume += volume;
        acc.out_notional += price * volume;
        acc.last_out_at = Some(acc.last_out_at.unwrap_or(dealt_at).max(dealt_at));
    }
}

fn weighted_price(notional: f64, volume: f64) -> Option<f64> {
    if volume == 0.0 || !volume.is_finite() {
        return None;
    }
    let price = notional / volume;
    if price.is_finite() && price > 0.0 {
        Some(price)
    } else {
        None
    }
}

pub(crate) struct ProjectOptions<'a> {
    pub(crate) connection_id: &'a str,
    pub(crate) symbol_map: &'a HashMap<String, String>,
    pub(crate) rules: &'a [AttributionRule],
}

pub(crate) fn project_broker_trades(
    deals: &[BrokerDeal],
    positions: &[BrokerOpenPosition],
    options: ProjectOptions<'_>,
) -> ProjectionResult {
    let mut warnings: Vec<String> = Vec::new();
    let mut groups: Vec<Accumulator> = Vec::new();
    let mut skipped_deals = 0usize;
    for deal in deals {
        let before = warnings.len();
        accumulate(&mut groups, deal, &mut warnings);
        if warnings.len() > before {
            skipped_deals += 1;
        }
    }
    let mut open_by_ticket: Vec<&BrokerOpenPosition> = Vec::new();
    for p in positions {
        if p.ticket > 0.0 && !open_by_ticket.iter().any(|x| x.ticket == p.ticket) {
            open_by_ticket.push(p);
        }
    }
    for position in &open_by_ticket {
        if groups.iter().any(|g| g.position_ticket == position.ticket) {
            continue;
        }
        let opened_at = position.opened_at as f64;
        if !opened_at.is_finite() || opened_at <= 0.0 {
            warnings.push(format!(
                "position {}: missing open time, skipped",
                format_js_number(position.ticket)
            ));
            continue;
        }
        groups.push(Accumulator {
            position_ticket: position.ticket,
            symbol: position.symbol.trim().to_string(),
            magic: if position.magic.is_finite() {
                position.magic
            } else {
                0.0
            },
            comment: position.comment.clone(),
            direction: side_direction(&position.side),
            in_volume: if position.volume.is_finite() {
                position.volume
            } else {
                0.0
            },
            in_notional: (if position.open_price.is_finite() {
                position.open_price
            } else {
                0.0
            }) * (if position.volume.is_finite() {
                position.volume
            } else {
                0.0
            }),
            out_volume: 0.0,
            out_notional: 0.0,
            first_dealt_at: opened_at,
            first_in_at: Some(opened_at),
            last_out_at: None,
            commission: 0.0,
            swap: 0.0,
            profit: 0.0,
            fill_count: 0,
            fills: Vec::new(),
            pnl_basis: "broker",
        });
    }

    let mut trades: Vec<ProjectedTrade> = Vec::new();
    for acc in &groups {
        let ticket = acc.position_ticket;
        let snapshot = open_by_ticket.iter().find(|p| p.ticket == ticket).copied();
        if acc.symbol.is_empty() {
            warnings.push(format!(
                "position {}: no symbol, skipped",
                format_js_number(ticket)
            ));
            continue;
        }
        let direction = if let Some(s) = snapshot {
            side_direction(&s.side).or(acc.direction)
        } else {
            acc.direction
        };
        let Some(direction) = direction else {
            warnings.push(format!(
                "position {}: no direction, skipped",
                format_js_number(ticket)
            ));
            continue;
        };
        let quantity = if acc.in_volume > 0.0 {
            acc.in_volume
        } else if let Some(s) = snapshot {
            if s.volume.is_finite() {
                s.volume
            } else {
                0.0
            }
        } else {
            acc.out_volume
        };
        if !(quantity > 0.0) {
            warnings.push(format!(
                "position {}: no volume, skipped",
                format_js_number(ticket)
            ));
            continue;
        }
        let entry = weighted_price(acc.in_notional, acc.in_volume)
            .or_else(|| snapshot.map(|s| if s.open_price.is_finite() { s.open_price } else { 0.0 }))
            .or_else(|| {
                if acc.out_volume > 0.0 {
                    weighted_price(acc.out_notional, acc.out_volume)
                } else {
                    None
                }
            });
        let Some(entry) = entry.filter(|e| *e > 0.0) else {
            warnings.push(format!(
                "position {}: no usable entry price, skipped",
                format_js_number(ticket)
            ));
            continue;
        };
        let remaining = acc.in_volume - acc.out_volume;
        let is_open = snapshot.is_some() || remaining > EPSILON_DEFAULT;
        let exit = if is_open {
            None
        } else {
            weighted_price(acc.out_notional, acc.out_volume)
        };
        let entry_time = iso_ms(
            acc.first_in_at
                .unwrap_or(acc.first_dealt_at)
                .to_string()
                .parse::<f64>()
                .ok()
                .map(|v| v as i64),
        );
        // Use the floating value directly (avoid string roundtrip).
        let entry_time = entry_time
            .or_else(|| iso_str(acc.first_in_at.unwrap_or(acc.first_dealt_at)));
        let Some(entry_time) = entry_time else {
            warnings.push(format!(
                "position {}: no entry time, skipped",
                format_js_number(ticket)
            ));
            continue;
        };
        let exit_time = if is_open {
            None
        } else {
            iso_str(acc.last_out_at.unwrap_or(acc.first_dealt_at))
        };
        let symbol = map_symbol(&acc.symbol, options.symbol_map);
        let comment = snapshot
            .and_then(|s| s.comment.clone())
            .or_else(|| acc.comment.clone());
        let magic = snapshot
            .map(|s| {
                if s.magic != 0.0 && s.magic.is_finite() {
                    s.magic
                } else {
                    acc.magic
                }
            })
            .unwrap_or(acc.magic);
        let rule = match_attribution(magic, comment.as_deref(), &symbol, options.rules);
        let mut fills = acc.fills.clone();
        fills.sort_by_key(|f| f.dealt_at_ms);
        trades.push(ProjectedTrade {
            external_id: format!("broker:{}:{}", options.connection_id, format_js_number(ticket)),
            broker_connection_id: options.connection_id.to_string(),
            broker_position_ticket: ticket,
            symbol,
            direction: direction.to_string(),
            entry,
            exit,
            stop_loss: snapshot.and_then(|s| s.stop_loss),
            take_profit: snapshot.and_then(|s| s.take_profit),
            quantity,
            entry_time,
            exit_time,
            status: if is_open { "open" } else { "closed" }.to_string(),
            gross_pnl: acc.profit,
            commission: -acc.commission,
            fee: -acc.swap,
            net_pnl: acc.profit + acc.commission + acc.swap,
            magic,
            comment,
            pnl_basis: acc.pnl_basis.to_string(),
            contract_multiplier: None,
            tick_size: None,
            fill_count: acc.fill_count,
            fills,
            strategy_id: rule.as_ref().and_then(|r| r.strategy_id.clone()),
            setup_id: rule.as_ref().and_then(|r| r.setup_id.clone()),
            tag_names: rule.map(|r| r.tag_names).unwrap_or_default(),
        });
    }
    trades.sort_by(|a, b| {
        let ta = crate::journal_trades::parse_ms(&b.entry_time).unwrap_or(0);
        let tb = crate::journal_trades::parse_ms(&a.entry_time).unwrap_or(0);
        ta.cmp(&tb)
    });

    // Contract multiplier calibration per symbol.
    let mut calibration: Vec<(String, f64, f64)> = Vec::new();
    for t in &trades {
        if t.status != "closed" {
            continue;
        }
        let Some(exit) = t.exit else { continue };
        let sign = if t.direction == "LONG" { 1.0 } else { -1.0 };
        let movement = (exit - t.entry) * sign;
        if movement.abs() < 1e-12 || !(t.quantity > 0.0) || t.gross_pnl.abs() < 1e-12 {
            continue;
        }
        if let Some(entry) = calibration.iter_mut().find(|(s, _, _)| s == &t.symbol) {
            entry.1 += t.gross_pnl;
            entry.2 += movement * t.quantity;
        } else {
            calibration.push((t.symbol.clone(), t.gross_pnl, movement * t.quantity));
        }
    }
    let mut multipliers: HashMap<String, f64> = HashMap::new();
    for (symbol, profit, denom) in calibration {
        if denom.abs() < 1e-12 {
            continue;
        }
        let m = profit / denom;
        if m.is_finite() && m > 0.0 && m < 1e9 {
            multipliers.insert(symbol, m);
        }
    }
    for t in &mut trades {
        t.contract_multiplier = multipliers.get(&t.symbol).copied();
    }

    // Tick size = smallest observed positive price increment per symbol.
    let mut prices_by_symbol: Vec<(String, HashSet<String>)> = Vec::new();
    for t in &trades {
        let bucket = if let Some(b) = prices_by_symbol.iter_mut().find(|(s, _)| s == &t.symbol) {
            b
        } else {
            prices_by_symbol.push((t.symbol.clone(), HashSet::new()));
            prices_by_symbol.last_mut().unwrap()
        };
        for f in &t.fills {
            if f.price > 0.0 {
                bucket.1.insert(format!("{:.12}", f.price));
            }
        }
    }
    let mut ticks: HashMap<String, f64> = HashMap::new();
    for (symbol, set) in prices_by_symbol {
        let mut sorted: Vec<f64> = set
            .iter()
            .filter_map(|s| s.parse::<f64>().ok())
            .filter(|p| *p > 0.0)
            .collect();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mut tick: Option<f64> = None;
        for i in 1..sorted.len() {
            let diff = sorted[i] - sorted[i - 1];
            if diff > 1e-12 && tick.map(|t| diff < t).unwrap_or(true) {
                tick = Some(diff);
            }
        }
        if let Some(t) = tick.filter(|t| t.is_finite()) {
            ticks.insert(symbol, t);
        }
    }
    for t in &mut trades {
        t.tick_size = ticks.get(&t.symbol).copied();
    }

    ProjectionResult {
        trades,
        warnings,
        skipped_deals,
    }
}

pub(crate) fn sanitize_projection(
    mut trade: ProjectedTrade,
    valid_strategies: &HashSet<String>,
    valid_setups: &HashSet<String>,
) -> ProjectedTrade {
    if trade
        .strategy_id
        .as_ref()
        .map(|id| !valid_strategies.contains(id))
        .unwrap_or(false)
    {
        trade.strategy_id = None;
    }
    if trade
        .setup_id
        .as_ref()
        .map(|id| !valid_setups.contains(id))
        .unwrap_or(false)
    {
        trade.setup_id = None;
    }
    trade
}

/* ------------------------------------------------------------ context + preview */

pub(crate) struct Context {
    pub(crate) link_id: Option<String>,
    pub(crate) enabled: bool,
    pub(crate) backfill_days: i64,
    pub(crate) last_synced_at: Option<String>,
    pub(crate) account_id: Option<String>,
    pub(crate) symbol_map: HashMap<String, String>,
    pub(crate) rules: Vec<AttributionRule>,
    pub(crate) valid_strategies: HashSet<String>,
    pub(crate) valid_setups: HashSet<String>,
}

fn parse_symbol_map(raw: Option<String>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(raw) = raw else {
        return out;
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) else {
        return out;
    };
    for (k, v) in map {
        if let Some(v) = v.as_str() {
            let k = k.trim();
            let v = v.trim();
            if !k.is_empty() && !v.is_empty() {
                out.insert(k.to_string(), v.to_string());
            }
        }
    }
    out
}

fn parse_tags(raw: Option<String>) -> Vec<String> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Array(arr)) => arr
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

pub(crate) async fn load_context(
    pool: &SqlitePool,
    profile_id: &str,
    connection_id: &str,
) -> Result<Context, String> {
    let link = sqlx::query(
        "SELECT id, enabled, backfillDays, lastSyncedAt, accountId, symbolMap \
         FROM JournalBrokerLink WHERE profileId = ?1 AND connectionId = ?2 LIMIT 1",
    )
    .bind(profile_id)
    .bind(connection_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let (link_id, enabled, backfill_days, last_synced_at, account_id, symbol_map) = match link {
        Some(row) => (
            Some(row.try_get::<String, _>("id").unwrap_or_default()),
            row.try_get::<i64, _>("enabled").unwrap_or(1) != 0,
            row.try_get::<i64, _>("backfillDays").unwrap_or(90),
            row.try_get::<Option<String>, _>("lastSyncedAt").ok().flatten(),
            row.try_get::<Option<String>, _>("accountId").ok().flatten(),
            parse_symbol_map(row.try_get::<Option<String>, _>("symbolMap").ok().flatten()),
        ),
        None => (None, false, 90, None, None, HashMap::new()),
    };
    let rule_rows = sqlx::query(
        "SELECT connectionId, magic, commentMatch, symbolMatch, strategyId, setupId, tagNames, priority \
         FROM BrokerAttributionRule WHERE profileId = ?1 ORDER BY priority DESC, createdAt ASC",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut rules = Vec::new();
    for row in &rule_rows {
        let rule_conn: Option<String> = row.try_get("connectionId").ok().flatten();
        if let Some(rc) = &rule_conn {
            if !rc.is_empty() && rc != connection_id {
                continue;
            }
        }
        rules.push(AttributionRule {
            connection_id: rule_conn,
            magic: row
                .try_get::<Option<f64>, _>("magic")
                .ok()
                .flatten()
                .or_else(|| row.try_get::<Option<i64>, _>("magic").ok().flatten().map(|v| v as f64)),
            comment_match: row.try_get("commentMatch").ok().flatten(),
            symbol_match: row.try_get("symbolMatch").ok().flatten(),
            strategy_id: row.try_get("strategyId").ok().flatten(),
            setup_id: row.try_get("setupId").ok().flatten(),
            tag_names: parse_tags(row.try_get("tagNames").ok().flatten()),
            priority: row.try_get::<f64, _>("priority").unwrap_or(0.0),
        });
    }
    let strategies: HashSet<String> = sqlx::query_scalar::<_, String>(
        "SELECT id FROM Strategy WHERE profileId = ?1",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?
    .into_iter()
    .collect();
    let setups: HashSet<String> =
        sqlx::query_scalar::<_, String>("SELECT id FROM Setup WHERE profileId = ?1")
            .bind(profile_id)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?
            .into_iter()
            .collect();
    Ok(Context {
        link_id,
        enabled,
        backfill_days,
        last_synced_at,
        account_id,
        symbol_map,
        rules,
        valid_strategies: strategies,
        valid_setups: setups,
    })
}

fn zero_preview(connection_id: &str, link_id: Option<String>, ok: bool, error: Option<String>) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("ok".into(), json!(ok));
    obj.insert("connectionId".into(), json!(connection_id));
    obj.insert(
        "linkId".into(),
        link_id.map(Value::String).unwrap_or(Value::Null),
    );
    obj.insert("willImport".into(), json!(0));
    obj.insert("willUpdate".into(), json!(0));
    obj.insert("unchanged".into(), json!(0));
    obj.insert("ignored".into(), json!(0));
    obj.insert("openPositions".into(), json!(0));
    obj.insert("totalProjected".into(), json!(0));
    obj.insert("skippedDeals".into(), json!(0));
    obj.insert("warnings".into(), json!([]));
    obj.insert("sample".into(), json!([]));
    if let Some(err) = error {
        obj.insert("error".into(), json!(err));
    }
    Value::Object(obj)
}

async fn preview_journal_broker(
    pool: &SqlitePool,
    python_base: &str,
    profile_id: &str,
    connection_id: &str,
) -> Result<Value, String> {
    let ctx = load_context(pool, profile_id, connection_id).await?;
    let link_id = ctx.link_id.clone();
    let mirror = match read_broker_mirror(python_base, connection_id).await {
        Ok(m) => m,
        Err(err) => return Ok(zero_preview(connection_id, link_id, false, Some(err.message().to_string()))),
    };
    let result = project_broker_trades(
        &mirror.deals,
        &mirror.positions,
        ProjectOptions {
            connection_id,
            symbol_map: &ctx.symbol_map,
            rules: &ctx.rules,
        },
    );
    let projected: Vec<ProjectedTrade> = result
        .trades
        .into_iter()
        .map(|t| sanitize_projection(t, &ctx.valid_strategies, &ctx.valid_setups))
        .collect();
    let existing_rows = sqlx::query(
        "SELECT externalId, ignoredAt FROM Trade WHERE profileId = ?1 AND brokerConnectionId = ?2 AND externalId IS NOT NULL",
    )
    .bind(profile_id)
    .bind(connection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut existing: HashMap<String, Option<String>> = HashMap::new();
    for row in &existing_rows {
        if let Ok(ext) = row.try_get::<String, _>("externalId") {
            existing.insert(ext, row.try_get::<Option<String>, _>("ignoredAt").ok().flatten());
        }
    }
    let mut will_import = 0usize;
    let mut will_update = 0usize;
    let mut ignored = 0usize;
    for trade in &projected {
        match existing.get(&trade.external_id) {
            Some(Some(_)) => ignored += 1,
            Some(None) => will_update += 1,
            None => will_import += 1,
        }
    }
    let open_positions = projected.iter().filter(|t| t.status == "open").count();
    let total_projected = projected.len();
    let sample: Vec<Value> = projected
        .iter()
        .take(10)
        .map(|t| {
            json!({
                "symbol": t.symbol,
                "direction": t.direction,
                "entry": t.entry,
                "exit": t.exit,
                "quantity": t.quantity,
                "netPnl": t.net_pnl,
                "status": t.status,
                "entryTime": t.entry_time,
                "exitTime": t.exit_time,
            })
        })
        .collect();
    Ok(json!({
        "ok": true,
        "connectionId": connection_id,
        "linkId": link_id,
        "willImport": will_import,
        "willUpdate": will_update,
        "unchanged": 0,
        "ignored": ignored,
        "openPositions": open_positions,
        "totalProjected": total_projected,
        "skippedDeals": result.skipped_deals,
        "warnings": result.warnings,
        "sample": sample,
    }))
}

/* ------------------------------------------------------------ route */

async fn preview_route(
    State(state): State<BrokerPreviewState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let rate_key = format!("journal-broker-preview:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 12, Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Too many preview requests; try again shortly" })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    let connection_id = query
        .get("connectionId")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if !is_valid_connection_id(&connection_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "A valid connectionId is required" })),
        )
            .into_response();
    }
    let pool = state.db.pool();
    let profile_id = match guest_profile(pool).await {
        Ok(id) => id,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Broker preview failed" })),
            )
                .into_response()
        }
    };
    match preview_journal_broker(pool, &state.python_base, &profile_id, &connection_id).await {
        Ok(payload) => Json(payload).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Broker preview failed" })),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    fn deal(ticket: f64, pos: Option<f64>, side: &str, entry: Option<&str>, price: f64, vol: f64, at: i64, pnl: f64) -> BrokerDeal {
        BrokerDeal {
            deal_ticket: ticket,
            position_ticket: pos,
            symbol: "AAPL".into(),
            side: side.into(),
            entry: entry.map(str::to_string),
            volume: vol,
            price,
            profit: pnl,
            commission: -1.0,
            dealt_at: at,
            ..BrokerDeal::default()
        }
    }

    #[test]
    fn projects_closed_round_trip_and_snapshot_open_position() {
        let deals = vec![
            deal(1.0, Some(100.0), "buy", Some("in"), 100.0, 2.0, 1_000, 0.0),
            deal(2.0, Some(100.0), "sell", Some("out"), 110.0, 2.0, 2_000, 20.0),
        ];
        let res = project_broker_trades(
            &deals,
            &[],
            ProjectOptions {
                connection_id: "conn1",
                symbol_map: &HashMap::new(),
                rules: &[],
            },
        );
        assert_eq!(res.warnings.len(), 0);
        assert_eq!(res.skipped_deals, 0);
        assert_eq!(res.trades.len(), 1);
        let t = &res.trades[0];
        assert_eq!(t.external_id, "broker:conn1:100");
        assert_eq!(t.status, "closed");
        assert_eq!(t.entry, 100.0);
        assert_eq!(t.exit, Some(110.0));
        assert_eq!(t.quantity, 2.0);
        assert_eq!(t.net_pnl, 18.0);
        assert_eq!(t.fill_count, 2);

        let positions = vec![BrokerOpenPosition {
            ticket: 200.0,
            symbol: "MSFT".into(),
            side: "sell".into(),
            volume: 1.5,
            open_price: 300.0,
            stop_loss: Some(310.0),
            take_profit: Some(280.0),
            opened_at: 3_000,
            ..BrokerOpenPosition::default()
        }];
        let res = project_broker_trades(
            &[],
            &positions,
            ProjectOptions {
                connection_id: "conn1",
                symbol_map: &HashMap::new(),
                rules: &[],
            },
        );
        assert_eq!(res.trades.len(), 1);
        let open = &res.trades[0];
        assert_eq!(open.status, "open");
        assert_eq!(open.direction, "SHORT");
        assert_eq!(open.entry, 300.0);
        assert_eq!(open.stop_loss, Some(310.0));
        assert_eq!(open.take_profit, Some(280.0));
        assert_eq!(open.exit, None);
    }

    #[test]
    fn skips_invalid_deals_and_applies_symbol_map_and_rule() {
        let deals = vec![
            BrokerDeal {
                deal_ticket: 1.0,
                position_ticket: None,
                symbol: "AAPL".into(),
                side: "buy".into(),
                entry: Some("in".into()),
                volume: 1.0,
                price: 10.0,
                dealt_at: 1000,
                ..BrokerDeal::default()
            },
            BrokerDeal {
                deal_ticket: 2.0,
                position_ticket: Some(50.0),
                symbol: "XAUUSD".into(),
                side: "buy".into(),
                entry: Some("in".into()),
                volume: 1.0,
                price: 2000.0,
                dealt_at: 1000,
                ..BrokerDeal::default()
            },
            BrokerDeal {
                deal_ticket: 3.0,
                position_ticket: Some(50.0),
                symbol: "XAUUSD".into(),
                side: "sell".into(),
                entry: Some("out".into()),
                volume: 1.0,
                price: 2010.0,
                profit: 10.0,
                dealt_at: 2000,
                ..BrokerDeal::default()
            },
        ];
        let mut map = HashMap::new();
        map.insert("XAUUSD".to_string(), "GOLD".to_string());
        let rules = vec![AttributionRule {
            connection_id: None,
            magic: None,
            comment_match: None,
            symbol_match: Some("go*".into()),
            strategy_id: Some("s1".into()),
            setup_id: Some("badsetup".into()),
            tag_names: vec!["news".into()],
            priority: 1.0,
        }];
        let res = project_broker_trades(
            &deals,
            &[],
            ProjectOptions {
                connection_id: "conn1",
                symbol_map: &map,
                rules: &rules,
            },
        );
        assert_eq!(res.skipped_deals, 1);
        assert_eq!(res.warnings.len(), 1);
        assert_eq!(res.trades.len(), 1);
        let t = &res.trades[0];
        assert_eq!(t.symbol, "GOLD");
        assert_eq!(t.strategy_id.as_deref(), Some("s1"));
        assert_eq!(t.setup_id.as_deref(), Some("badsetup"));
        let mut strategies = HashSet::new();
        strategies.insert("s1".to_string());
        let setups = HashSet::new();
        let sanitized = sanitize_projection(t.clone(), &strategies, &setups);
        assert_eq!(sanitized.strategy_id.as_deref(), Some("s1"));
        assert!(sanitized.setup_id.is_none());
        // Contract multiplier calibrated from the closed gross P&L:
        // move = 10 * 1 volume, gross = 10 -> multiplier 1.
        assert_eq!(t.contract_multiplier, Some(1.0));
        assert_eq!(t.tick_size, Some(10.0));
    }

    async fn setup_preview_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-broker-preview-test-{}-{}-{}.db",
            std::process::id(),
            crate::journal_trades::now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT, name TEXT, currency TEXT, riskPerTrade REAL, accountSize REAL, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE JournalBrokerLink (id TEXT PRIMARY KEY, profileId TEXT, connectionId TEXT, accountId TEXT, enabled INTEGER DEFAULT 1, autoSync INTEGER DEFAULT 0, backfillDays INTEGER DEFAULT 90, lastDealAt INTEGER, lastSyncedAt TEXT, lastSyncStatus TEXT DEFAULT 'idle', lastError TEXT, symbolMap TEXT, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE BrokerAttributionRule (id TEXT PRIMARY KEY, profileId TEXT, connectionId TEXT, magic INTEGER, commentMatch TEXT, symbolMatch TEXT, strategyId TEXT, setupId TEXT, tagNames TEXT, priority INTEGER DEFAULT 0, createdAt TEXT)",
            "CREATE TABLE Strategy (id TEXT PRIMARY KEY, profileId TEXT)",
            "CREATE TABLE Setup (id TEXT PRIMARY KEY, profileId TEXT)",
            "CREATE TABLE Trade (id TEXT PRIMARY KEY, profileId TEXT, brokerConnectionId TEXT, externalId TEXT, ignoredAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn start_mock_runtime() -> String {
        use axum::routing::get as axum_get;
        let app = Router::new()
            .route(
                "/trading/connections/conn1/reconciliation",
                axum_get(|| async {
                    Json(json!({
                        "available": true,
                        "state": {"status": "ok", "error": null},
                        "positions": [{
                            "ticket": 200,
                            "symbol": "MSFT",
                            "side": "sell",
                            "volume": 1.0,
                            "openPrice": 300.0,
                            "currentPrice": 295.0,
                            "stopLoss": 310.0,
                            "takeProfit": 280.0,
                            "profit": 5.0,
                            "swap": 0,
                            "magic": 42,
                            "comment": "ICP",
                            "openedAt": 3000
                        }]
                    }))
                }),
            )
            .route(
                "/trading/connections/conn1/fills",
                axum_get(|| async {
                    Json(json!({
                        "fills": [
                            {"id": 1, "dealTicket": 1, "orderTicket": 11, "positionTicket": 100, "symbol": "AAPL", "side": "buy", "entry": "in", "volume": 2, "price": 100, "commission": -1, "swap": 0, "profit": 0, "magic": 7, "comment": null, "dealtAt": 1000},
                            {"id": 2, "dealTicket": 2, "orderTicket": 12, "positionTicket": 100, "symbol": "AAPL", "side": "sell", "entry": "out", "volume": 2, "price": 110, "commission": -1, "swap": 0, "profit": 20, "magic": 7, "comment": null, "dealtAt": 2000}
                        ]
                    }))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn preview_counts_imports_updates_and_ignored_without_writes() {
        let (db, path) = setup_preview_db().await;
        let pool = db.pool();
        let profile_id = guest_profile(pool).await.unwrap();
        sqlx::query("INSERT INTO JournalBrokerLink (id, profileId, connectionId, symbolMap, createdAt, updatedAt) VALUES ('l1', ?1, 'conn1', '{\"AAPL\":\"AAPL\"}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')")
            .bind(&profile_id)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO Trade (id, profileId, brokerConnectionId, externalId, ignoredAt) VALUES ('t1', ?1, 'conn1', 'broker:conn1:100', NULL)")
            .bind(&profile_id)
            .execute(pool)
            .await
            .unwrap();
        let base = start_mock_runtime().await;
        let state = BrokerPreviewState {
            db: db.clone(),
            python_base: base,
        };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));
        let resp = preview_route(
            State(state.clone()),
            Query(HashMap::from([("connectionId".into(), "conn1".into())])),
            headers.clone(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["connectionId"], "conn1");
        assert_eq!(body["linkId"], "l1");
        assert_eq!(body["willImport"], 1);
        assert_eq!(body["willUpdate"], 1);
        assert_eq!(body["unchanged"], 0);
        assert_eq!(body["ignored"], 0);
        assert_eq!(body["openPositions"], 1);
        assert_eq!(body["totalProjected"], 2);
        assert_eq!(body["skippedDeals"], 0);
        let sample = body["sample"].as_array().unwrap();
        assert_eq!(sample.len(), 2);
        // First sample is the open MSFT position (newest entryTime 3000).
        assert_eq!(sample[0]["symbol"], "MSFT");
        assert_eq!(sample[0]["status"], "open");
        assert_eq!(sample[0]["direction"], "SHORT");
        assert_eq!(sample[1]["symbol"], "AAPL");
        assert_eq!(sample[1]["netPnl"], 18.0);

        // Preview never writes any trade rows.
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM Trade")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(count, 1);

        // Broker unavailable -> ok:false preview payload.
        let unavailable_base = {
            let app = Router::new().route(
                "/trading/connections/conn1/reconciliation",
                axum::routing::get(|| async { Json(json!({"available": false, "error": {"message": "broker down"}})) }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            tokio::spawn(async move {
                let _ = axum::serve(listener, app).await;
            });
            format!("http://{addr}")
        };
        let resp = preview_route(
            State(BrokerPreviewState {
                db: db.clone(),
                python_base: unavailable_base,
            }),
            Query(HashMap::from([("connectionId".into(), "conn1".into())])),
            headers.clone(),
        )
        .await;
        let body: Value = {
            let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
                .await
                .unwrap();
            serde_json::from_slice(&bytes).unwrap()
        };
        assert_eq!(body["ok"], false);
        assert_eq!(body["linkId"], "l1");
        assert_eq!(body["error"], "broker down");

        // Invalid connectionId -> 400.
        let resp = preview_route(
            State(state),
            Query(HashMap::from([("connectionId".into(), "bad id!".into())])),
            headers,
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
