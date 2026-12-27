//! Native `GET /api/price-history` and `POST /api/price-history/batch`.
//!
//! Mirrors `src/app/api/price-history/route.ts` and `price-history/batch/route.ts`:
//! index/PSX routing, Binance klines, Yahoo chart candidates, market discovery
//! from JDDS, persisted last-good SWR cache, freshness envelope and DB snapshot
//! fallback (never a fabricated series).

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::global_overview::market_currency;
use crate::index_registry::resolve_index;
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::market_series::{
    binance_symbol, fetch_binance_klines, fetch_psx_index_chart,
};
use crate::price_freshness::{observation_meta, ttl_for_interval};
use crate::yahoo_chart::{fetch_yahoo_chart_series, yahoo_chart_candidates};

const PERSIST_PREFIX: &str = "api_cache:price-history:";
const PER_SYMBOL_TIMEOUT_MS: u64 = 12_000;
const MAX_SYMBOLS: usize = 100;
const MAX_CONCURRENCY: usize = 8;
const DISCOVERY_MARKETS: [&str; 15] = [
    "US", "IN", "UK", "JP", "DE", "FR", "NL", "CA", "AU", "KR", "TW", "HK", "CN",
    "SG", "CRYPTO",
];

#[derive(Clone)]
struct PriceHistoryState {
    db: JddsDb,
}

pub fn build_price_history_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/price-history", get(get_price_history))
        .route("/api/price-history/batch", post(post_price_history_batch))
        .with_state(PriceHistoryState { db })
}

fn value_from_f64(v: f64) -> Value {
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

/* ------------------------------------------------------------ caches */

fn history_cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn in_flight() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

fn cache_key(symbol: &str, market: &str, range: &str, interval: &str) -> String {
    format!("{symbol}|{market}|{range}|{interval}")
}

fn cache_get(key: &str) -> Option<(i64, Value)> {
    history_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(key)
        .cloned()
}

fn cache_set(key: &str, at: i64, payload: Value) {
    let mut guard = history_cache().lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= 128 && !guard.contains_key(key) {
        guard.clear();
    }
    guard.insert(key.to_string(), (at, payload));
}

async fn persist_history(pool: &SqlitePool, key: &str, payload: &Value) {
    let full_key = format!("{PERSIST_PREFIX}{key}");
    let value = payload.to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&full_key)
    .bind(&value)
    .execute(pool)
    .await;
}

