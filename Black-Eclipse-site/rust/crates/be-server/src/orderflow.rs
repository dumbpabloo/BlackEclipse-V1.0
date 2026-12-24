//! Native JDDS orderflow read/write routes.
//!
//! Ports the Prisma-backed `/api/orderflow/{capabilities,depth,trades,ingest,
//! footprints,tape,tpo,profile}` handlers. Every response is derived from real
//! stored `TradeTick`/`DepthSnapshot` rows; an empty window returns an explicit
//! unavailable reason, never a synthetic book or print.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

const MAX_TRADES: i64 = 120_000;
const MAX_TAPE_TRADES: i64 = 120_000;

#[derive(Clone)]
struct OrderflowState {
    db: JddsDb,
}

pub fn build_orderflow_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/orderflow/capabilities", get(capabilities))
        .route("/api/orderflow/depth", get(depth))
        .route("/api/orderflow/trades", get(trades))
        .route("/api/orderflow/ingest", axum::routing::post(ingest))
        .route("/api/orderflow/footprints", get(footprints))
        .route("/api/orderflow/tape", get(tape))
        .route("/api/orderflow/tpo", get(tpo))
        .route("/api/orderflow/profile", get(profile))
        .route("/api/orderflow/l3", get(l3_book))
        .route("/api/orderflow/live", get(live_orderflow))
        .route("/api/orderflow/options", get(options_chain))
        .route("/api/orderflow/stream", get(orderflow_stream))
        .with_state(OrderflowState { db })
}

/* ---------------------------------------------------------------- time utils */

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

/// Parse ISO-8601 / RFC-3339 timestamps (the DB's stored DateTime format).
fn parse_iso_ms(text: &str) -> Option<i64> {
    let s = text.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    let mut ms = days_from_civil(y, m, d) * 86_400_000;
    if bytes.len() > 10 {
        let time = &s[11..];
        let (main, offset_ms) = if let Some(t) = time.strip_suffix('Z').or_else(|| time.strip_suffix('z')) {
            (t, 0)
        } else if let Some(pos) = time.rfind(['+', '-']) {
            let sign = if time.as_bytes()[pos] == b'+' { 1 } else { -1 };
            let off = &time[pos + 1..];
            let mut parts = off.split(':');
            let oh: i64 = parts.next()?.parse().ok()?;
            let om: i64 = parts.next().unwrap_or("0").parse().ok()?;
            (time[..pos].trim_end(), sign * (oh * 3_600_000 + om * 60_000))
        } else {
            (time, 0)
        };
        let mut parts = main.split(':');
        let h: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let mi: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let sec_part = parts.next().unwrap_or("0");
        let (sec, frac_ms) = if let Some((sec, frac)) = sec_part.split_once('.') {
            let sec: i64 = sec.parse().ok()?;
            let mut digits = frac.chars().take(3).collect::<String>();
            while digits.len() < 3 {
                digits.push('0');
            }
            (sec, digits.parse::<i64>().ok()?)
        } else {
            (sec_part.parse().ok()?, 0)
        };
        ms += h * 3_600_000 + mi * 60_000 + sec * 1000 + frac_ms - offset_ms;
    }
    Some(ms)
}

/// Format epoch ms as a Prisma-compatible UTC DateTime string.
fn ms_to_iso(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    let h = rem / 3_600_000;
    let mi = (rem % 3_600_000) / 60_000;
    let sec = (rem % 60_000) / 1000;
    let frac = rem % 1000;
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{sec:02}.{frac:03}+00:00")
}

fn js_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn js_now_iso() -> String {
    let ms = js_now_ms();
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn parse_time(value: Option<&str>, fallback: i64, _now: i64) -> i64 {
    let Some(raw) = value else { return fallback };
    if raw.is_empty() {
        return fallback;
    }
    if let Ok(n) = raw.parse::<f64>() {
        if n.is_finite() && n > 0.0 {
            return n as i64;
        }
    }
    parse_iso_ms(raw).unwrap_or(fallback)
}

fn js_round(x: f64) -> f64 {
    // JS Math.round: half towards +Infinity.
    (x + 0.5).floor()
}

fn js_number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

/* -------------------------------------------------------------- tick math */

fn step_decimals(step: f64) -> u32 {
    if !step.is_finite() || step <= 0.0 {
        return 0;
    }
    let text = format!("{step}");
    if let Some(rest) = text.split("e-").nth(1) {
        return rest.parse::<u32>().unwrap_or(0).min(12);
    }
    if let Some(rest) = text.split("e+").nth(1) {
        let _ = rest;
        return 0;
    }
    match text.find('.') {
        Some(dot) => (text.len() - dot - 1) as u32,
        None => 0,
    }
}

fn price_to_ticks(price: f64, step: f64) -> f64 {
    js_round(price / step)
}

fn ticks_to_price(ticks: f64, step: f64) -> f64 {
    let decimals = step_decimals(step);
    let factor = 10f64.powi(decimals as i32);
    js_round(ticks * step * factor) / factor
}

fn round_to_step_nearest(price: f64, step: f64) -> f64 {
    ticks_to_price(price_to_ticks(price, step), step)
}

fn nice_step(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        return 1.0;
    }
    let power = raw.log10().floor();
    let base = 10f64.powf(power);
    let scaled = raw / base;
    let step = [1.0, 2.0, 2.5, 5.0, 10.0]
        .into_iter()
        .find(|c| scaled <= *c)
        .unwrap_or(10.0);
    step * base
}

#[derive(Clone, Copy)]
struct StoredTrade {
    ts: i64,
    price: f64,
    qty: f64,
    sell: bool,
}

fn derive_price_step(trades: &[StoredTrade]) -> f64 {
    if trades.is_empty() {
        return 0.01;
    }
    let mut prices: Vec<f64> = trades.iter().map(|t| t.price).collect();
    prices.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    prices.dedup();
    let mut min_gap = f64::INFINITY;
    for pair in prices.windows(2) {
        let gap = pair[1] - pair[0];
        if gap > 0.0 && gap < min_gap {
            min_gap = gap;
        }
    }
    if min_gap.is_finite() && min_gap > 0.0 {
        return min_gap;
    }
    let min = prices[0];
    let max = prices[prices.len() - 1];
    nice_step(((max - min) / 60.0).max(1e-8))
}

/* --------------------------------------------------------------- queries */

async fn fetch_trade_rows(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    venue: &str,
    from: i64,
    to: i64,
    ascending: bool,
    take: i64,
) -> Result<Vec<StoredTrade>, sqlx::Error> {
    let order = if ascending { "ASC" } else { "DESC" };
    let sql = format!(
        "SELECT CAST(ROUND(unixepoch(ts, 'subsec') * 1000) AS INTEGER) AS tsMs,
                price, qty, side
         FROM TradeTick
         WHERE symbol = ?1 AND ts >= ?2 AND ts <= ?3 AND (?4 = '' OR venue = ?4)
         ORDER BY ts {order} LIMIT ?5"
    );
    let rows = sqlx::query(&sql)
        .bind(symbol)
        .bind(ms_to_iso(from))
        .bind(ms_to_iso(to))
        .bind(venue)
        .bind(take.min(MAX_TRADES))
        .fetch_all(pool)
        .await?;
    Ok(rows
        .iter()
        .map(|row| StoredTrade {
            ts: row.get::<i64, _>("tsMs"),
            price: row.get::<f64, _>("price"),
            qty: row.get::<f64, _>("qty"),
            sell: row.get::<String, _>("side") == "sell",
        })
        .collect())
}

/* -------------------------------------------------------------- handlers */

async fn capabilities(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return Json(json!({"trades": false, "depth": false, "reason": "symbol required"}))
            .into_response();
    }
    let pool = state.db.pool();
    let trade_count = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM TradeTick WHERE symbol = ?1")
        .bind(&symbol)
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    let depth_count =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM DepthSnapshot WHERE symbol = ?1")
            .bind(&symbol)
            .fetch_one(pool)
            .await
            .unwrap_or(0);
    let latest_trade = sqlx::query(
        "SELECT CAST(ROUND(unixepoch(ts, 'subsec') * 1000) AS INTEGER) AS tsMs, venue
         FROM TradeTick WHERE symbol = ?1 ORDER BY ts DESC LIMIT 1",
    )
    .bind(&symbol)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let latest_depth = sqlx::query(
        "SELECT CAST(ROUND(unixepoch(ts, 'subsec') * 1000) AS INTEGER) AS tsMs, venue
         FROM DepthSnapshot WHERE symbol = ?1 ORDER BY ts DESC LIMIT 1",
    )
    .bind(&symbol)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let latest_trade_ts = latest_trade.as_ref().map(|r| r.get::<i64, _>("tsMs"));
    let trades_fresh = latest_trade_ts
        .map(|ts| js_now_ms() - ts <= 15 * 60_000)
        .unwrap_or(false);
    let venue = latest_trade
        .as_ref()
        .map(|r| r.get::<String, _>("venue"))
        .or_else(|| latest_depth.as_ref().map(|r| r.get::<String, _>("venue")));
    Json(json!({
        "symbol": symbol,
        "trades": trade_count > 0,
        "depth": depth_count > 0,
        "tradesFresh": trades_fresh,
        "tradeCount": trade_count,
        "depthCount": depth_count,
        "venue": venue,
        "latestTradeAt": latest_trade_ts.map(ms_to_iso),
        "latestDepthAt": latest_depth.as_ref().map(|r| ms_to_iso(r.get::<i64, _>("tsMs"))),
        "reason": if trade_count > 0 { Value::Null } else {
            json!("no stored prints for this symbol \u{2014} enable the orderflow collector (docs/charting-and-orderflow.md \u{a7}4.8 P0)")
        },
    }))
    .into_response()
}

fn parse_levels(raw: &str, limit: usize) -> Vec<Value> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .take(limit)
        .filter_map(|entry| {
            let arr = entry.as_array()?;
            if arr.len() < 2 {
                return None;
            }
            let price = js_number(&arr[0])?;
            let qty = js_number(&arr[1])?;
            Some(json!({"price": price, "qty": qty}))
        })
        .collect()
}

async fn depth(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "reason": "symbol required"})),
        )
            .into_response();
    }
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let requested: f64 = params
        .get("levels")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .unwrap_or(f64::NAN);
    let levels = if requested.is_finite() && requested > 0.0 {
        requested.floor().min(200.0) as usize
    } else {
        50
    };
    let sql = if venue.is_empty() {
        "SELECT CAST(ROUND(unixepoch(ts, 'subsec') * 1000) AS INTEGER) AS tsMs, bids, asks, venue
         FROM DepthSnapshot WHERE symbol = ?1 ORDER BY ts DESC LIMIT 1"
    } else {
        "SELECT CAST(ROUND(unixepoch(ts, 'subsec') * 1000) AS INTEGER) AS tsMs, bids, asks, venue
         FROM DepthSnapshot WHERE symbol = ?1 AND venue = ?2 ORDER BY ts DESC LIMIT 1"
    };
    let mut q = sqlx::query(sql).bind(&symbol);
    if !venue.is_empty() {
        q = q.bind(&venue);
    }
    let snapshot = q.fetch_optional(state.db.pool()).await.ok().flatten();
    let Some(snapshot) = snapshot else {
        return Json(json!({
            "symbol": symbol,
            "available": false,
            "reason": "no stored depth for this symbol \u{2014} the venue does not stream a book",
        }))
        .into_response();
    };
    let bids = parse_levels(&snapshot.get::<String, _>("bids"), levels);
    let asks = parse_levels(&snapshot.get::<String, _>("asks"), levels);
    let best_bid = bids.first().and_then(|v| v.get("price")).and_then(Value::as_f64);
    let best_ask = asks.first().and_then(|v| v.get("price")).and_then(Value::as_f64);
    let (spread, mid) = match (best_bid, best_ask) {
        (Some(b), Some(a)) => (json!(a - b), json!((b + a) / 2.0)),
        _ => (Value::Null, Value::Null),
    };
    Json(json!({
        "symbol": symbol,
        "available": true,
        "ts": snapshot.get::<i64, _>("tsMs"),
        "venue": snapshot.get::<String, _>("venue"),
        "bids": bids,
        "asks": asks,
        "spread": spread,
        "mid": mid,
    }))
    .into_response()
}