async fn load_persisted_history(pool: &SqlitePool, key: &str) -> Option<Value> {
    let full_key = format!("{PERSIST_PREFIX}{key}");
    let raw: Option<String> = sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(&full_key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let raw = raw.filter(|v| !v.is_empty())?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let series = parsed.get("series").and_then(Value::as_array)?;
    if series.len() >= 2 {
        Some(parsed)
    } else {
        None
    }
}

/* ------------------------------------------------------------ payloads */

fn currency_for_market(market: &str) -> String {
    market_currency(market).to_string()
}

fn currency_for(def: Option<&Value>, market: &str) -> String {
    def.and_then(|d| d.get("currency"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| currency_for_market(market))
}

fn perf_over(bars: &[Value], back: usize) -> Option<Value> {
    if bars.len() <= back {
        return None;
    }
    let last = bars[bars.len() - 1].get("close").and_then(Value::as_f64)?;
    let base = bars[bars.len() - 1 - back]
        .get("close")
        .and_then(Value::as_f64)?;
    if !base.is_finite() || base <= 0.0 {
        return None;
    }
    let pct = ((last - base) / base) * 100.0;
    let rounded = (pct * 100.0).round() / 100.0;
    Some(value_from_f64(rounded))
}

fn build_payload(
    symbol: &str,
    currency: &str,
    bars: &[Value],
    interval: &str,
    ticker: &str,
    source: &str,
    now: i64,
) -> Value {
    let points: Vec<Value> = bars
        .iter()
        .map(|b| b.get("close").cloned().unwrap_or(Value::Null))
        .collect();
    let mut perf = Map::new();
    if let Some(v) = perf_over(bars, 5) {
        perf.insert("week".into(), v);
    }
    if let Some(v) = perf_over(bars, 21) {
        perf.insert("month".into(), v);
    }
    if let Some(v) = perf_over(bars, 63) {
        perf.insert("quarter".into(), v);
    }
    let meta = observation_meta(bars, interval, now);
    let mut out = Map::new();
    out.insert("symbol".into(), json!(symbol));
    out.insert("ticker".into(), json!(ticker));
    out.insert("currency".into(), json!(currency));
    out.insert("points".into(), Value::Array(points));
    out.insert("series".into(), Value::Array(bars.to_vec()));
    out.insert("interval".into(), json!(interval));
    out.insert("perf".into(), Value::Object(perf));
    out.insert("source".into(), json!(source));
    if let Some(meta_obj) = meta.as_object() {
        for (k, v) in meta_obj {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

fn unavailable_payload(symbol: &str, interval: &str, now: i64) -> Value {
    json!({
        "symbol": symbol,
        "points": [],
        "series": [],
        "source": "none",
        "observationTime": null,
        "retrievedAt": iso_from_ms(now),
        "freshness": "unavailable",
        "stale": true,
        "ageMs": null,
        "interval": interval,
    })
}

/* ------------------------------------------------------------ discovery */

fn discovery_index(market: &str) -> i64 {
    DISCOVERY_MARKETS
        .iter()
        .position(|m| *m == market)
        .map(|i| i as i64)
        .unwrap_or(-1)
}

fn rank_of(rows: &[sqlx::sqlite::SqliteRow], market: &str) -> i64 {
    let first = rows
        .iter()
        .find(|r| r.get::<String, _>("marketId") == market);
    match first
        .and_then(|r| r.try_get::<Option<String>, _>("securityType").ok().flatten())
    {
        Some(st) if st.to_lowercase().contains("stock") => 0,
        _ => 1,
    }
}

async fn discover_markets(pool: &SqlitePool, symbol: &str, already_tried: &str) -> Vec<String> {
    let rows = match sqlx::query(
        "SELECT a.marketId AS marketId, a.securityType AS securityType \
         FROM Asset a JOIN Price p ON p.assetId = a.id \
         WHERE a.symbol = ?1 AND a.isActive = 1 LIMIT 40",
    )
    .bind(symbol)
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows,
        Err(_) => return Vec::new(),
    };
    if rows.is_empty() {
        return Vec::new();
    }
    let mut present: Vec<String> = Vec::new();
    for row in &rows {
        let market: String = row.get("marketId");
        if !present.contains(&market) {
            present.push(market);
        }
    }
    let mut ranked = present;
    ranked.sort_by(|a, b| {
        let ra = rank_of(&rows, a);
        let rb = rank_of(&rows, b);
        if ra != rb {
            ra.cmp(&rb)
        } else {
            discovery_index(a).cmp(&discovery_index(b))
        }
    });
    ranked.retain(|m| m != already_tried);
    ranked.truncate(4);
    ranked
}

/* ------------------------------------------------------------ snapshot */

async fn snapshot_payload(
    pool: &SqlitePool,
    symbol: &str,
    preferred: &str,
    def: Option<&Value>,
    interval: &str,
    now: i64,
) -> Option<Value> {
    let fetch = |with_hint: bool| {
        let symbol = symbol.to_string();
        let preferred = preferred.to_string();
        async move {
            let sql = if with_hint {
                "SELECT a.marketId AS marketId, p.price AS price, p.previousClose AS previousClose, \
                 p.updatedAt AS updatedAt FROM Asset a JOIN Price p ON p.assetId = a.id \
                 WHERE a.symbol = ?1 AND a.marketId = ?2 AND a.isActive = 1 LIMIT 1"
            } else {
                "SELECT a.marketId AS marketId, p.price AS price, p.previousClose AS previousClose, \
                 p.updatedAt AS updatedAt FROM Asset a JOIN Price p ON p.assetId = a.id \
                 WHERE a.symbol = ?1 AND a.isActive = 1 LIMIT 1"
            };
            let mut q = sqlx::query(sql).bind(&symbol);
            if with_hint {
                q = q.bind(&preferred);
            }
            q.fetch_optional(pool).await.ok().flatten()
        }
    };
    let row = match fetch(true).await {
        Some(row) => Some(row),
        None => fetch(false).await,
    };
    let row = row?;
    let last = row.try_get::<Option<f64>, _>("price").ok().flatten()?;
    if !(last > 0.0) {
        return None;
    }
    let prev = row
        .try_get::<Option<f64>, _>("previousClose")
        .ok()
        .flatten()
        .unwrap_or(last);
    let asset_market = row
        .try_get::<Option<String>, _>("marketId")
        .ok()
        .flatten()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| preferred.to_string());
    let updated_at = row
        .try_get::<Option<String>, _>("updatedAt")
        .ok()
        .flatten();
    let observed_ms = updated_at
        .as_deref()
        .and_then(parse_ms)
        .unwrap_or(now);
    let observed_iso: String = iso_from_ms(observed_ms).chars().take(10).collect();
    let prev_iso: String = iso_from_ms(observed_ms - 86_400_000).chars().take(10).collect();
    let meta = observation_meta(
        &[json!({"date": observed_iso})],
        interval,
        now,
    );
    let mut out = Map::new();
    out.insert("symbol".into(), json!(symbol));
    out.insert("currency".into(), json!(currency_for(def, &asset_market)));
    out.insert(
        "points".into(),
        Value::Array(vec![value_from_f64(prev), value_from_f64(last)]),
    );
    out.insert(
        "series".into(),
        json!([
            {"date": prev_iso, "open": value_from_f64(prev), "high": value_from_f64(prev), "low": value_from_f64(prev), "close": value_from_f64(prev), "volume": null},
            {"date": observed_iso, "open": value_from_f64(prev), "high": value_from_f64(last), "low": value_from_f64(prev), "close": value_from_f64(last), "volume": null}
        ]),
    );
    out.insert("perf".into(), json!({}));
    out.insert("source".into(), json!("snapshot"));
    if let Some(meta_obj) = meta.as_object() {
        for (k, v) in meta_obj {
            out.insert(k.clone(), v.clone());
        }
    }
    Some(Value::Object(out))
}

/* ------------------------------------------------------------ psx index */

async fn respond_with_psx_index(
    state: &PriceHistoryState,
    symbol: &str,
    currency: &str,
    interval: &str,
) -> Value {
    let now = now_ms();
    let key = cache_key(symbol, "PK", "6mo", interval);
    let ttl = ttl_for_interval(interval);
    if let Some((at, payload)) = cache_get(&key) {
        if now - at < ttl {
            return payload;
        }
        start_background_refresh(state, &key, symbol, "PK", "6mo", interval);
        return payload;
    }
    if let Some(persisted) = load_persisted_history(state.db.pool(), &key).await {
        cache_set(&key, now - ttl, persisted.clone());
        start_background_refresh(state, &key, symbol, "PK", "6mo", interval);
        return persisted;
    }
    let bars = fetch_psx_index_chart(symbol).await;
    if bars.len() >= 2 {
        let payload = build_payload(symbol, currency, &bars, interval, symbol, "psx", now);
        cache_set(&key, now, payload.clone());
        persist_history(state.db.pool(), &key, &payload).await;
        return payload;
    }
    unavailable_payload(symbol, interval, now)
}

/* ------------------------------------------------------------ background refresh */

async fn refresh_history(
    db: &JddsDb,
    symbol: &str,
    market: &str,
    range: &str,
    interval: &str,
) {
    let pool = db.pool();
    let def = resolve_index(symbol);
    let currency = currency_for(def, market);
    let now = now_ms();
    let key = cache_key(symbol, market, range, interval);
    if let Some(def) = def {
        if def.get("provider").and_then(Value::as_str) == Some("psx") {
            let cur = def
                .get("currency")
                .and_then(Value::as_str)
                .unwrap_or(&currency);
            let bars = fetch_psx_index_chart(symbol).await;
            if bars.len() >= 2 {
                let payload = build_payload(symbol, cur, &bars, interval, symbol, "psx", now);
                cache_set(&key, now, payload.clone());
                persist_history(pool, &key, &payload).await;
            }
            return;
        }
    }
    if binance_symbol(symbol).is_some() {
        if let Some((ticker, bars)) = fetch_binance_klines(symbol, range, interval).await {
            let cur = if market == "CRYPTO" {
                "USDT".to_string()
            } else {
                currency.clone()
            };
            let payload = build_payload(symbol, &cur, &bars, interval, &ticker, "binance", now);
            cache_set(&key, now, payload.clone());
            persist_history(pool, &key, &payload).await;
            return;
        }
    }
    for ticker in yahoo_chart_candidates(symbol, market) {
        if let Some(chart) = fetch_yahoo_chart_series(&ticker, range, interval, None).await {
            let payload = build_payload(
                symbol,
                &currency,
                &chart.bars,
                interval,
                &ticker,
                "yfinance",
                now,
            );
            cache_set(&key, now, payload.clone());
            persist_history(pool, &key, &payload).await;
            return;
        }
    }
}

fn start_background_refresh(
    state: &PriceHistoryState,
    key: &str,
    symbol: &str,
    market: &str,
    range: &str,
    interval: &str,
) {
    {
        let mut set = in_flight().lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(key.to_string()) {
            return;
        }
    }
    let db = state.db.clone();
    let key_owned = key.to_string();
    let symbol = symbol.to_string();
    let market = market.to_string();
    let range = range.to_string();
    let interval = interval.to_string();
    tokio::spawn(async move {
        refresh_history(&db, &symbol, &market, &range, &interval).await;
        in_flight()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&key_owned);
    });
}

/* ------------------------------------------------------------ compute */

async fn compute_history(
    state: &PriceHistoryState,
    symbol: String,
    market: String,
    range: String,
    interval: String,
) -> Value {
    let now = now_ms();
    if symbol.is_empty() {
        return unavailable_payload(&symbol, &interval, now);
    }
    let pool = state.db.pool();
    let def = resolve_index(&symbol);
    if let Some(d) = def {
        if d.get("provider").and_then(Value::as_str) == Some("psx") {
            let currency = d
                .get("currency")
                .and_then(Value::as_str)
                .unwrap_or("PKR");
            return respond_with_psx_index(state, &symbol, currency, &interval).await;
        }
    }
    let preferred = def
        .and_then(|d| d.get("market"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| market.clone());
    let key = cache_key(&symbol, &preferred, &range, &interval);
    let ttl = ttl_for_interval(&interval);
    if let Some((at, payload)) = cache_get(&key) {
        if now - at < ttl {
            return payload;
        }
        start_background_refresh(state, &key, &symbol, &preferred, &range, &interval);
        return payload;
    }
    if let Some(persisted) = load_persisted_history(pool, &key).await {
        cache_set(&key, now - ttl, persisted.clone());
        start_background_refresh(state, &key, &symbol, &preferred, &range, &interval);
        return persisted;
    }
    if binance_symbol(&symbol).is_some() {
        if let Some((ticker, bars)) = fetch_binance_klines(&symbol, &range, &interval).await {
            let currency = if preferred == "CRYPTO" {
                "USDT".to_string()
            } else {
                currency_for(def, &preferred)
            };
            let payload = build_payload(
                &symbol,
                &currency,
                &bars,
                &interval,
                &ticker,
                "binance",
                now,
            );
            cache_set(&key, now, payload.clone());
            persist_history(pool, &key, &payload).await;
            return payload;
        }
    }
    for ticker in yahoo_chart_candidates(&symbol, &preferred) {
        if let Some(chart) = fetch_yahoo_chart_series(&ticker, &range, &interval, None).await {
            let currency = currency_for(def, &preferred);
            let payload = build_payload(
                &symbol,
                &currency,
                &chart.bars,
                &interval,
                &ticker,
                "yfinance",
                now,
            );
            cache_set(&key, now, payload.clone());
            persist_history(pool, &key, &payload).await;
            return payload;
        }
    }
    for discovered in discover_markets(pool, &symbol, &preferred).await {
        for ticker in yahoo_chart_candidates(&symbol, &discovered) {
            if let Some(chart) = fetch_yahoo_chart_series(&ticker, &range, &interval, None).await {
                let currency = currency_for(def, &discovered);
                let payload = build_payload(
                    &symbol,
                    &currency,
                    &chart.bars,
                    &interval,
                    &ticker,
                    "yfinance",
                    now,
                );
                cache_set(&key, now, payload.clone());
                persist_history(pool, &key, &payload).await;
                return payload;
            }
        }
    }
    if let Some(persisted) = load_persisted_history(pool, &key).await {
        cache_set(&key, now - ttl / 2, persisted.clone());
        start_background_refresh(state, &key, &symbol, &market, &range, &interval);
        return persisted;
    }
    if let Some(snapshot) =
        snapshot_payload(pool, &symbol, &preferred, def, &interval, now).await
    {
        return snapshot;
    }
    unavailable_payload(&symbol, &interval, now)
}

/* ------------------------------------------------------------ routes */

async fn get_price_history(
    State(state): State<PriceHistoryState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let get = |key: &str| query.get(key).cloned().unwrap_or_default();
    let symbol = get("symbol").trim().to_uppercase();
    let market = {
        let raw = get("market");
        if raw.is_empty() {
            "US".to_string()
        } else {
            raw.trim().to_uppercase()
        }
    };
    let range = {
        let raw = get("range");
        if raw.is_empty() {
            "3mo".to_string()
        } else {
            raw.trim().to_lowercase()
        }
    };
    let interval = {
        let raw = get("interval");
        if raw.is_empty() {
            "1d".to_string()
        } else {
            raw.trim().to_lowercase()
        }
    };
    Json(compute_history(&state, symbol, market, range, interval).await).into_response()
}

async fn post_price_history_batch(
    State(state): State<PriceHistoryState>,
    bytes: Bytes,
) -> Response {
    let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    let obj = body.as_object();
    let range = obj
        .and_then(|o| o.get("range"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("3mo")
        .to_string();
    let interval = obj
        .and_then(|o| o.get("interval"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("1d")
        .to_string();
    let mut seen: HashSet<String> = HashSet::new();
    let mut items: Vec<(String, String)> = Vec::new();
    if let Some(arr) = obj
        .and_then(|o| o.get("symbols"))
        .and_then(Value::as_array)
    {
        for raw in arr.iter().take(MAX_SYMBOLS) {
            let Some(item) = raw.as_object() else {
                continue;
            };
            let symbol = item
                .get("symbol")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_uppercase())
                .unwrap_or_default();
            if symbol.is_empty() {
                continue;
            }
            let market = match item.get("market").and_then(Value::as_str) {
                Some(m) if !m.is_empty() => m.trim().to_uppercase(),
                _ => "US".to_string(),
            };
            let key = format!("{symbol}|{market}");
            if seen.insert(key) {
                items.push((symbol, market));
            }
        }
    }
    let mut series_by_symbol = Map::new();
    for chunk in items.chunks(MAX_CONCURRENCY) {
        let futures = chunk.iter().map(|(symbol, market)| {
            let state = state.clone();
            let symbol = symbol.clone();
            let market = market.clone();
            let range = range.clone();
            let interval = interval.clone();
            async move {
                let now = now_ms();
                let value = match tokio::time::timeout(
                    Duration::from_millis(PER_SYMBOL_TIMEOUT_MS),
                    compute_history(&state, symbol.clone(), market, range, interval.clone()),
                )
                .await
                {
                    Ok(value) => value,
                    Err(_) => unavailable_payload(&symbol, &interval, now),
                };
                (symbol, value)
            }
        });
        for (symbol, value) in join_all(futures).await {
            series_by_symbol.insert(symbol, value);
        }
    }
    Json(json!({ "seriesBySymbol": series_by_symbol })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-price-history-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT,
               securityType TEXT, isActive INTEGER DEFAULT 1)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, previousClose REAL,
               updatedAt TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    #[test]
    fn builds_payload_perf_and_perf_over_rounds_like_js() {
        let bars: Vec<Value> = (1..=70)
            .map(|i| json!({"date": format!("2026-{:02}-{:02}", ((i - 1) / 28) + 1, ((i - 1) % 28) + 1), "close": i as f64}))
            .collect();
        assert_eq!(perf_over(&bars[..6], 5), Some(json!(500))); // (6-1)/1*100
        assert_eq!(perf_over(&bars[..5], 5), None);
        let now = parse_ms("2026-12-21T12:00:00Z").unwrap();
        let payload = build_payload("TEST", "$", &bars, "1d", "TEST", "yfinance", now);
        assert_eq!(payload["symbol"], "TEST");
        assert_eq!(payload["ticker"], "TEST");
        assert_eq!(payload["currency"], "$");
        assert_eq!(payload["points"].as_array().unwrap().len(), 70);
        assert_eq!(payload["series"].as_array().unwrap().len(), 70);
        assert_eq!(payload["perf"]["week"], 7.69); // (70-65)/65*100
        assert!(payload["perf"].get("month").is_some());
        assert!(payload["perf"].get("quarter").is_some());
        assert_eq!(payload["source"], "yfinance");
        assert_eq!(payload["interval"], "1d");
        assert!(payload.get("freshness").is_some());
        assert!(payload.get("retrievedAt").is_some());
    }

    #[tokio::test]
    async fn snapshot_persisted_cache_and_batch_contracts() {
        let (db, path) = test_db().await;
        sqlx::query(
            "INSERT INTO Asset (id, symbol, name, marketId, securityType, isActive) VALUES ('a1','OGDC','Oil & Gas Dev','PK','Common Stock',1)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO Price (assetId, price, previousClose, updatedAt) VALUES ('a1', 150.5, 148.0, '2026-12-19T10:00:00.000Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let now = parse_ms("2026-12-20T00:00:00Z").unwrap();
        let snapshot = snapshot_payload(db.pool(), "OGDC", "PK", None, "1d", now)
            .await
            .unwrap();
        assert_eq!(snapshot["source"], "snapshot");
        assert_eq!(snapshot["currency"], "PKR");
        assert_eq!(snapshot["points"], json!([148, 150.5]));
        assert_eq!(snapshot["series"][0]["date"], "2026-12-18");
        assert_eq!(snapshot["series"][0]["close"], 148);
        assert_eq!(snapshot["series"][1]["date"], "2026-12-19");
        assert_eq!(snapshot["series"][1]["high"], 150.5);
        assert_eq!(snapshot["series"][1]["volume"], Value::Null);
        assert_eq!(snapshot["perf"], json!({}));
        assert_eq!(snapshot["observationTime"], "2026-12-19T00:00:00.000Z");
        assert_eq!(snapshot["freshness"], "live");
        assert_eq!(snapshot["stale"], false);

        // Persisted last-good round-trip requires >= 2 series points.
        let key = cache_key("OGDC", "PK", "3mo", "1d");
        let payload = build_payload(
            "OGDC",
            "PKR",
            &[
                json!({"date": "2026-12-18", "close": 148}),
                json!({"date": "2026-12-19", "close": 150.5}),
            ],
            "1d",
            "OGDC.KA",
            "yfinance",
            now,
        );
        persist_history(db.pool(), &key, &payload).await;
        let loaded = load_persisted_history(db.pool(), &key).await.unwrap();
        assert_eq!(loaded["symbol"], "OGDC");
        assert_eq!(loaded["points"], json!([148, 150.5]));
        let short = json!({"series": [{"close": 1}]});
        persist_history(db.pool(), "short", &short).await;
        assert!(load_persisted_history(db.pool(), "short").await.is_none());

        let empty = unavailable_payload("", "1d", now);
        assert_eq!(empty["source"], "none");
        assert_eq!(empty["freshness"], "unavailable");
        assert_eq!(empty["stale"], true);

        // Batch with no symbols never hits upstreams.
        let state = PriceHistoryState { db: db.clone() };
        let resp = post_price_history_batch(
            State(state),
            Bytes::from(json!({"symbols": []}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["seriesBySymbol"], json!({}));

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