async fn trades(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"trades": [], "reason": "symbol required"})),
        )
            .into_response();
    }
    let now = js_now_ms();
    let from = parse_time(params.get("from").map(String::as_str), now - 86_400_000, now);
    let to = parse_time(params.get("to").map(String::as_str), now + 60_000, now);
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let requested: f64 = params
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let limit = if requested.is_finite() && requested > 0.0 {
        requested.floor().min(5_000.0) as i64
    } else {
        600
    };
    let sql =
        "SELECT CAST(ROUND(unixepoch(ts, 'subsec') * 1000) AS INTEGER) AS tsMs,
                price, qty, side, venue
         FROM TradeTick
         WHERE symbol = ?1 AND ts >= ?2 AND ts <= ?3 AND (?4 = '' OR venue = ?4)
         ORDER BY ts DESC LIMIT ?5";
    let rows = match sqlx::query(sql)
        .bind(&symbol)
        .bind(ms_to_iso(from))
        .bind(ms_to_iso(to))
        .bind(&venue)
        .bind(limit)
        .fetch_all(state.db.pool())
        .await
    {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"trades": [], "reason": "trades unavailable"})),
            )
                .into_response();
        }
    };
    let trades_json: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "ts": row.get::<i64, _>("tsMs"),
                "price": row.get::<f64, _>("price"),
                "qty": row.get::<f64, _>("qty"),
                "side": if row.get::<String, _>("side") == "sell" { "sell" } else { "buy" },
                "venue": row.get::<String, _>("venue"),
            })
        })
        .collect();
    Json(json!({
        "symbol": symbol,
        "from": from,
        "to": to,
        "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
        "count": trades_json.len(),
        "truncated": trades_json.len() as i64 >= limit,
        "trades": trades_json,
        "reason": if trades_json.is_empty() {
            json!("no stored prints in this window \u{2014} enable the orderflow collector")
        } else {
            Value::Null
        },
    }))
    .into_response()
}

async fn insert_trades(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    rows: &[Value],
) -> Result<usize, sqlx::Error> {
    let mut inserted = 0usize;
    for t in rows {
        let symbol = t.get("symbol").and_then(Value::as_str).unwrap_or("");
        let venue = t.get("venue").and_then(Value::as_str).unwrap_or("");
        let Some(side) = t.get("side").and_then(Value::as_str) else {
            continue;
        };
        let price = js_number(t.get("price").unwrap_or(&Value::Null));
        let qty = js_number(t.get("qty").unwrap_or(&Value::Null));
        let ts = js_number(t.get("ts").unwrap_or(&Value::Null));
        let (Some(price), Some(qty), Some(ts)) = (price, qty, ts) else {
            continue;
        };
        if !ts.is_finite() || price <= 0.0 || qty <= 0.0 {
            continue;
        }
        sqlx::query(
            "INSERT INTO TradeTick (symbol, venue, ts, price, qty, side, tradeId)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .bind(symbol)
        .bind(venue)
        .bind(ms_to_iso(ts as i64))
        .bind(price)
        .bind(qty)
        .bind(side)
        .bind(t.get("tradeId").and_then(Value::as_str))
        .execute(&mut **tx)
        .await?;
        inserted += 1;
    }
    Ok(inserted)
}

async fn ingest(
    State(state): State<OrderflowState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut trade_inputs: Vec<Value> = Vec::new();
    if let Some(Value::Array(raw)) = body.get("trades") {
        let mut seen = std::collections::HashSet::new();
        for entry in raw.iter().take(5_000) {
            let Some(t) = entry.as_object() else { continue };
            let Some(symbol) = t.get("symbol").and_then(Value::as_str) else { continue };
            let Some(venue) = t.get("venue").and_then(Value::as_str) else { continue };
            let side = match t.get("side").and_then(Value::as_str) {
                Some("sell") => "sell",
                Some("buy") => "buy",
                _ => continue,
            };
            let price = js_number(t.get("price").unwrap_or(&Value::Null));
            let qty = js_number(t.get("qty").unwrap_or(&Value::Null));
            let ts = js_number(t.get("ts").unwrap_or(&Value::Null));
            let (Some(price), Some(qty), Some(ts)) = (price, qty, ts) else { continue };
            if !price.is_finite() || !qty.is_finite() || !ts.is_finite() || price <= 0.0 || qty <= 0.0 {
                continue;
            }
            let trade_id = t.get("tradeId").and_then(Value::as_str).map(str::to_string);
            let key = match &trade_id {
                Some(id) => format!("{venue}|{}|{id}", symbol.to_uppercase()),
                None => format!(
                    "{venue}|{}|{ts}|{price}|{qty}|{side}",
                    symbol.to_uppercase()
                ),
            };
            if !seen.insert(key) {
                continue;
            }
            let mut out = Map::new();
            out.insert("symbol".into(), json!(symbol.to_uppercase()));
            out.insert("venue".into(), json!(venue));
            out.insert("ts".into(), json!(ts));
            out.insert("price".into(), json!(price));
            out.insert("qty".into(), json!(qty));
            out.insert("side".into(), json!(side));
            if let Some(id) = trade_id {
                out.insert("tradeId".into(), json!(id));
            }
            trade_inputs.push(Value::Object(out));
            if trade_inputs.len() >= 5_000 {
                break;
            }
        }
    }
    let mut depth_inputs: Vec<Value> = Vec::new();
    if let Some(Value::Array(raw)) = body.get("depth") {
        for entry in raw.iter().take(100) {
            let Some(d) = entry.as_object() else { continue };
            let Some(symbol) = d.get("symbol").and_then(Value::as_str) else { continue };
            let Some(venue) = d.get("venue").and_then(Value::as_str) else { continue };
            let Some(bids) = d.get("bids").and_then(Value::as_array) else { continue };
            if bids.is_empty() {
                continue;
            }
            let asks = d
                .get("asks")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let Some(ts) = d.get("ts").and_then(js_number) else { continue };
            if !ts.is_finite() {
                continue;
            }
            depth_inputs.push(json!({
                "symbol": symbol.to_uppercase(),
                "venue": venue,
                "ts": ts,
                "bids": bids,
                "asks": asks,
            }));
        }
    }

    let mut tx = match state.db.pool().begin().await {
        Ok(tx) => tx,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };
    if let Err(err) = insert_trades(&mut tx, &trade_inputs).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    for d in &depth_inputs {
        let symbol = d.get("symbol").and_then(Value::as_str).unwrap_or("");
        let venue = d.get("venue").and_then(Value::as_str).unwrap_or("");
        let ts = d.get("ts").and_then(Value::as_f64).unwrap_or(0.0) as i64;
        let bids = d.get("bids").cloned().unwrap_or_else(|| json!([]));
        let asks = d.get("asks").cloned().unwrap_or_else(|| json!([]));
        if let Err(err) = sqlx::query(
            "INSERT INTO DepthSnapshot (symbol, venue, ts, bids, asks)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .bind(symbol)
        .bind(venue)
        .bind(ms_to_iso(ts))
        .bind(bids.to_string())
        .bind(asks.to_string())
        .execute(&mut *tx)
        .await
        {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": err.to_string()})),
            )
                .into_response();
        }
    }
    if let Err(err) = tx.commit().await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err.to_string()})),
        )
            .into_response();
    }
    Json(json!({
        "success": true,
        "trades": trade_inputs.len(),
        "depth": depth_inputs.len(),
    }))
    .into_response()
}

/* -------------------------------------------------------------- footprints */

struct FootprintLevel {
    price: f64,
    buy: f64,
    sell: f64,
    buy_count: i64,
    sell_count: i64,
}

struct FootprintColumn {
    start: i64,
    end: i64,
    levels: Vec<FootprintLevel>,
    buy: f64,
    sell: f64,
    delta: f64,
    poc: Option<f64>,
    high: f64,
    low: f64,
}

fn bucket_ms_for_timeframe(tf: &str) -> i64 {
    match tf.to_lowercase().as_str() {
        "1m" => 60_000,
        "3m" => 180_000,
        "5m" => 300_000,
        "15m" => 900_000,
        "30m" => 1_800_000,
        "1h" => 3_600_000,
        "4h" => 14_400_000,
        "1d" => 86_400_000,
        _ => 60_000,
    }
}

fn build_footprint(trades: &[StoredTrade], bucket_ms: i64, step: f64) -> Vec<FootprintColumn> {
    use std::collections::BTreeMap;
    let mut by_bucket: BTreeMap<i64, BTreeMap<i64, (f64, f64, i64, i64)>> = BTreeMap::new();
    for trade in trades {
        if !trade.price.is_finite() || !trade.qty.is_finite() || trade.qty <= 0.0 {
            continue;
        }
        let start = trade.ts.div_euclid(bucket_ms) * bucket_ms;
        let price = round_to_step_nearest(trade.price, step);
        let ticks = price_to_ticks(price, step) as i64;
        let level = by_bucket
            .entry(start)
            .or_default()
            .entry(ticks)
            .or_insert((0.0, 0.0, 0, 0));
        if trade.sell {
            level.1 += trade.qty;
            level.3 += 1;
        } else {
            level.0 += trade.qty;
            level.2 += 1;
        }
    }
    let decimals = step_decimals(step);
    let factor = 10f64.powi(decimals as i32);
    let mut columns = Vec::new();
    for (start, levels_map) in by_bucket {
        let mut levels: Vec<FootprintLevel> = levels_map
            .into_iter()
            .map(|(ticks, (buy, sell, buy_count, sell_count))| {
                let raw_price = ticks_to_price(ticks as f64, step);
                FootprintLevel {
                    price: js_round(raw_price * factor) / factor,
                    buy,
                    sell,
                    buy_count,
                    sell_count,
                }
            })
            .collect();
        levels.sort_by(|a, b| a.price.partial_cmp(&b.price).unwrap_or(std::cmp::Ordering::Equal));
        let mut buy = 0.0;
        let mut sell = 0.0;
        let mut poc: Option<f64> = None;
        let mut poc_volume = -1.0;
        for level in &levels {
            let total = level.buy + level.sell;
            if total > 0.0 && total >= poc_volume {
                poc_volume = total;
                poc = Some(level.price);
            }
            buy += level.buy;
            sell += level.sell;
        }
        let low = levels.first().map(|l| l.price).unwrap_or(0.0);
        let high = levels.last().map(|l| l.price).unwrap_or(0.0);
        columns.push(FootprintColumn {
            start,
            end: start + bucket_ms,
            levels,
            buy,
            sell,
            delta: buy - sell,
            poc,
            high,
            low,
        });
    }
    columns
}

async fn footprints(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"columns": [], "reason": "symbol required"})),
        )
            .into_response();
    }
    let timeframe = params
        .get("timeframe")
        .map(|s| s.to_lowercase())
        .unwrap_or_else(|| "1m".into());
    let bucket_ms = bucket_ms_for_timeframe(&timeframe);
    let now = js_now_ms();
    let from = parse_time(params.get("from").map(String::as_str), now - 86_400_000, now);
    let to = parse_time(params.get("to").map(String::as_str), now + 60_000, now);
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let requested_step: f64 = params
        .get("priceStep")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let rows = match fetch_trade_rows(state.db.pool(), &symbol, &venue, from, to, true, MAX_TRADES).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"columns": [], "reason": "footprints unavailable"})),
            )
                .into_response();
        }
    };
    if rows.is_empty() {
        return Json(json!({
            "symbol": symbol,
            "timeframe": timeframe,
            "bucketMs": bucket_ms,
            "columns": [],
            "trades": 0,
            "derived": false,
            "reason": "no stored prints in this window \u{2014} enable the orderflow collector",
        }))
        .into_response();
    }
    let step = if requested_step.is_finite() && requested_step > 0.0 {
        requested_step
    } else {
        derive_price_step(&rows)
    };
    let mut columns = build_footprint(&rows, bucket_ms, step);
    let max_columns = 400usize;
    if columns.len() > max_columns {
        columns = columns.split_off(columns.len() - max_columns);
    }
    let truncated = rows.len() as i64 >= MAX_TRADES || columns.len() >= max_columns;
    let columns_json: Vec<Value> = columns
        .iter()
        .map(|column| {
            json!({
                "start": column.start,
                "end": column.end,
                "buy": column.buy,
                "sell": column.sell,
                "delta": column.delta,
                "poc": column.poc,
                "high": column.high,
                "low": column.low,
                "levels": column.levels.iter().map(|level| json!({
                    "price": level.price,
                    "buy": level.buy,
                    "sell": level.sell,
                    "buyCount": level.buy_count,
                    "sellCount": level.sell_count,
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    Json(json!({
        "symbol": symbol,
        "timeframe": timeframe,
        "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
        "bucketMs": bucket_ms,
        "step": step,
        "trades": rows.len(),
        "derived": false,
        "truncated": truncated,
        "columns": columns_json,
    }))
    .into_response()
}

/* ------------------------------------------------------------------ tape */

fn build_ladder(trades: &[StoredTrade], max_levels: Option<usize>) -> Value {
    let valid: Vec<&StoredTrade> = trades
        .iter()
        .filter(|t| t.ts as f64 != 0.0 && t.price.is_finite() && t.qty > 0.0)
        .collect();
    let step = if valid.is_empty() {
        0.01
    } else {
        let owned: Vec<StoredTrade> = valid.iter().map(|t| **t).collect();
        derive_price_step(&owned)
    };
    use std::collections::BTreeMap;
    let mut rows: BTreeMap<i64, (f64, f64, i64)> = BTreeMap::new();
    let mut buy_volume = 0.0;
    let mut sell_volume = 0.0;
    for trade in &valid {
        let bin = js_round(trade.price / step) * step;
        let key = (bin * 1e10).round() as i64;
        let row = rows.entry(key).or_insert((0.0, 0.0, 0));
        if trade.sell {
            row.1 += trade.qty;
            sell_volume += trade.qty;
        } else {
            row.0 += trade.qty;
            buy_volume += trade.qty;
        }
        row.2 += 1;
    }
    let mut levels: Vec<Value> = rows
        .into_iter()
        .rev()
        .map(|(key, (buy, sell, count))| {
            let price = key as f64 / 1e10;
            json!({
                "price": price,
                "buy": buy,
                "sell": sell,
                "total": buy + sell,
                "delta": buy - sell,
                "count": count,
            })
        })
        .collect();
    if let Some(max) = max_levels {
        if levels.len() > max {
            let mut best = 0usize;
            let mut best_total = -1.0;
            for (i, level) in levels.iter().enumerate() {
                let total = level["total"].as_f64().unwrap_or(0.0);
                if total > best_total {
                    best_total = total;
                    best = i;
                }
            }
            let half = max / 2;
            let start = best.saturating_sub(half).min(levels.len() - max);
            levels = levels[start..start + max].to_vec();
        }
    }
    let poc = levels
        .iter()
        .reduce(|best, level| {
            if level["total"].as_f64().unwrap_or(0.0) > best["total"].as_f64().unwrap_or(0.0) {
                level
            } else {
                best
            }
        })
        .map(|l| l["price"].clone())
        .unwrap_or(Value::Null);
    let max_total = levels
        .iter()
        .map(|l| l["total"].as_f64().unwrap_or(0.0))
        .fold(0.0, f64::max);
    json!({
        "levels": levels,
        "step": step,
        "buyVolume": buy_volume,
        "sellVolume": sell_volume,
        "delta": buy_volume - sell_volume,
        "poc": poc,
        "maxTotal": max_total,
        "trades": valid.len(),
    })
}

fn value_area(ladder: &Value) -> Value {
    let levels = ladder["levels"].as_array().cloned().unwrap_or_default();
    if levels.is_empty() {
        return json!({"poc": null, "vah": null, "val": null, "total": 0, "levels": [], "hvn": [], "lvn": []});
    }
    let total: f64 = levels.iter().map(|l| l["total"].as_f64().unwrap_or(0.0)).sum();
    let poc_price = ladder["poc"].clone();
    let poc_index = levels
        .iter()
        .position(|l| l["price"] == poc_price)
        .unwrap_or(0);
    let mut low = poc_index;
    let mut high = low;
    let mut covered = levels[low]["total"].as_f64().unwrap_or(0.0);
    let target = total * 0.7;
    while covered < target && (low > 0 || high < levels.len() - 1) {
        let below = if low > 0 {
            levels[low - 1]["total"].as_f64().unwrap_or(0.0)
        } else {
            -1.0
        };
        let above = if high < levels.len() - 1 {
            levels[high + 1]["total"].as_f64().unwrap_or(0.0)
        } else {
            -1.0
        };
        if above >= below {
            high += 1;
            covered += levels[high]["total"].as_f64().unwrap_or(0.0);
        } else {
            low -= 1;
            covered += levels[low]["total"].as_f64().unwrap_or(0.0);
        }
    }
    let vah = levels[low]["price"].clone();
    let val = levels[high]["price"].clone();
    let mut traded: Vec<Value> = levels
        .iter()
        .filter(|l| l["total"].as_f64().unwrap_or(0.0) > 0.0)
        .cloned()
        .collect();
    traded.sort_by(|a, b| {
        b["total"]
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&a["total"].as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let hvn: Vec<Value> = traded.iter().take(5).cloned().collect();
    let mut lvn_sorted = traded.clone();
    lvn_sorted.sort_by(|a, b| {
        a["total"]
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&b["total"].as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let lvn: Vec<Value> = lvn_sorted.into_iter().take(5).collect();
    json!({
        "poc": poc_price,
        "vah": vah,
        "val": val,
        "total": total,
        "levels": levels,
        "hvn": hvn,
        "lvn": lvn,
    })
}

fn summarize_flow(trades: &[StoredTrade]) -> Value {
    let mut buy_volume = 0.0;
    let mut sell_volume = 0.0;
    let mut cvd = 0.0;
    let mut ordered: Vec<&StoredTrade> = trades
        .iter()
        .filter(|t| t.price.is_finite() && t.qty > 0.0)
        .collect();
    ordered.sort_by_key(|t| t.ts);
    for trade in &ordered {
        if trade.sell {
            sell_volume += trade.qty;
            cvd -= trade.qty;
        } else {
            buy_volume += trade.qty;
            cvd += trade.qty;
        }
    }
    let total = buy_volume + sell_volume;
    json!({
        "buyVolume": buy_volume,
        "sellVolume": sell_volume,
        "delta": buy_volume - sell_volume,
        "buyShare": if total > 0.0 { buy_volume / total } else { 0.0 },
        "prints": ordered.len(),
        "cvd": cvd,
    })
}

async fn tape(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "reason": "symbol required", "trades": []})),
        )
            .into_response();
    }
    let now = js_now_ms();
    let from = parse_time(params.get("from").map(String::as_str), now - 86_400_000, now);
    let to = parse_time(params.get("to").map(String::as_str), now + 60_000, now);
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let requested_limit: f64 = params.get("limit").and_then(|s| s.parse().ok()).unwrap_or(f64::NAN);
    let limit = if requested_limit.is_finite() && requested_limit > 0.0 {
        requested_limit.floor().min(10_000.0) as usize
    } else {
        500
    };
    let requested_min: f64 = params
        .get("minNotional")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let min_notional = if requested_min.is_finite() && requested_min >= 0.0 {
        requested_min
    } else {
        100_000.0
    };
    let rows = match fetch_trade_rows(state.db.pool(), &symbol, &venue, from, to, true, MAX_TAPE_TRADES).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"available": false, "reason": "tape unavailable", "tape": []})),
            )
                .into_response();
        }
    };
    if rows.is_empty() {
        let ladder = build_ladder(&[], None);
        let va = value_area(&ladder);
        return Json(json!({
            "available": false, "symbol": symbol,
            "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
            "from": from, "to": to, "tape": [], "bigPrints": [], "ladder": ladder,
            "valueArea": va, "flow": summarize_flow(&[]),
            "reason": "no stored prints in this window \u{2014} enable the orderflow collector",
            "derived": false, "source": "jdds",
        }))
        .into_response();
    }
    let mut tape_rows: Vec<&StoredTrade> = rows
        .iter()
        .filter(|t| t.price.is_finite() && t.qty > 0.0)
        .collect();
    tape_rows.sort_by(|a, b| b.ts.cmp(&a.ts));
    let tape_json: Vec<Value> = tape_rows
        .iter()
        .take(limit.max(1))
        .map(|t| json!({
            "ts": t.ts, "price": t.price, "qty": t.qty,
            "side": if t.sell { "sell" } else { "buy" },
            "notional": t.price * t.qty,
        }))
        .collect();
    let mut big: Vec<Value> = rows
        .iter()
        .filter(|t| t.price.is_finite() && t.qty > 0.0 && t.price * t.qty >= min_notional)
        .map(|t| json!({
            "ts": t.ts, "price": t.price, "qty": t.qty,
            "side": if t.sell { "sell" } else { "buy" },
            "notional": t.price * t.qty, "big": true,
        }))
        .collect();
    big.sort_by(|a, b| {
        b["notional"]
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&a["notional"].as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    big.truncate(50);
    let ladder = build_ladder(&rows, Some(200));
    let va = value_area(&ladder);
    let venue_out = if venue.is_empty() { Value::Null } else { json!(venue) };
    Json(json!({
        "available": true,
        "symbol": symbol,
        "venue": venue_out,
        "from": from,
        "to": to,
        "derived": false,
        "source": "jdds",
        "trades": rows.len(),
        "truncated": rows.len() as i64 >= MAX_TAPE_TRADES,
        "tape": tape_json,
        "bigPrints": big,
        "ladder": ladder,
        "valueArea": va,
        "flow": summarize_flow(&rows),
        "retrievedAt": js_now_iso(),
        "freshness": "historical",
    }))
    .into_response()
}

/* ------------------------------------------------------------------- tpo */

fn build_tpo(trades: &[StoredTrade], bucket_ms: i64, step: Option<f64>, max_levels: Option<usize>) -> Value {
    let valid: Vec<&StoredTrade> = trades
        .iter()
        .filter(|t| t.price.is_finite() && t.qty > 0.0)
        .collect();
    let step = step.filter(|s| *s > 0.0).unwrap_or_else(|| {
        let owned: Vec<StoredTrade> = valid.iter().map(|t| **t).collect();
        derive_price_step(&owned)
    });
    if valid.is_empty() {
        return json!({
            "levels": [], "step": step, "bucketMs": bucket_ms, "periods": 0,
            "poc": null, "valueLow": null, "valueHigh": null, "total": 0,
            "initialBalance": null, "singlePrints": [],
        });
    }
    use std::collections::BTreeMap;
    let mut periods: BTreeMap<i64, std::collections::BTreeSet<i64>> = BTreeMap::new();
    let mut volume: BTreeMap<i64, (f64, f64)> = BTreeMap::new();
    for trade in &valid {
        let period = trade.ts.div_euclid(bucket_ms) * bucket_ms;
        let bin = (js_round(trade.price / step) * step * 1e10).round() as i64;
        periods.entry(period).or_default().insert(bin);
        let row = volume.entry(bin).or_insert((0.0, 0.0));
        if trade.sell {
            row.1 += trade.qty;
        } else {
            row.0 += trade.qty;
        }
    }
    let mut counts: BTreeMap<i64, i64> = BTreeMap::new();
    for touched in periods.values() {
        for price in touched {
            *counts.entry(*price).or_insert(0) += 1;
        }
    }
    let period_keys: Vec<i64> = periods.keys().cloned().collect();
    let letter_for = |index: usize| -> String {
        const LETTERS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        if index < LETTERS.len() {
            (LETTERS[index] as char).to_string()
        } else {
            let ch = LETTERS[index % LETTERS.len()] as char;
            format!("{ch}{}", index / LETTERS.len())
        }
    };
    let mut letters_by_price: BTreeMap<i64, Vec<String>> = BTreeMap::new();
    for (idx, key) in period_keys.iter().enumerate() {
        let letter = letter_for(idx);
        if let Some(touched) = periods.get(key) {
            for price in touched {
                letters_by_price.entry(*price).or_default().push(letter.clone());
            }
        }
    }
    let initial_balance = period_keys.first().and_then(|first| {
        let touched = periods.get(first)?;
        if touched.is_empty() {
            return None;
        }
        let min_bin = *touched.iter().next()? as f64 / 1e10;
        let max_bin = *touched.iter().next_back()? as f64 / 1e10;
        Some(json!({"low": min_bin, "high": max_bin}))
    });
    let mut levels: Vec<Value> = counts
        .iter()
        .rev()
        .map(|(price_key, count)| {
            let price = *price_key as f64 / 1e10;
            let (buy, sell) = volume.get(price_key).cloned().unwrap_or((0.0, 0.0));
            json!({
                "price": price,
                "count": count,
                "buy": buy,
                "sell": sell,
                "letters": letters_by_price.get(price_key).map(|l| l.join("")).unwrap_or_default(),
            })
        })
        .collect();
    let single_prints: Vec<f64> = levels
        .iter()
        .filter(|l| l["count"].as_i64() == Some(1))
        .filter_map(|l| l["price"].as_f64())
        .collect();
    let total: i64 = levels.iter().filter_map(|l| l["count"].as_i64()).sum();
    let poc = levels
        .iter()
        .reduce(|best, l| {
            if l["count"].as_i64().unwrap_or(0) > best["count"].as_i64().unwrap_or(0) {
                l
            } else {
                best
            }
        })
        .and_then(|l| l["price"].as_f64());
    let mut value_low: Option<f64> = None;
    let mut value_high: Option<f64> = None;
    if let Some(poc_price) = poc {
        if let Some(poc_index) = levels.iter().position(|l| l["price"].as_f64() == Some(poc_price)) {
            let mut low = poc_index;
            let mut high = poc_index;
            let mut covered = levels[poc_index]["count"].as_i64().unwrap_or(0) as f64;
            let target = total as f64 * 0.7;
            while covered < target && (low > 0 || high < levels.len() - 1) {
                let next_low = if low > 0 {
                    levels[low - 1]["count"].as_i64().unwrap_or(0) as f64
                } else {
                    -1.0
                };
                let next_high = if high < levels.len() - 1 {
                    levels[high + 1]["count"].as_i64().unwrap_or(0) as f64
                } else {
                    -1.0
                };
                if next_high >= next_low {
                    high += 1;
                    covered += levels[high]["count"].as_i64().unwrap_or(0) as f64;
                } else {
                    low -= 1;
                    covered += levels[low]["count"].as_i64().unwrap_or(0) as f64;
                }
            }
            value_high = levels[low]["price"].as_f64();
            value_low = levels[high]["price"].as_f64();
        }
    }
    if let Some(max) = max_levels {
        if levels.len() > max {
            let poc_index = poc
                .and_then(|p| levels.iter().position(|l| l["price"].as_f64() == Some(p)))
                .unwrap_or(0);
            let half = max / 2;
            let start = poc_index.saturating_sub(half).min(levels.len() - max);
            levels = levels[start..start + max].to_vec();
        }
    }
    json!({
        "levels": levels,
        "step": step,
        "bucketMs": bucket_ms,
        "periods": periods.len(),
        "poc": poc,
        "valueLow": value_low,
        "valueHigh": value_high,
        "total": total,
        "initialBalance": initial_balance,
        "singlePrints": single_prints,
    })
}

async fn tpo(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "reason": "symbol required"})),
        )
            .into_response();
    }
    let now = js_now_ms();
    let from = parse_time(params.get("from").map(String::as_str), now - 86_400_000, now);
    let to = parse_time(params.get("to").map(String::as_str), now + 60_000, now);
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let bucket_ms: f64 = params.get("bucketMs").and_then(|s| s.parse().ok()).unwrap_or(f64::NAN);
    let requested_step: f64 = params
        .get("priceStep")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let max_levels: f64 = params.get("maxLevels").and_then(|s| s.parse().ok()).unwrap_or(f64::NAN);
    let rows = match fetch_trade_rows(state.db.pool(), &symbol, &venue, from, to, true, MAX_TRADES).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"available": false, "reason": "tpo unavailable", "levels": []})),
            )
                .into_response();
        }
    };
    if rows.is_empty() {
        return Json(json!({
            "available": false, "symbol": symbol,
            "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
            "from": from, "to": to,
            "levels": [], "periods": 0, "poc": null, "valueLow": null, "valueHigh": null, "total": 0,
            "reason": "no stored prints in this window \u{2014} enable the orderflow collector",
            "derived": false, "source": "jdds",
        }))
        .into_response();
    }
    let profile = build_tpo(
        &rows,
        if bucket_ms.is_finite() && bucket_ms > 0.0 {
            bucket_ms as i64
        } else {
            30 * 60_000
        },
        if requested_step.is_finite() && requested_step > 0.0 {
            Some(requested_step)
        } else {
            None
        },
        if max_levels.is_finite() && max_levels > 0.0 {
            Some(max_levels.floor() as usize)
        } else {
            None
        },
    );
    let mut out = json!({
        "available": true,
        "symbol": symbol,
        "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
        "from": from, "to": to,
        "derived": false, "source": "jdds",
        "trades": rows.len(),
        "truncated": rows.len() as i64 >= MAX_TRADES,
    });
    if let (Some(out_obj), Some(profile_obj)) = (out.as_object_mut(), profile.as_object()) {
        for (k, v) in profile_obj {
            out_obj.insert(k.clone(), v.clone());
        }
        out_obj.insert("retrievedAt".into(), json!(js_now_iso()));
        out_obj.insert("freshness".into(), json!("historical"));
    }
    Json(out).into_response()
}

/* --------------------------------------------------------------- profile */

struct ProfileLevel {
    price: f64,
    buy: f64,
    sell: f64,
    total: f64,
}

fn volume_profile(trades: &[StoredTrade], step: f64, from: i64, to: i64, value_area_percent: f64) -> Value {
    let target_percent = value_area_percent.clamp(0.0, 100.0);
    use std::collections::BTreeMap;
    let mut rows: BTreeMap<i64, (f64, f64)> = BTreeMap::new();
    for trade in trades {
        if !trade.price.is_finite() || !trade.qty.is_finite() || trade.qty <= 0.0 {
            continue;
        }
        if trade.ts < from || trade.ts > to {
            continue;
        }
        let price = round_to_step_nearest(trade.price, step);
        let ticks = price_to_ticks(price, step) as i64;
        let row = rows.entry(ticks).or_insert((0.0, 0.0));
        if trade.sell {
            row.1 += trade.qty;
        } else {
            row.0 += trade.qty;
        }
    }
    let mut levels: Vec<ProfileLevel> = rows
        .into_iter()
        .map(|(ticks, (buy, sell))| ProfileLevel {
            price: ticks_to_price(ticks as f64, step),
            buy,
            sell,
            total: buy + sell,
        })
        .collect();
    levels.sort_by(|a, b| a.price.partial_cmp(&b.price).unwrap_or(std::cmp::Ordering::Equal));
    let mut buy = 0.0;
    let mut sell = 0.0;
    let mut poc: Option<f64> = None;
    let mut poc_index: i64 = -1;
    let mut poc_volume = -1.0;
    for (index, level) in levels.iter().enumerate() {
        buy += level.buy;
        sell += level.sell;
        if level.total > 0.0 && level.total >= poc_volume {
            poc_volume = level.total;
            poc = Some(level.price);
            poc_index = index as i64;
        }
    }
    let total = buy + sell;
    let value_area = if poc_index < 0 || total <= 0.0 {
        Value::Null
    } else {
        let target = total * target_percent / 100.0;
        let mut low = poc_index as usize;
        let mut high = low;
        let mut covered = levels[low].total;
        while covered < target && (low > 0 || high < levels.len() - 1) {
            let above = {
                let mut sum = 0.0;
                if high + 1 < levels.len() {
                    sum += levels[high + 1].total;
                }
                if high + 2 < levels.len() {
                    sum += levels[high + 2].total;
                }
                sum
            };
            let below = {
                let mut sum = 0.0;
                if low >= 1 {
                    sum += levels[low - 1].total;
                }
                if low >= 2 {
                    sum += levels[low - 2].total;
                }
                sum
            };
            if above == 0.0 && below == 0.0 {
                break;
            }
            if above >= below {
                high = (high + 2).min(levels.len() - 1);
                covered += above;
            } else {
                low = low.saturating_sub(2);
                covered += below;
            }
        }
        json!({
            "val": levels[low].price,
            "vah": levels[high].price,
            "volume": covered,
            "targetPercent": target_percent,
        })
    };
    json!({
        "levels": levels.iter().map(|l| json!({
            "price": l.price, "buy": l.buy, "sell": l.sell, "total": l.total,
        })).collect::<Vec<_>>(),
        "buy": buy,
        "sell": sell,
        "total": total,
        "poc": poc,
        "valueArea": value_area,
    })
}

async fn profile(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "reason": "symbol required"})),
        )
            .into_response();
    }
    let now = js_now_ms();
    let from = parse_time(params.get("from").map(String::as_str), now - 86_400_000, now);
    let to = parse_time(params.get("to").map(String::as_str), now + 60_000, now);
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let mode = params.get("mode").cloned().unwrap_or_else(|| "visible".into());
    let requested_step: f64 = params
        .get("priceStep")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let value_area_percent: f64 = params
        .get("valueAreaPercent")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let rows = match fetch_trade_rows(state.db.pool(), &symbol, &venue, from, to, true, MAX_TRADES).await {
        Ok(rows) => rows,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"available": false, "reason": "profile unavailable", "levels": []})),
            )
                .into_response();
        }
    };
    if rows.is_empty() {
        return Json(json!({
            "available": false, "symbol": symbol,
            "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
            "from": from, "to": to, "mode": mode,
            "levels": [],
            "reason": "no stored prints in this window \u{2014} enable the orderflow collector",
            "derived": false, "source": "jdds",
        }))
        .into_response();
    }
    let step = if requested_step.is_finite() && requested_step > 0.0 {
        requested_step
    } else {
        derive_price_step(&rows)
    };
    let percent = if value_area_percent.is_finite() && value_area_percent > 0.0 {
        value_area_percent
    } else {
        70.0
    };
    let profile = volume_profile(&rows, step, from, to, percent);
    let profile_obj = profile.as_object().cloned().unwrap_or_default();
    let levels = profile_obj.get("levels").cloned().unwrap_or_else(|| json!([]));
    Json(json!({
        "available": true,
        "symbol": symbol,
        "venue": if venue.is_empty() { Value::Null } else { json!(venue) },
        "from": from, "to": to, "mode": mode,
        "derived": false, "source": "jdds", "step": step,
        "trades": rows.len(),
        "truncated": rows.len() as i64 >= MAX_TRADES,
        "levels": levels,
        "buy": profile_obj.get("buy").cloned().unwrap_or(json!(0.0)),
        "sell": profile_obj.get("sell").cloned().unwrap_or(json!(0.0)),
        "total": profile_obj.get("total").cloned().unwrap_or(json!(0.0)),
        "poc": profile_obj.get("poc").cloned().unwrap_or(Value::Null),
        "valueArea": profile_obj.get("valueArea").cloned().unwrap_or(Value::Null),
        "retrievedAt": js_now_iso(),
        "freshness": "historical",
    }))
    .into_response()
}

/* ------------------------------------------------ external venue routes */

fn encode_uri_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric()
            || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')')
        {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn coinbase_product(symbol: &str) -> String {
    let raw = symbol.trim().to_uppercase();
    if !raw.is_empty()
        && raw.contains('-')
        && raw
            .split('-')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric()))
        && raw.matches('-').count() == 1
    {
        return raw;
    }
    let compact: String = raw.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    for quote in ["USDT", "USDC", "BUSD", "USD"] {
        if compact.ends_with(quote) && compact.len() > quote.len() {
            return format!("{}-USD", &compact[..compact.len() - quote.len()]);
        }
    }
    if compact.is_empty() {
        String::new()
    } else {
        format!("{compact}-USD")
    }
}

fn js_num(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Null => Some(0.0),
        _ => None,
    }
}

fn js_num_or_zero(value: Option<&Value>) -> f64 {
    js_num(value).unwrap_or(0.0)
}

fn parse_l3_side(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in items {
        let Some(arr) = entry.as_array() else { continue };
        if arr.len() < 3 {
            continue;
        }
        let Some(price) = js_num(arr.get(0)) else { continue };
        let Some(size) = js_num(arr.get(1)) else { continue };
        let order_id = match arr.get(2) {
            Some(v) if !v.is_null() => match v {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            },
            _ => String::new(),
        };
        if price <= 0.0 || size <= 0.0 || order_id.is_empty() {
            continue;
        }
        out.push(json!({"price": price, "size": size, "orderId": order_id}));
    }
    out
}

fn unavailable_l3(product: &str, reason: &str) -> Value {
    json!({
        "available": false,
        "source": "coinbase-l3",
        "product": product,
        "ts": js_now_ms(),
        "sequence": null,
        "bids": [],
        "asks": [],
        "bidLevels": 0,
        "askLevels": 0,
        "bidOrders": 0,
        "askOrders": 0,
        "bestBid": null,
        "bestAsk": null,
        "spread": null,
        "reason": reason,
    })
}

fn normalize_coinbase_l3(raw: &Value, product: &str) -> Value {
    let body = raw.as_object();
    let mut bids = parse_l3_side(body.and_then(|b| b.get("bids")));
    let mut asks = parse_l3_side(body.and_then(|b| b.get("asks")));
    bids.sort_by(|a, b| {
        b["price"]
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&a["price"].as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    asks.sort_by(|a, b| {
        a["price"]
            .as_f64()
            .unwrap_or(0.0)
            .partial_cmp(&b["price"].as_f64().unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let best_bid = bids
        .iter()
        .filter_map(|o| o["price"].as_f64())
        .fold(None::<f64>, |acc, v| Some(acc.map(|a| a.max(v)).unwrap_or(v)));
    let best_ask = asks
        .iter()
        .filter_map(|o| o["price"].as_f64())
        .fold(None::<f64>, |acc, v| Some(acc.map(|a| a.min(v)).unwrap_or(v)));
    let available = !bids.is_empty() || !asks.is_empty();
    let unique_prices = |items: &[Value]| -> usize {
        let mut set = std::collections::HashSet::new();
        for item in items {
            if let Some(v) = item["price"].as_f64() {
                set.insert(v.to_bits());
            }
        }
        set.len()
    };
    let bid_levels = unique_prices(&bids);
    let ask_levels = unique_prices(&asks);
    let bid_orders = bids.len();
    let ask_orders = asks.len();
    let sequence = match body.and_then(|b| b.get("sequence")) {
        Some(v) if !v.is_null() => js_num(Some(v)).map(|n| json!(n)).unwrap_or(Value::Null),
        _ => Value::Null,
    };
    let spread = match (best_bid, best_ask) {
        (Some(b), Some(a)) => json!(a - b),
        _ => Value::Null,
    };
    json!({
        "available": available,
        "source": "coinbase-l3",
        "product": product,
        "ts": js_now_ms(),
        "sequence": sequence,
        "bids": bids,
        "asks": asks,
        "bidLevels": bid_levels,
        "askLevels": ask_levels,
        "bidOrders": bid_orders,
        "askOrders": ask_orders,
        "bestBid": best_bid,
        "bestAsk": best_ask,
        "spread": spread,
        "reason": if available { Value::Null } else { json!(format!("Coinbase returned no level-3 orders for {product}")) },
    })
}

async fn fetch_json(
    url: &str,
    post_body: Option<&Value>,
    timeout_secs: u64,
) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = if let Some(body) = post_body {
        client
            .post(url)
            .header("content-type", "application/json")
            .json(body)
    } else {
        client.get(url)
    };
    req = req
        .header("accept", "application/json")
        .header("user-agent", "BlackEclipse/1.0");
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("{} from {}", resp.status(), url_host(url)));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

fn url_host(url: &str) -> String {
    url.split("://")
        .nth(1)
        .and_then(|rest| rest.split('/').next())
        .unwrap_or(url)
        .to_string()
}

async fn l3_book(
    State(_state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let product = coinbase_product(&symbol);
    if product.is_empty() {
        return Json(unavailable_l3("", "symbol is required")).into_response();
    }
    let url = format!(
        "https://api.exchange.coinbase.com/products/{}/book?level=3",
        encode_uri_component(&product)
    );
    match fetch_json(&url, None, 10).await {
        Ok(json) => Json(normalize_coinbase_l3(&json, &product)).into_response(),
        Err(message) => {
            if let Some(status) = message.split(" from ").next() {
                if message.contains(" from ") {
                    return Json(unavailable_l3(
                        &product,
                        &format!("Coinbase L3 returned HTTP {status} for {product}"),
                    ))
                    .into_response();
                }
            }
            Json(unavailable_l3(
                &product,
                &format!("Coinbase L3 unavailable ({message})"),
            ))
            .into_response()
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Venue {
    Binance,
    Bybit,
    Okx,
    Mexc,
    Hyperliquid,
}

impl Venue {
    fn parse(raw: &str) -> Option<Venue> {
        match raw {
            "binance" => Some(Venue::Binance),
            "bybit" => Some(Venue::Bybit),
            "okx" => Some(Venue::Okx),
            "mexc" => Some(Venue::Mexc),
            "hyperliquid" => Some(Venue::Hyperliquid),
            _ => None,
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Venue::Binance => "binance",
            Venue::Bybit => "bybit",
            Venue::Okx => "okx",
            Venue::Mexc => "mexc",
            Venue::Hyperliquid => "hyperliquid",
        }
    }
}

struct VenueTarget {
    venue: Venue,
    ticker: String,
}

fn compact_symbol(symbol: &str) -> String {
    symbol
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

fn split_base_quote(symbol: &str, preferred_quote: &str) -> Option<(String, String)> {
    let compact = compact_symbol(symbol);
    if compact.is_empty() {
        return None;
    }
    for quote in ["USDT", "USDC", "USD", "BTC", "ETH"] {
        if compact.ends_with(quote) && compact.len() > quote.len() {
            let base = &compact[..compact.len() - quote.len()];
            let chosen = if quote == "USD" {
                preferred_quote.to_string()
            } else {
                quote.to_string()
            };
            return Some((base.to_string(), chosen));
        }
    }
    Some((compact, preferred_quote.to_string()))
}

fn resolve_venue_target(symbol: &str, requested: &str) -> Option<VenueTarget> {
    let trimmed = requested.trim().to_lowercase();
    let venue_raw: &str = if trimmed.is_empty() {
        "binance"
    } else {
        trimmed.as_str()
    };
    let venue = Venue::parse(venue_raw)?;
    if venue == Venue::Binance {
        let compact = compact_symbol(symbol);
        if compact.is_empty() {
            return None;
        }
        if compact.ends_with("USDT") {
            return Some(VenueTarget { venue, ticker: compact });
        }
        for quote in ["USDC", "USD", "BTC", "ETH"] {
            if compact.ends_with(quote) && compact.len() > quote.len() {
                let base = &compact[..compact.len() - quote.len()];
                if base.len() >= 2 {
                    let chosen = if quote == "USD" { "USDT" } else { quote };
                    return Some(VenueTarget {
                        venue,
                        ticker: format!("{base}{chosen}"),
                    });
                }
            }
        }
        return Some(VenueTarget {
            venue,
            ticker: format!("{compact}USDT"),
        });
    }
    let (base, quote) = split_base_quote(symbol, "USDT")?;
    let ticker = match venue {
        Venue::Hyperliquid => base,
        Venue::Bybit | Venue::Mexc => format!("{base}{quote}"),
        Venue::Okx => format!("{base}-{quote}"),
        Venue::Binance => unreachable!(),
    };
    Some(VenueTarget { venue, ticker })
}

fn map_levels(raw: Option<&Value>) -> Vec<Value> {
    let Some(items) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let (price, qty) = if let Some(arr) = item.as_array() {
            (
                js_num_or_zero(arr.get(0)),
                js_num_or_zero(arr.get(1)),
            )
        } else if let Some(obj) = item.as_object() {
            (
                js_num_or_zero(obj.get("price")),
                js_num_or_zero(obj.get("qty").or_else(|| obj.get("size"))),
            )
        } else {
            continue;
        };
        if price > 0.0 && qty > 0.0 {
            out.push(json!({"price": price, "qty": qty}));
        }
    }
    out
}

async fn fetch_venue_trades(
    venue: Venue,
    ticker: &str,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let cap = limit.clamp(1, 1000);
    let mut out = Vec::new();
    match venue {
        Venue::Binance => {
            let url = format!(
                "https://api.binance.com/api/v3/trades?symbol={}&limit={cap}",
                encode_uri_component(ticker)
            );
            let body = fetch_json(&url, None, 8).await?;
            if let Some(rows) = body.as_array() {
                for row in rows {
                    let price = js_num_or_zero(row.get("price"));
                    let qty = js_num_or_zero(row.get("qty"));
                    if price > 0.0 && qty > 0.0 {
                        out.push(json!({
                            "ts": js_num_or_zero(row.get("time")),
                            "price": price, "qty": qty,
                            "side": if row.get("isBuyerMaker").and_then(Value::as_bool) == Some(true) { "sell" } else { "buy" },
                            "tradeId": row.get("id").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default(),
                            "venue": venue.as_str(),
                        }));
                    }
                }
            }
        }
        Venue::Bybit => {
            let url = format!(
                "https://api.bybit.com/v5/market/recent-trade?category=spot&symbol={}&limit={}",
                encode_uri_component(ticker),
                cap.min(1000)
            );
            let body = fetch_json(&url, None, 8).await?;
            let rows = body
                .get("result")
                .and_then(|r| r.get("list"))
                .and_then(Value::as_array)
                .cloned()
                .ok_or_else(|| "bybit returned no trade list".to_string())?;
            for row in rows {
                let price = js_num_or_zero(row.get("price"));
                let qty = js_num_or_zero(row.get("size"));
                if price > 0.0 && qty > 0.0 {
                    let side = row
                        .get("side")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_lowercase();
                    out.push(json!({
                        "ts": js_num_or_zero(row.get("time")),
                        "price": price, "qty": qty,
                        "side": if side == "sell" { "sell" } else { "buy" },
                        "tradeId": row.get("execId").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default(),
                        "venue": venue.as_str(),
                    }));
                }
            }
        }
        Venue::Okx => {
            let url = format!(
                "https://www.okx.com/api/v5/market/trades?instId={}&limit={}",
                encode_uri_component(ticker),
                cap.min(500)
            );
            let body = fetch_json(&url, None, 8).await?;
            let code = body.get("code").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default();
            let rows = body.get("data").and_then(Value::as_array).cloned();
            if code != "0" || rows.is_none() {
                return Err(body
                    .get("msg")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("okx returned no trades")
                    .to_string());
            }
            for row in rows.unwrap_or_default() {
                let price = js_num_or_zero(row.get("px"));
                let qty = js_num_or_zero(row.get("sz"));
                if price > 0.0 && qty > 0.0 {
                    let side = row
                        .get("side")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_lowercase();
                    out.push(json!({
                        "ts": js_num_or_zero(row.get("ts")),
                        "price": price, "qty": qty,
                        "side": if side == "sell" { "sell" } else { "buy" },
                        "tradeId": row.get("tradeId").and_then(Value::as_str).unwrap_or(""),
                        "venue": venue.as_str(),
                    }));
                }
            }
        }
        Venue::Hyperliquid => {
            let body = fetch_json(
                "https://api.hyperliquid.xyz/info",
                Some(&json!({"type": "recentTrades", "coin": ticker})),
                8,
            )
            .await?;
            let rows = body
                .as_array()
                .cloned()
                .ok_or_else(|| "hyperliquid returned no trades".to_string())?;
            for row in rows.iter().rev().take(cap).collect::<Vec<_>>().into_iter().rev() {
                let price = js_num_or_zero(row.get("px"));
                let qty = js_num_or_zero(row.get("sz"));
                if price > 0.0 && qty > 0.0 {
                    let side_raw = row.get("side").and_then(Value::as_str).unwrap_or("");
                    let sell = side_raw.eq_ignore_ascii_case("A") || side_raw.eq_ignore_ascii_case("sell");
                    out.push(json!({
                        "ts": js_num_or_zero(row.get("time")),
                        "price": price, "qty": qty,
                        "side": if sell { "sell" } else { "buy" },
                        "tradeId": row.get("tid").or_else(|| row.get("hash")).and_then(Value::as_str).unwrap_or(""),
                        "venue": venue.as_str(),
                    }));
                }
            }
        }
        Venue::Mexc => {
            let url = format!(
                "https://api.mexc.com/api/v3/trades?symbol={}&limit={cap}",
                encode_uri_component(ticker)
            );
            let body = fetch_json(&url, None, 8).await?;
            if let Some(rows) = body.as_array() {
                for row in rows {
                    let price = js_num_or_zero(row.get("price"));
                    let qty = js_num_or_zero(row.get("qty"));
                    if price > 0.0 && qty > 0.0 {
                        out.push(json!({
                            "ts": js_num_or_zero(row.get("time")),
                            "price": price, "qty": qty,
                            "side": if row.get("isBuyerMaker").and_then(Value::as_bool) == Some(true) { "sell" } else { "buy" },
                            "tradeId": row.get("id").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default(),
                            "venue": venue.as_str(),
                        }));
                    }
                }
            }
        }
    }
    Ok(out)
}

async fn fetch_venue_depth(venue: Venue, ticker: &str, limit: usize) -> Result<Value, String> {
    let size = limit.clamp(1, 500);
    match venue {
        Venue::Binance => {
            let url = format!(
                "https://api.binance.com/api/v3/depth?symbol={}&limit={size}",
                encode_uri_component(ticker)
            );
            let body = fetch_json(&url, None, 8).await?;
            Ok(json!({
                "available": true, "ts": js_now_ms(), "venue": venue.as_str(),
                "bids": map_levels(body.get("bids")),
                "asks": map_levels(body.get("asks")),
            }))
        }
        Venue::Bybit => {
            let url = format!(
                "https://api.bybit.com/v5/market/orderbook?category=spot&symbol={}&limit={size}",
                encode_uri_component(ticker)
            );
            let body = fetch_json(&url, None, 8).await?;
            let result = body.get("result").cloned().unwrap_or_else(|| json!({}));
            let ts = js_num(result.get("ts")).filter(|v| *v != 0.0).unwrap_or(js_now_ms() as f64);
            Ok(json!({
                "available": true, "ts": ts, "venue": venue.as_str(),
                "bids": map_levels(result.get("b")),
                "asks": map_levels(result.get("a")),
            }))
        }
        Venue::Okx => {
            let url = format!(
                "https://www.okx.com/api/v5/market/books?instId={}&sz={size}",
                encode_uri_component(ticker)
            );
            let body = fetch_json(&url, None, 8).await?;
            let code = body.get("code").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default();
            let book = body
                .get("data")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .cloned();
            if code != "0" {
                return Err(body.get("msg").and_then(Value::as_str).unwrap_or("okx returned no book").to_string());
            }
            let Some(book) = book else {
                return Err("okx returned no book".into());
            };
            let ts = js_num(book.get("ts")).filter(|v| *v != 0.0).unwrap_or(js_now_ms() as f64);
            Ok(json!({
                "available": true, "ts": ts, "venue": venue.as_str(),
                "bids": map_levels(book.get("bids")),
                "asks": map_levels(book.get("asks")),
            }))
        }
        Venue::Hyperliquid => {
            let body = fetch_json(
                "https://api.hyperliquid.xyz/info",
                Some(&json!({"type": "l2Book", "coin": ticker})),
                8,
            )
            .await?;
            let levels = body.get("levels").and_then(Value::as_array).cloned().unwrap_or_default();
            let map_book = |raw: Option<&Value>| -> Vec<Value> {
                raw.and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|level| {
                                let obj = level.as_object()?;
                                let price = js_num_or_zero(obj.get("px"));
                                let qty = js_num_or_zero(obj.get("sz"));
                                (price > 0.0 && qty > 0.0).then(|| json!({"price": price, "qty": qty}))
                            })
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let mut bids = map_book(levels.get(0));
            let mut asks = map_book(levels.get(1));
            bids.truncate(size);
            asks.truncate(size);
            let ts = js_num(body.get("time")).filter(|v| *v != 0.0).unwrap_or(js_now_ms() as f64);
            Ok(json!({
                "available": true, "ts": ts, "venue": venue.as_str(),
                "bids": bids, "asks": asks,
            }))
        }
        Venue::Mexc => {
            let url = format!(
                "https://api.mexc.com/api/v3/depth?symbol={}&limit={size}",
                encode_uri_component(ticker)
            );
            let body = fetch_json(&url, None, 8).await?;
            Ok(json!({
                "available": true, "ts": js_now_ms(), "venue": venue.as_str(),
                "bids": map_levels(body.get("bids")),
                "asks": map_levels(body.get("asks")),
            }))
        }
    }
}

async fn live_orderflow(
    State(_state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let venue_param = params
        .get("venue")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let Some(target) = resolve_venue_target(&symbol, &venue_param) else {
        let reason = if venue_param.is_empty() {
            "no live book for this symbol — Binance lists crypto pairs only (or select venue=bybit|okx|mexc)".to_string()
        } else {
            format!("no live orderflow for {symbol} on {venue_param} — supported public venues: binance, bybit, okx, mexc")
        };
        return Json(json!({
            "available": false,
            "reason": reason,
            "trades": [],
            "depth": null,
        }))
        .into_response();
    };
    let requested: f64 = params
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(f64::NAN);
    let limit = if requested.is_finite() && requested != 0.0 {
        requested.min(500.0).max(20.0) as usize
    } else {
        200
    };
    let trades_res = fetch_venue_trades(target.venue, &target.ticker, limit).await;
    let depth_res = fetch_venue_depth(target.venue, &target.ticker, 100).await;
    match (trades_res, depth_res) {
        (Ok(trades), Ok(depth)) => {
            let available = !trades.is_empty();
            Json(json!({
                "available": available,
                "symbol": symbol,
                "ticker": target.ticker,
                "venue": target.venue.as_str(),
                "ts": js_now_ms(),
                "trades": trades,
                "depth": depth,
                "reason": if available { Value::Null } else { json!(format!("{} returned no prints for {}", target.venue.as_str(), target.ticker)) },
            }))
            .into_response()
        }
        (Err(err), _) | (_, Err(err)) => Json(json!({
            "available": false,
            "symbol": symbol,
            "venue": target.venue.as_str(),
            "reason": format!("{} live orderflow unavailable ({err})", target.venue.as_str()),
            "trades": [],
            "depth": null,
        }))
        .into_response(),
    }
}

/* --------------------------------------------------------------- options */

fn options_base_symbol(symbol: &str) -> String {
    let upper: String = symbol
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    for quote in ["USDT", "USDC", "BUSD", "USD"] {
        if upper.ends_with(quote) && upper.len() > quote.len() {
            return upper[..upper.len() - quote.len()].to_string();
        }
    }
    upper
}

fn options_source(symbol: &str) -> &'static str {
    let base = options_base_symbol(symbol);
    if ["BTC", "ETH", "SOL", "XRP"].contains(&base.as_str()) {
        "deribit"
    } else {
        "cboe"
    }
}

fn positive_num(value: Option<&Value>) -> Option<f64> {
    js_num(value).filter(|n| *n > 0.0)
}

fn iv_fraction(value: Option<&Value>) -> Option<f64> {
    let n = js_num(value)?;
    if n <= 0.0 {
        return None;
    }
    Some(if n > 3.0 { n / 100.0 } else { n })
}

fn utc_ymd_from_days(z_raw: i64) -> (i64, i64, i64) {
    let z = z_raw + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

fn date_utc_from_ms(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let (y, m, d) = utc_ymd_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

fn utc_ms(year: i64, month0: i64, day: i64, hour: i64) -> i64 {
    let m = month0 + 1;
    let y = if m <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    (era * 146_097 + doe - 719_468) * 86_400_000 + hour * 3_600_000
}

fn parse_deribit_instrument(name: &str) -> Option<(String, String, i64, f64, &'static str)> {
    if !name.is_ascii() {
        return None;
    }
    let upper = name.to_uppercase();
    let parts: Vec<&str> = upper.split('-').collect();
    if parts.len() != 4 {
        return None;
    }
    let (currency, date_code, strike_code, type_code) = (parts[0], parts[1], parts[2], parts[3]);
    let bytes = date_code.as_bytes();
    if bytes.len() < 6 || bytes.len() > 7 {
        return None;
    }
    let month_start = bytes.len() - 5;
    let day_part = &date_code[..month_start];
    let month_part = &date_code[month_start..month_start + 3];
    let year_part = &date_code[month_start + 3..];
    if day_part.is_empty() || day_part.len() > 2 || year_part.len() != 2 {
        return None;
    }
    if !day_part.chars().all(|c| c.is_ascii_digit()) || !year_part.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let month = match month_part {
        "JAN" => 1,
        "FEB" => 2,
        "MAR" => 3,
        "APR" => 4,
        "MAY" => 5,
        "JUN" => 6,
        "JUL" => 7,
        "AUG" => 8,
        "SEP" => 9,
        "OCT" => 10,
        "NOV" => 11,
        "DEC" => 12,
        _ => return None,
    };
    let day: i64 = day_part.parse().ok()?;
    let year = 2000 + year_part.parse::<i64>().ok()?;
    if !(1..=31).contains(&day) {
        return None;
    }
    let expiry_ms = utc_ms(year, month - 1, day, 8);
    let strike: f64 = strike_code.parse().ok()?;
    if !strike.is_finite() || strike <= 0.0 {
        return None;
    }
    let option_type = match type_code {
        "C" => "call",
        "P" => "put",
        _ => return None,
    };
    Some((
        currency.to_string(),
        date_utc_from_ms(expiry_ms),
        expiry_ms,
        strike,
        option_type,
    ))
}

fn dte_for(expiry_ms: i64, now_ms: i64) -> f64 {
    (((expiry_ms - now_ms) as f64) / 86_400_000.0).ceil().max(0.0)
}

#[allow(clippy::too_many_arguments)]
fn option_chain_row(
    contract: &str,
    expiry: &str,
    dte: f64,
    strike: f64,
    option_type: &str,
    bid: Option<f64>,
    ask: Option<f64>,
    last: Option<f64>,
    mark: Option<f64>,
    iv: Option<f64>,
    delta: Option<f64>,
    open_interest: Option<f64>,
    volume: Option<f64>,
) -> Value {
    json!({
        "contract": contract,
        "expiry": expiry,
        "dte": dte,
        "strike": strike,
        "type": option_type,
        "bid": bid,
        "ask": ask,
        "last": last,
        "mark": mark,
        "iv": iv,
        "delta": delta,
        "openInterest": open_interest,
        "volume": volume,
    })
}

fn options_unavailable(source: &str, symbol: &str, reason: &str) -> Value {
    json!({
        "available": false,
        "source": source,
        "underlying": symbol.to_uppercase(),
        "currency": if source == "cboe-delayed" { "USD".to_string() } else { options_base_symbol(symbol) },
        "spot": null,
        "expiries": [],
        "chain": [],
        "flow": [],
        "reason": reason,
    })
}

fn normalize_deribit_options(
    book_summary: Option<&Value>,
    trades: Option<&Value>,
    currency: &str,
    now: i64,
) -> Value {
    let currency = currency.to_uppercase();
    let rows = book_summary.and_then(Value::as_array).cloned().unwrap_or_default();
    let mut spot: Option<f64> = None;
    let mut chain: Vec<Value> = Vec::new();
    let mut expiry_order: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for raw in &rows {
        let Some(row) = raw.as_object() else { continue };
        let name = row.get("instrument_name").and_then(Value::as_str).unwrap_or("");
        let Some((_, expiry, expiry_ms, strike, option_type)) = parse_deribit_instrument(name) else {
            continue;
        };
        if spot.is_none() {
            spot = positive_num(row.get("underlying_price"));
        }
        let bid = positive_num(row.get("bid_price"));
        let ask = positive_num(row.get("ask_price"));
        let last = positive_num(row.get("last_price"));
        let mark = positive_num(row.get("mark_price"))
            .or_else(|| match (bid, ask) {
                (Some(b), Some(a)) => Some((b + a) / 2.0),
                _ => None,
            });
        let iv = iv_fraction(row.get("mark_iv"));
        chain.push(option_chain_row(
            name,
            &expiry,
            dte_for(expiry_ms, now),
            strike,
            option_type,
            bid,
            ask,
            last,
            mark,
            iv,
            None,
            js_num(row.get("open_interest")),
            js_num(row.get("volume")),
        ));
        expiry_order.insert(expiry, expiry_ms);
    }
    chain.sort_by(|a, b| {
        let ea = expiry_order.get(a["expiry"].as_str().unwrap_or("")).copied().unwrap_or(0);
        let eb = expiry_order.get(b["expiry"].as_str().unwrap_or("")).copied().unwrap_or(0);
        ea.cmp(&eb)
            .then_with(|| {
                a["strike"].as_f64().unwrap_or(0.0).partial_cmp(&b["strike"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a["type"].as_str().unwrap_or("").cmp(b["type"].as_str().unwrap_or("")))
    });

    let raw_trades: Vec<Value> = match trades {
        Some(Value::Object(obj)) => obj
            .get("trades")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    };
    let mut flows: Vec<Value> = Vec::new();
    for raw in &raw_trades {
        let Some(trade) = raw.as_object() else { continue };
        let name = trade.get("instrument_name").and_then(Value::as_str).unwrap_or("");
        let Some((_, expiry, _, strike, option_type)) = parse_deribit_instrument(name) else {
            continue;
        };
        let Some(price) = positive_num(trade.get("price")) else { continue };
        let Some(qty) = positive_num(trade.get("amount")) else { continue };
        let direction = trade
            .get("direction")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_lowercase();
        let side = match direction.as_str() {
            "buy" => "buy",
            "sell" => "sell",
            _ => "unknown",
        };
        let ts = js_num(trade.get("timestamp")).map(|n| n as i64).unwrap_or(now);
        flows.push(json!({
            "ts": ts,
            "contract": name,
            "expiry": expiry,
            "strike": strike,
            "type": option_type,
            "price": price,
            "qty": qty,
            "side": side,
            "notional": price * qty,
            "iv": iv_fraction(trade.get("iv")),
        }));
    }
    flows.sort_by_key(|f| -f["ts"].as_i64().unwrap_or(0));
    flows.truncate(200);

    let mut expiries: Vec<String> = chain
        .iter()
        .filter_map(|row| row["expiry"].as_str().map(str::to_string))
        .collect();
    expiries.sort();
    expiries.dedup();
    let available = !chain.is_empty();
    json!({
        "available": available,
        "source": "deribit-public",
        "underlying": currency,
        "currency": currency,
        "spot": spot,
        "expiries": expiries,
        "chain": chain,
        "flow": flows,
        "reason": if available { Value::Null } else { json!(format!("Deribit returned no option instruments for {currency}")) },
    })
}

fn parse_occ_symbol(symbol: &str) -> Option<(String, String, i64, f64, &'static str)> {
    let s = symbol.trim().to_uppercase();
    if s.len() < 15 || !s.is_ascii() {
        return None;
    }
    let root = &s[..s.len() - 15];
    let tail = &s[s.len() - 15..];
    if root.is_empty() {
        return None;
    }
    let bytes = tail.as_bytes();
    let two = |start: usize| -> Option<i64> {
        let a = bytes[start];
        let b = bytes[start + 1];
        if a.is_ascii_digit() && b.is_ascii_digit() {
            Some(((a - b'0') as i64) * 10 + (b - b'0') as i64)
        } else {
            None
        }
    };
    let yy = 2000 + two(0)?;
    let mm = two(2)?;
    let dd = two(4)?;
    let type_code = bytes[6];
    if type_code != b'C' && type_code != b'P' {
        return None;
    }
    if !(1..=12).contains(&mm) || !(1..=31).contains(&dd) {
        return None;
    }
    let strike_digits = &tail[7..];
    if !strike_digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let expiry_ms = utc_ms(yy, mm - 1, dd, 20);
    let strike = strike_digits.parse::<f64>().ok()? / 1000.0;
    if !strike.is_finite() || strike <= 0.0 {
        return None;
    }
    Some((
        root.to_string(),
        date_utc_from_ms(expiry_ms),
        expiry_ms,
        strike,
        if type_code == b'C' { "call" } else { "put" },
    ))
}

fn normalize_cboe_options(raw: &Value, symbol: &str, now: i64) -> Value {
    let root = raw.get("data").and_then(Value::as_object);
    let options = root
        .and_then(|r| r.get("options"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let spot = root.and_then(|r| positive_num(r.get("current_price")));
    let mut chain: Vec<Value> = Vec::new();
    let mut expiry_order: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for entry in &options {
        let Some(row) = entry.as_object() else { continue };
        let name = row.get("option").and_then(Value::as_str).unwrap_or("");
        let Some((_, expiry, expiry_ms, strike, option_type)) = parse_occ_symbol(name) else {
            continue;
        };
        let bid = positive_num(row.get("bid"));
        let ask = positive_num(row.get("ask"));
        let last = positive_num(row.get("last_trade_price"));
        let mark = match (bid, ask) {
            (Some(b), Some(a)) => Some((b + a) / 2.0),
            _ => last,
        };
        chain.push(option_chain_row(
            name,
            &expiry,
            dte_for(expiry_ms, now),
            strike,
            option_type,
            bid,
            ask,
            last,
            mark,
            iv_fraction(row.get("iv")),
            js_num(row.get("delta")),
            js_num(row.get("open_interest")),
            js_num(row.get("volume")),
        ));
        expiry_order.insert(expiry, expiry_ms);
    }
    chain.sort_by(|a, b| {
        let ea = expiry_order.get(a["expiry"].as_str().unwrap_or("")).copied().unwrap_or(0);
        let eb = expiry_order.get(b["expiry"].as_str().unwrap_or("")).copied().unwrap_or(0);
        ea.cmp(&eb)
            .then_with(|| {
                a["strike"].as_f64().unwrap_or(0.0).partial_cmp(&b["strike"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a["type"].as_str().unwrap_or("").cmp(b["type"].as_str().unwrap_or("")))
    });
    let mut expiries: Vec<String> = chain
        .iter()
        .filter_map(|row| row["expiry"].as_str().map(str::to_string))
        .collect();
    expiries.sort();
    expiries.dedup();
    let underlying = {
        let trimmed = symbol.trim().to_uppercase();
        if !trimmed.is_empty() {
            trimmed
        } else if let Some(first) = chain.first().and_then(|c| c["contract"].as_str()) {
            if first.len() >= 16 {
                first[..first.len() - 15].to_string()
            } else {
                String::new()
            }
        } else {
            String::new()
        }
    };
    let available = !chain.is_empty();
    json!({
        "available": available,
        "source": "cboe-delayed",
        "underlying": underlying,
        "currency": "USD",
        "spot": spot,
        "expiries": expiries,
        "chain": chain,
        "flow": [],
        "reason": if available { Value::Null } else { json!(format!("CBOE delayed quotes returned no option chain for {symbol}")) },
    })
}

async fn fetch_options_json(
    url: &str,
    headers: &[(&str, &str)],
) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(url);
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

async fn options_chain(
    State(_state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let market = params
        .get("market")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let base = options_base_symbol(&symbol);
    if base.is_empty() {
        return Json(options_unavailable("none", &symbol, "symbol is required")).into_response();
    }
    let source = if market == "CRYPTO" {
        "deribit"
    } else {
        options_source(&symbol)
    };
    if source == "deribit" {
        let currency = base;
        let encoded = encode_uri_component(&currency);
        let book_url = format!(
            "https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency={encoded}&kind=option"
        );
        let trades_url = format!(
            "https://www.deribit.com/api/v2/public/get_last_trades_by_currency?currency={encoded}&kind=option&count=100"
        );
        let defaults = [("accept", "application/json"), ("user-agent", "BlackEclipse/1.0")];
        let book = match fetch_options_json(&book_url, &defaults).await {
            Ok(v) => v,
            Err(message) => {
                return Json(options_unavailable(
                    "deribit-public",
                    &symbol,
                    &format!("Deribit public options unavailable ({message})"),
                ))
                .into_response();
            }
        };
        let trades = fetch_options_json(&trades_url, &defaults).await.ok();
        let book_result = book.get("result").cloned().unwrap_or(Value::Null);
        let trades_result = trades
            .and_then(|t| t.get("result").cloned())
            .unwrap_or(Value::Null);
        let payload = normalize_deribit_options(
            Some(&book_result),
            if trades_result.is_null() { None } else { Some(&trades_result) },
            &currency,
            js_now_ms(),
        );
        return Json(payload).into_response();
    }
    let url = format!(
        "https://cdn.cboe.com/api/global/delayed_quotes/options/{}.json",
        encode_uri_component(&base)
    );
    let headers = [
        ("accept", "application/json, text/plain, */*"),
        (
            "user-agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        ),
        ("accept-language", "en-US,en;q=0.9"),
        ("referer", "https://www.cboe.com/"),
    ];
    match fetch_options_json(&url, &headers).await {
        Ok(json) => Json(normalize_cboe_options(&json, &symbol, js_now_ms())).into_response(),
        Err(message) => Json(options_unavailable(
            "cboe-delayed",
            &symbol,
            &format!("CBOE delayed options unavailable ({message})"),
        ))
        .into_response(),
    }
}

/* --------------------------------------------------------- live SSE stream */

use std::collections::{HashSet, VecDeque};
use std::convert::Infallible;
use std::sync::OnceLock;
use std::time::Duration;

use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::unfold;
use tokio::sync::mpsc;

struct SeenPersist {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

static SEEN_PERSIST: OnceLock<tokio::sync::Mutex<SeenPersist>> = OnceLock::new();

fn persistence_enabled() -> bool {
    std::env::var("ORDERFLOW_STREAM_PERSIST").map(|v| v != "0").unwrap_or(true)
}

async fn remember_persist_keys(keys: Vec<String>) -> Vec<String> {
    let lock = SEEN_PERSIST.get_or_init(|| {
        tokio::sync::Mutex::new(SeenPersist {
            seen: HashSet::new(),
            order: VecDeque::new(),
        })
    });
    let mut state = lock.lock().await;
    let mut fresh = Vec::new();
    for key in keys {
        if state.seen.contains(&key) {
            continue;
        }
        state.seen.insert(key.clone());
        state.order.push_back(key.clone());
        if state.order.len() > 50_000 {
            if let Some(old) = state.order.pop_front() {
                state.seen.remove(&old);
            }
        }
        fresh.push(key);
    }
    fresh
}

async fn persist_stream_trades(
    pool: &sqlx::SqlitePool,
    trades: &[Value],
    symbol: &str,
) {
    if !persistence_enabled() || trades.is_empty() {
        return;
    }
    let upper = symbol.trim().to_uppercase();
    let mut rows: Vec<(String, String, i64, f64, f64, String, Option<String>)> = Vec::new();
    let mut keys = Vec::new();
    for trade in trades {
        let ts = js_num(trade.get("ts"));
        let price = js_num(trade.get("price"));
        let qty = js_num(trade.get("qty"));
        let (Some(ts), Some(price), Some(qty)) = (ts, price, qty) else {
            continue;
        };
        if price <= 0.0 || qty <= 0.0 {
            continue;
        }
        let venue = trade.get("venue").and_then(Value::as_str).unwrap_or("").to_string();
        let side = trade.get("side").and_then(Value::as_str).unwrap_or("buy").to_string();
        let trade_id = trade
            .get("tradeId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let key = match &trade_id {
            Some(id) => format!("{venue}|{upper}|{id}"),
            None => format!("{venue}|{upper}|{ts}|{price}|{qty}|{side}"),
        };
        keys.push(key);
        rows.push((upper.clone(), venue, ts as i64, price, qty, side, trade_id));
    }
    if rows.is_empty() {
        return;
    }
    let fresh_keys = remember_persist_keys(keys).await;
    let fresh_set: HashSet<String> = fresh_keys.into_iter().collect();
    for (symbol, venue, ts, price, qty, side, trade_id) in rows {
        let key = match &trade_id {
            Some(id) => format!("{venue}|{symbol}|{id}"),
            None => format!("{venue}|{symbol}|{ts}|{price}|{qty}|{side}"),
        };
        if !fresh_set.contains(&key) {
            continue;
        }
        let _ = sqlx::query(
            r#"INSERT INTO TradeTick (symbol, venue, ts, price, qty, side, tradeId)
               VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%f+00:00', ?3 / 1000.0, 'unixepoch'),
                       ?4, ?5, ?6, ?7)"#,
        )
        .bind(&symbol)
        .bind(&venue)
        .bind(ts as f64)
        .bind(price)
        .bind(qty)
        .bind(&side)
        .bind(&trade_id)
        .execute(pool)
        .await;
    }
}

async fn persist_stream_depth(pool: &sqlx::SqlitePool, depth: &Value, symbol: &str) {
    if !persistence_enabled() {
        return;
    }
    let upper = symbol.trim().to_uppercase();
    let venue = depth.get("venue").and_then(Value::as_str).unwrap_or("");
    let levels = |key: &str| -> Vec<Value> {
        depth
            .get(key)
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        let price = js_num(item.get("price"))?;
                        let qty = js_num(item.get("qty"))?;
                        if price > 0.0 && qty >= 0.0 {
                            Some(json!([price, qty]))
                        } else {
                            None
                        }
                    })
                    .take(100)
                    .collect()
            })
            .unwrap_or_default()
    };
    let bids = levels("bids");
    let asks = levels("asks");
    if bids.is_empty() && asks.is_empty() {
        return;
    }
    let ts = js_num(depth.get("ts")).map(|n| n as i64).unwrap_or_else(js_now_ms);
    let key = format!("depth|{venue}|{upper}|{ts}");
    if remember_persist_keys(vec![key]).await.is_empty() {
        return;
    }
    let _ = sqlx::query(
        r#"INSERT INTO DepthSnapshot (symbol, venue, ts, bids, asks)
           VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%f+00:00', ?3 / 1000.0, 'unixepoch'), ?4, ?5)"#,
    )
    .bind(&upper)
    .bind(venue)
    .bind(ts as f64)
    .bind(Value::Array(bids).to_string())
    .bind(Value::Array(asks).to_string())
    .execute(pool)
    .await;
}

type StreamFrame = (String, Value);

async fn stream_producer(
    pool: sqlx::SqlitePool,
    venue: Venue,
    ticker: String,
    symbol: String,
    tx: mpsc::Sender<StreamFrame>,
) {
    let mut seen: HashSet<String> = HashSet::new();
    let mut seen_order: VecDeque<String> = VecDeque::new();
    let mut failures = 0u32;
    let mut last_depth = 0i64;

    let mut push_trades = |raw: Vec<Value>, initial: bool| -> Vec<Value> {
        let mut fresh = Vec::new();
        for trade in raw {
            let trade_id = trade
                .get("tradeId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            if let Some(id) = trade_id {
                if seen.contains(id) {
                    continue;
                }
                seen.insert(id.to_string());
                seen_order.push_back(id.to_string());
                if seen_order.len() > 4000 {
                    if let Some(old) = seen_order.pop_front() {
                        seen.remove(&old);
                    }
                }
                fresh.push(trade);
            } else if initial {
                fresh.push(trade);
            }
        }
        fresh.sort_by_key(|t| js_num(t.get("ts")).unwrap_or(0.0) as i64);
        fresh
    };

    // Initial snapshot.
    let initial = tokio::join!(
        fetch_venue_trades(venue, &ticker, 500),
        fetch_venue_depth(venue, &ticker, 100)
    );
    match initial {
        (Ok(raw_trades), Ok(depth)) => {
            let fresh = push_trades(raw_trades, true);
            persist_stream_trades(&pool, &fresh, &symbol).await;
            if tx
                .send((
                    "snapshot".into(),
                    json!({
                        "symbol": symbol,
                        "ticker": ticker,
                        "venue": venue.as_str(),
                        "ts": js_now_ms(),
                        "trades": fresh,
                    }),
                ))
                .await
                .is_err()
            {
                return;
            }
            last_depth = js_now_ms();
            persist_stream_depth(&pool, &depth, &symbol).await;
            if tx.send(("depth".into(), depth)).await.is_err() {
                return;
            }
        }
        (Err(err), _) | (_, Err(err)) => {
            let _ = tx
                .send((
                    "status".into(),
                    json!({"symbol": symbol, "reason": err}),
                ))
                .await;
        }
    }

    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        match fetch_venue_trades(venue, &ticker, 50).await {
            Ok(raw_trades) => {
                let fresh = push_trades(raw_trades, false);
                persist_stream_trades(&pool, &fresh, &symbol).await;
                if !fresh.is_empty() {
                    if tx
                        .send((
                            "trades".into(),
                            json!({
                                "symbol": symbol,
                                "ticker": ticker,
                                "venue": venue.as_str(),
                                "ts": js_now_ms(),
                                "trades": fresh,
                            }),
                        ))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
                failures = 0;
                if js_now_ms() - last_depth >= 2_000 {
                    last_depth = js_now_ms();
                    match fetch_venue_depth(venue, &ticker, 100).await {
                        Ok(depth) => {
                            persist_stream_depth(&pool, &depth, &symbol).await;
                            if tx.send(("depth".into(), depth)).await.is_err() {
                                return;
                            }
                        }
                        Err(err) => {
                            failures += 1;
                            if failures >= 4 {
                                let _ = tx
                                    .send(("error".into(), json!({"symbol": symbol, "reason": err})))
                                    .await;
                                break;
                            }
                        }
                    }
                }
            }
            Err(err) => {
                failures += 1;
                if failures >= 4 {
                    let _ = tx
                        .send(("error".into(), json!({"symbol": symbol, "reason": err})))
                        .await;
                    break;
                }
            }
        }
    }
}

async fn orderflow_stream(
    State(state): State<OrderflowState>,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    let venue_param = params
        .get("venue")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let target = resolve_venue_target(&symbol, &venue_param);
    let Some(target) = target else {
        let payload = json!({
            "symbol": symbol,
            "venue": if venue_param.is_empty() { Value::Null } else { json!(venue_param) },
            "reason": "no live orderflow stream for this symbol/venue — supported public venues: binance, bybit, okx, mexc",
        });
        let event = Event::default()
            .event("unavailable")
            .data(payload.to_string());
        let stream = futures_util::stream::iter(vec![Ok::<_, Infallible>(event)]);
        let mut resp = Sse::new(stream).into_response();
        resp.headers_mut().insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("no-store"),
        );
        return resp;
    };
    let (tx, rx) = mpsc::channel::<StreamFrame>(64);
    let pool = state.db.pool().clone();
    let venue = target.venue;
    let ticker = target.ticker;
    let symbol_for_task = symbol;
    tokio::spawn(async move {
        stream_producer(pool, venue, ticker, symbol_for_task, tx).await;
    });
    let stream = unfold(rx, |mut rx| async move {
        rx.recv().await.map(|(event, data)| {
            let frame = Ok::<_, Infallible>(
                Event::default().event(event).data(data.to_string()),
            );
            (frame, rx)
        })
    });
    let mut resp = Sse::new(stream)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keep-alive"),
        )
        .into_response();
    resp.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store, no-transform"),
    );
    resp.headers_mut()
        .insert("x-accel-buffering", axum::http::HeaderValue::from_static("no"));
    resp
}

/* ----------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-orderflow-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE TradeTick (
                id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT NOT NULL, venue TEXT NOT NULL,
                ts DATETIME NOT NULL, price REAL NOT NULL, qty REAL NOT NULL,
                side TEXT NOT NULL, tradeId TEXT)"#,
            r#"CREATE TABLE DepthSnapshot (
                id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT NOT NULL, venue TEXT NOT NULL,
                ts DATETIME NOT NULL, bids TEXT NOT NULL, asks TEXT NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[test]
    fn iso_round_trips_known_timestamp() {
        let text = "2026-12-18T22:26:50.822+00:00";
        let ms = parse_iso_ms(text).unwrap();
        assert_eq!(ms_to_iso(ms), text);
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
    }

    async fn start(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn orderflow_ingest_and_studies_round_trip() {
        let (db, path) = temp_db().await;
        let base = start(build_orderflow_router(db.clone())).await;
        let client = crate::safe_http::shared_client();
        let now = js_now_ms();
        let t1 = (now - now.rem_euclid(1_800_000)) + 5_000;
        let t2 = t1 + 10_000;
        let body = json!({
            "trades": [
                {"symbol": "BTCUSDT", "venue": "binance", "ts": t1, "price": 100.0, "qty": 1.0, "side": "buy", "tradeId": "a"},
                {"symbol": "BTCUSDT", "venue": "binance", "ts": t1, "price": 100.0, "qty": 1.0, "side": "buy", "tradeId": "a"},
                {"symbol": "BTCUSDT", "venue": "binance", "ts": t2, "price": 101.0, "qty": 2.0, "side": "sell", "tradeId": "b"}
            ],
            "depth": [
                {"symbol": "BTCUSDT", "venue": "binance", "ts": t2, "bids": [[100.5, 2.0]], "asks": [[101.5, 3.0]]}
            ]
        });
        let resp = client.post(format!("{base}/api/orderflow/ingest")).json(&body).send().await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ingested: Value = resp.json().await.unwrap();
        assert_eq!(ingested["trades"], 2);
        assert_eq!(ingested["depth"], 1);

        let caps: Value = client
            .get(format!("{base}/api/orderflow/capabilities?symbol=btcusdt"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(caps["trades"], true);
        assert_eq!(caps["depth"], true);
        assert_eq!(caps["tradeCount"], 2);

        let depth: Value = client
            .get(format!("{base}/api/orderflow/depth?symbol=BTCUSDT"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(depth["available"], true);
        assert_eq!(depth["spread"], 1.0);
        assert_eq!(depth["mid"], 101.0);

        let trades: Value = client
            .get(format!("{base}/api/orderflow/trades?symbol=BTCUSDT"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(trades["count"], 2);
        assert_eq!(trades["trades"][0]["price"], 101.0);

        let tape: Value = client
            .get(format!("{base}/api/orderflow/tape?symbol=BTCUSDT&minNotional=0"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(tape["available"], true);
        assert_eq!(tape["tape"].as_array().unwrap().len(), 2);
        assert_eq!(tape["ladder"]["levels"].as_array().unwrap().len(), 2);
        assert_eq!(tape["ladder"]["poc"], 101.0);

        let tpo: Value = client
            .get(format!("{base}/api/orderflow/tpo?symbol=BTCUSDT"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(tpo["available"], true);
        assert_eq!(tpo["periods"], 1);
        assert_eq!(tpo["total"], 2);

        let fp: Value = client
            .get(format!("{base}/api/orderflow/footprints?symbol=BTCUSDT&timeframe=1m"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(fp["columns"].as_array().unwrap().len(), 1);
        assert_eq!(fp["columns"][0]["levels"].as_array().unwrap().len(), 2);

        let profile: Value = client
            .get(format!("{base}/api/orderflow/profile?symbol=BTCUSDT"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(profile["available"], true);
        assert_eq!(profile["total"], 3.0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[test]
    fn l3_and_venue_target_helpers_match_contracts() {
        assert_eq!(coinbase_product("btcusdt"), "BTC-USD");
        assert_eq!(coinbase_product("eth-usd"), "ETH-USD");
        assert_eq!(coinbase_product(""), "");

        let normalized = normalize_coinbase_l3(
            &json!({
                "sequence": 42,
                "bids": [["100", "2", "b2"], ["101", "1", "b1"]],
                "asks": [["103", "3", "a2"], ["102", "4", "a1"]]
            }),
            "BTC-USD",
        );
        assert_eq!(normalized["available"], true);
        assert_eq!(normalized["bestBid"], 101.0);
        assert_eq!(normalized["bestAsk"], 102.0);
        assert_eq!(normalized["spread"], 1.0);
        assert_eq!(normalized["bidLevels"], 2);
        assert_eq!(normalized["bidOrders"], 2);
        assert_eq!(normalized["sequence"], 42.0);

        let binance = resolve_venue_target("btcusdt", "").unwrap();
        assert_eq!(binance.venue.as_str(), "binance");
        assert_eq!(binance.ticker, "BTCUSDT");
        let okx = resolve_venue_target("ETHUSDT", "okx").unwrap();
        assert_eq!(okx.ticker, "ETH-USDT");
        let hl = resolve_venue_target("SOLUSDT", "hyperliquid").unwrap();
        assert_eq!(hl.ticker, "SOL");
        assert!(resolve_venue_target("BTC", "nope").is_none());
    }

    #[test]
    fn options_helpers_match_binance_and_cboe_shapes() {
        assert_eq!(options_base_symbol("btcusdt"), "BTC");
        assert_eq!(options_base_symbol("aapl"), "AAPL");
        assert_eq!(options_source("ETH"), "deribit");
        assert_eq!(options_source("AAPL"), "cboe");

        let deribit = normalize_deribit_options(
            Some(&json!([{
                "instrument_name": "BTC-27DEC24-100000-C",
                "underlying_price": 95000,
                "bid_price": 1000,
                "ask_price": 1100,
                "mark_iv": 55,
                "open_interest": 12,
                "volume": 3
            }])),
            Some(&json!({"trades": [{
                "instrument_name": "BTC-27DEC24-100000-C",
                "price": 1050, "amount": 2, "direction": "buy",
                "timestamp": 1700000000000i64, "iv": 60
            }]})),
            "BTC",
            utc_ms(2024, 11, 1, 0),
        );
        assert_eq!(deribit["available"], true);
        assert_eq!(deribit["source"], "deribit-public");
        assert_eq!(deribit["spot"], 95000.0);
        assert_eq!(deribit["chain"][0]["expiry"], "2024-12-27");
        assert_eq!(deribit["chain"][0]["mark"], 1050.0);
        assert_eq!(deribit["chain"][0]["iv"], 0.55);
        assert_eq!(deribit["flow"][0]["notional"], 2100.0);
        assert_eq!(deribit["flow"][0]["iv"], 0.6);

        let cboe = normalize_cboe_options(
            &json!({"data": {
                "current_price": 200,
                "options": [{
                    "option": "AAPL240621C00150000",
                    "bid": 55, "ask": 57, "iv": 0.25, "delta": 0.6,
                    "open_interest": 100, "volume": 10
                }]
            }}),
            "AAPL",
            utc_ms(2024, 0, 1, 0),
        );
        assert_eq!(cboe["available"], true);
        assert_eq!(cboe["chain"][0]["expiry"], "2024-06-21");
        assert_eq!(cboe["chain"][0]["strike"], 150.0);
        assert_eq!(cboe["chain"][0]["mark"], 56.0);
        assert_eq!(cboe["underlying"], "AAPL");
        assert_eq!(cboe["flow"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn orderflow_stream_rejects_unknown_venue_with_unavailable_event() {
        let path = std::env::temp_dir().join(format!(
            "be-orderflow-stream-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_orderflow_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let resp = crate::safe_http::shared_client()
            .get(format!("{base}/api/orderflow/stream?symbol=BTC&venue=nope"))
            .send().await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get("content-type").unwrap().to_str().unwrap().contains("text/event-stream"));
        let body = resp.text().await.unwrap();
        assert!(body.contains("event: unavailable"));
        assert!(body.contains("no live orderflow stream"));
        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
