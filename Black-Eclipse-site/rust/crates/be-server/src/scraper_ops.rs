//! Native scheduler/config + whole-market refresh routes:
//! - `GET/POST /api/cron`
//! - `POST /api/refresh`
//!
//! Mirrors the config half of `src/lib/scraper/scheduler.ts`, the whole-market
//! TradingView scanner + universe sync (`fetchers/tradingview.ts`,
//! `universe-sync.ts`), and `refreshMarketBatch` (`price-scraper.ts`).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, Sqlite, SqlitePool};

use crate::connector_runtime::crypto_quote_for_scraper;
use crate::global_overview::to_market_id;
use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::news_feed::is_data_source_enabled;
use crate::news_ingest::trigger_news_ingest;
use crate::safe_http::safe_post;
use crate::scraper_import::seed_universe;
use crate::yahoo_bridge::{fetch_quotes, quote_from_payload};

const DEFAULT_INTERVAL_MIN: i64 = 15;
const DEFAULT_PAGE_SIZE: i64 = 20;
const CONFIG_KEY: &str = "price_scraper_config";
const MARKETS_KEY: &str = "scraper_markets";
const WRITE_CHUNK: usize = 250;
const BRIDGE_CHUNK: usize = 200;
const DELIST_THRESHOLD: i64 = 2;
const NEWS_REFRESH_TYPE: &str = "news_refresh";
const PRICE_REFRESH_TYPE: &str = "price_refresh";

const SCAN_COLUMNS: [&str; 16] = [
    "name",
    "description",
    "close",
    "market_cap_basic",
    "type",
    "currency",
    "sector",
    "industry",
    "volume",
    "price_earnings_ttm",
    "earnings_per_share_basic_ttm",
    "dividend_yield_recent",
    "price_52_week_high",
    "price_52_week_low",
    "beta_1_year",
    "change",
];

#[derive(Clone)]
struct ScraperOpsState {
    db: JddsDb,
}

pub fn build_scraper_ops_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/cron", get(get_cron).post(post_cron))
        .route("/api/refresh", axum::routing::post(post_refresh))
        .route("/api/scraper", get(get_scraper).post(post_scraper))
        .route("/api/cron/run", get(get_cron_run).post(post_cron_run))
        .with_state(ScraperOpsState { db })
}

/* ------------------------------------------------------------ config */

pub(crate) async fn get_configured_markets(pool: &SqlitePool) -> Vec<String> {
    if let Ok(Some(raw)) = sqlx::query_scalar::<_, String>(
        "SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1",
    )
    .bind(MARKETS_KEY)
    .fetch_optional(pool)
    .await
    {
        if !raw.trim().is_empty() {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                if let Value::Array(items) = parsed {
                    let list: Vec<String> = items
                        .into_iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect();
                    return list;
                }
            }
            return vec!["US".to_string()];
        }
    }
    if let Ok(rows) = sqlx::query("SELECT id FROM Market WHERE enabled = 1")
        .fetch_all(pool)
        .await
    {
        if !rows.is_empty() {
            return rows
                .iter()
                .map(|r| r.try_get::<String, _>("id").unwrap_or_default())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }
    vec!["US".to_string()]
}

pub(crate) async fn get_interval_minutes(pool: &SqlitePool) -> i64 {
    let row = sqlx::query(
        "SELECT intervalMinutes, enabled FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(PRICE_REFRESH_TYPE)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    if let Some(row) = row {
        let enabled: i64 = row.try_get("enabled").unwrap_or(0);
        if enabled != 0 {
            return row
                .try_get::<i64, _>("intervalMinutes")
                .unwrap_or(DEFAULT_INTERVAL_MIN);
        }
    }
    DEFAULT_INTERVAL_MIN
}

fn parse_scraper_config(raw: &str) -> (String, i64) {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return ("auto".to_string(), DEFAULT_PAGE_SIZE);
    };
    let mode = match map.get("mode").and_then(Value::as_str) {
        Some("off") => "off",
        Some("manual") => "manual",
        _ => "auto",
    }
    .to_string();
    let page_size = match map.get("pageSize").and_then(Value::as_f64) {
        Some(n) if n.is_finite() && n > 0.0 => n as i64,
        _ => DEFAULT_PAGE_SIZE,
    };
    (mode, page_size)
}

pub(crate) async fn get_price_scraper_config(pool: &SqlitePool) -> (String, i64) {
    if let Ok(Some(raw)) = sqlx::query_scalar::<_, String>(
        "SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1",
    )
    .bind(CONFIG_KEY)
    .fetch_optional(pool)
    .await
    {
        if !raw.trim().is_empty() {
            return parse_scraper_config(&raw);
        }
    }
    ("auto".to_string(), DEFAULT_PAGE_SIZE)
}

#[allow(dead_code)]
pub(crate) async fn set_price_scraper_config(
    pool: &SqlitePool,
    mode: Option<&str>,
    page_size: Option<i64>,
) -> Result<(String, i64), sqlx::Error> {
    let (current_mode, current_size) = get_price_scraper_config(pool).await;
    let next_mode = mode.unwrap_or(&current_mode).to_string();
    let next_size = match page_size {
        Some(n) if n > 0 => n,
        _ => current_size,
    };
    let value = json!({ "mode": next_mode, "pageSize": next_size }).to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(CONFIG_KEY)
    .bind(&value)
    .execute(pool)
    .await?;
    Ok((next_mode, next_size))
}

async fn upsert_cron_job(
    pool: &SqlitePool,
    job_type: &str,
    interval: Option<i64>,
    enabled: bool,
) -> Result<(), sqlx::Error> {
    let id = new_id("cj");
    match interval {
        Some(minutes) => {
            sqlx::query(
                "INSERT INTO CronJob (id, type, intervalMinutes, enabled) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(type) DO UPDATE SET intervalMinutes = excluded.intervalMinutes, \
                 enabled = excluded.enabled",
            )
            .bind(&id)
            .bind(job_type)
            .bind(minutes)
            .bind(if enabled { 1_i64 } else { 0_i64 })
            .execute(pool)
            .await?;
        }
        None => {
            sqlx::query(
                "INSERT INTO CronJob (id, type, enabled) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(type) DO UPDATE SET enabled = excluded.enabled",
            )
            .bind(&id)
            .bind(job_type)
            .bind(if enabled { 1_i64 } else { 0_i64 })
            .execute(pool)
            .await?;
        }
    }
    Ok(())
}

async fn set_markets(pool: &SqlitePool, markets: &[Value]) -> Result<(), sqlx::Error> {
    let value = Value::Array(markets.to_vec()).to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(MARKETS_KEY)
    .bind(&value)
    .execute(pool)
    .await?;
    let (mode, page_size) = get_price_scraper_config(pool).await;
    if mode != "off" {
        for market in markets {
            if let Some(name) = market.as_str() {
                let _ = refresh_market_batch(pool, name, page_size).await;
            }
        }
    }
    Ok(())
}

/* ------------------------------------------------------------ TradingView scan */

fn market_slug(market: &str) -> Option<&'static str> {
    match market {
        "CN" => Some("china"),
        "CA" => Some("canada"),
        "DE" => Some("germany"),
        "IN" => Some("india"),
        "TW" => Some("taiwan"),
        "HK" => Some("hongkong"),
        "JP" => Some("japan"),
        "KR" => Some("korea"),
        "FR" => Some("france"),
        "AU" => Some("australia"),
        "SG" => Some("singapore"),
        "SA" => Some("ksa"),
        "QA" => Some("qatar"),
        "KW" => Some("kuwait"),
        "CH" => Some("switzerland"),
        "PK" => Some("pakistan"),
        "TR" => Some("turkey"),
        _ => None,
    }
}

fn market_exchange_filter(market: &str) -> Option<&'static str> {
    match market {
        "DE" => Some("XETR"),
        "SA" => Some("TADAWUL"),
        _ => None,
    }
}

fn is_tradingview_market(market: &str) -> bool {
    market_slug(market).is_some()
}

fn change_pct_from_absolute(close: f64, change: f64) -> f64 {
    if !close.is_finite() || !change.is_finite() || close == 0.0 {
        return 0.0;
    }
    let prev_close = close - change;
    if !prev_close.is_finite() || prev_close == 0.0 {
        return 0.0;
    }
    ((change / prev_close.abs()) * 100.0 * 10000.0).round() / 10000.0
}

fn num_or_undef(value: Option<&Value>) -> Option<f64> {
    let n = match value? {
        Value::Number(v) => v.as_f64()?,
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().ok()?
            }
        }
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => return None,
    };
    if n.is_finite() && n != 0.0 {
        Some(n)
    } else {
        None
    }
}

fn str_or_null(value: Option<&Value>) -> Option<String> {
    let s = value?.as_str()?.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("nan") {
        None
    } else {
        Some(s.to_string())
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ScanRow {
    pub(crate) symbol: String,
    #[allow(dead_code)]
    pub(crate) exchange: String,
    #[allow(dead_code)]
    pub(crate) name: String,
    pub(crate) price: f64,
    pub(crate) change_pct: f64,
    pub(crate) market_cap: Option<f64>,
    pub(crate) volume: Option<f64>,
    pub(crate) pe_ratio: Option<f64>,
    pub(crate) eps: Option<f64>,
    #[allow(dead_code)]
    pub(crate) dividend_yield: Option<f64>,
    #[allow(dead_code)]
    pub(crate) fifty_two_week_high: Option<f64>,
    #[allow(dead_code)]
    pub(crate) fifty_two_week_low: Option<f64>,
    #[allow(dead_code)]
    pub(crate) beta: Option<f64>,
    pub(crate) sector: Option<String>,
    #[allow(dead_code)]
    pub(crate) industry: Option<String>,
}

fn parse_scan_rows(payload: &Value) -> Vec<ScanRow> {
    let mut rows = Vec::new();
    let Some(data) = payload.get("data").and_then(Value::as_array) else {
        return rows;
    };
    for item in data {
        let full_symbol = item.get("s").and_then(Value::as_str).unwrap_or("");
        let d = item.get("d").and_then(Value::as_array);
        let Some(d) = d else { continue };
        let get = |i: usize| d.get(i);
        let kind = match get(4) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => "stock".to_string(),
            Some(other) => other.to_string(),
        };
        if kind != "stock" {
            continue;
        }
        let price = match get(2) {
            Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
            Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
            _ => 0.0,
        };
        if !price.is_finite() || price <= 0.0 {
            continue;
        }
        let parts: Vec<&str> = full_symbol.split(':').collect();
        let raw_sym = parts.last().map(|s| s.trim()).unwrap_or("").to_string();
        let exchange = parts.first().map(|s| s.to_string()).unwrap_or_default();
        let description = get(1).and_then(Value::as_str).unwrap_or("").trim();
        let ticker_col = get(0).and_then(Value::as_str).unwrap_or("").trim();
        let display_name = if !description.is_empty() {
            description.to_string()
        } else if !ticker_col.is_empty() {
            ticker_col.to_string()
        } else {
            raw_sym.clone()
        };
        let change = match get(15) {
            Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
            Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
            Some(Value::Bool(b)) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            _ => 0.0,
        };
        rows.push(ScanRow {
            symbol: raw_sym,
            exchange,
            name: display_name,
            price,
            change_pct: change_pct_from_absolute(price, change),
            market_cap: num_or_undef(get(3)),
            volume: num_or_undef(get(8)),
            pe_ratio: num_or_undef(get(9)),
            eps: num_or_undef(get(10)),
            dividend_yield: num_or_undef(get(11)),
            fifty_two_week_high: num_or_undef(get(12)),
            fifty_two_week_low: num_or_undef(get(13)),
            beta: num_or_undef(get(14)),
            sector: str_or_null(get(6)),
            industry: str_or_null(get(7)),
        });
    }
    rows
}

struct ScanCacheEntry {
    at: Instant,
    rows: Vec<ScanRow>,
}

fn scan_cache() -> &'static Mutex<HashMap<String, ScanCacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, ScanCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whole-market scan with a short TTL cache, shared by universe sync and the
/// per-symbol fallback (`getCachedMarketScan` in `fetchers/tradingview.ts`).
pub(crate) async fn get_cached_market_scan(market: &str) -> Result<Vec<ScanRow>, String> {
    if let Ok(cache) = scan_cache().lock() {
        if let Some(entry) = cache.get(market) {
            if entry.at.elapsed() < Duration::from_secs(600) {
                return Ok(entry.rows.clone());
            }
        }
    }
    let rows = scan_market(market, 20_000).await?;
    if let Ok(mut cache) = scan_cache().lock() {
        if cache.len() >= 64 && !cache.contains_key(market) {
            cache.clear();
        }
        cache.insert(
            market.to_string(),
            ScanCacheEntry {
                at: Instant::now(),
                rows: rows.clone(),
            },
        );
    }
    Ok(rows)
}

async fn scan_market(market: &str, range: i64) -> Result<Vec<ScanRow>, String> {
    let Some(slug) = market_slug(market) else {
        return Ok(Vec::new());
    };
    let filter = match market_exchange_filter(market) {
        Some(exchange) => json!([{ "left": "exchange", "operation": "equal", "right": exchange }]),
        None => json!([]),
    };
    let payload = json!({
        "symbols": { "tickers": [], "query": { "types": ["stock"] } },
        "columns": SCAN_COLUMNS,
        "filter": filter,
        "sort": { "sortBy": "name", "sortOrder": "asc" },
        "range": [0, range],
    });
    let url = format!("https://scanner.tradingview.com/{slug}/scan");
    let res = safe_post(
        &url,
        180_000,
        32 * 1024 * 1024,
        &[("content-type", "application/json")],
        &payload.to_string(),
    )
    .await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("TradingView scan {market} failed: HTTP {}", res.status));
    }
    let json: Value = serde_json::from_str(&res.text).map_err(|_| "invalid scanner JSON".to_string())?;
    Ok(parse_scan_rows(&json))
}

/* ------------------------------------------------------------ universe sync */

#[derive(Debug, Default, Clone, Copy)]
struct SyncResult {
    scanned: usize,
    created: usize,
    updated: usize,
    deactivated: usize,
    ok: usize,
    failed: usize,
}

async fn sync_market_universe(pool: &SqlitePool, market: &str, limit: i64) -> SyncResult {
    if !is_tradingview_market(market) {
        return SyncResult::default();
    }
    let rows = match get_cached_market_scan(market).await {
        Ok(rows) => rows,
        Err(_) => return SyncResult::default(),
    };
    let mut result = SyncResult {
        scanned: rows.len(),
        ..SyncResult::default()
    };
    if rows.is_empty() {
        return result;
    }
    let now = iso_from_ms(now_ms());
    let _ = sqlx::query(
        "INSERT INTO Market (id, country, exchange, timezone, openHour, closeHour, enabled, isCrypto, createdAt) \
         VALUES (?1, ?1, ?1, 'UTC', 0, 0, 1, 0, ?2) \
         ON CONFLICT(id) DO UPDATE SET enabled = 1",
    )
    .bind(market)
    .bind(&now)
    .execute(pool)
    .await;

    let existing = match sqlx::query("SELECT id, symbol, isActive FROM Asset WHERE marketId = ?1")
        .bind(market)
        .fetch_all(pool)
        .await
    {
        Ok(rows) => rows,
        Err(_) => return result,
    };
    let mut existing_by_symbol: HashMap<String, (String, bool)> = HashMap::new();
    for row in &existing {
        existing_by_symbol.insert(
            row.try_get::<String, _>("symbol").unwrap_or_default(),
            (
                row.try_get::<String, _>("id").unwrap_or_default(),
                row.try_get::<i64, _>("isActive").unwrap_or(0) != 0,
            ),
        );
    }

    let mut misses_before: HashMap<String, i64> = HashMap::new();
    if let Ok(Some(raw)) = sqlx::query_scalar::<_, String>(
        "SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1",
    )
    .bind(format!("universe_misses:{market}"))
    .fetch_optional(pool)
    .await
    {
        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
            for (k, v) in map {
                if let Some(n) = v.as_i64() {
                    misses_before.insert(k, n);
                }
            }
        }
    }

    let effective_rows: Vec<&ScanRow> = if limit > 0 {
        rows.iter().take(limit as usize).collect()
    } else {
        rows.iter().collect()
    };
    let mut scanned_ids: HashSet<String> = HashSet::new();
    for row in &rows {
        scanned_ids.insert(row.symbol.clone());
    }
    let mut misses: HashMap<String, i64> = HashMap::new();
    for row in &rows {
        misses.insert(row.symbol.clone(), 0);
    }

    // Phase A: upsert assets.
    let mut created = 0usize;
    let mut updated = 0usize;
    for chunk in effective_rows.chunks(WRITE_CHUNK) {
        for row in chunk {
            let id = new_id("as");
            let res = sqlx::query(
                "INSERT INTO Asset (id, symbol, name, marketId, sector, industry, country, securityType, assetClass, isActive, createdAt) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?4, 'Stock', 'Equity', 1, ?7) \
                 ON CONFLICT(marketId, symbol) DO UPDATE SET name = excluded.name, \
                 sector = COALESCE(excluded.sector, Asset.sector), \
                 industry = COALESCE(excluded.industry, Asset.industry), \
                 country = excluded.country, securityType = excluded.securityType, \
                 assetClass = excluded.assetClass, isActive = 1",
            )
            .bind(&id)
            .bind(&row.symbol)
            .bind(&row.name)
            .bind(market)
            .bind(&row.sector)
            .bind(&row.industry)
            .bind(&now)
            .execute(pool)
            .await;
            if res.is_err() {
                result.failed += chunk.len();
                return result;
            }
        }
    }
    for row in &effective_rows {
        if existing_by_symbol.contains_key(&row.symbol) {
            updated += 1;
        } else {
            created += 1;
        }
    }
    result.created = created;
    result.updated = updated;

    // Phase B: asset ids.
    let all_assets = match sqlx::query("SELECT id, symbol FROM Asset WHERE marketId = ?1")
        .bind(market)
        .fetch_all(pool)
        .await
    {
        Ok(rows) => rows,
        Err(_) => return result,
    };
    let mut id_by_symbol: HashMap<String, String> = HashMap::new();
    for row in &all_assets {
        id_by_symbol.insert(
            row.try_get::<String, _>("symbol").unwrap_or_default(),
            row.try_get::<String, _>("id").unwrap_or_default(),
        );
    }

    // Phase C: upsert prices.
    let priced_rows: Vec<&&ScanRow> = effective_rows
        .iter()
        .filter(|row| id_by_symbol.contains_key(&row.symbol))
        .collect();
    result.failed += effective_rows.len() - priced_rows.len();
    for chunk in priced_rows.chunks(WRITE_CHUNK) {
        for row in chunk {
            let Some(asset_id) = id_by_symbol.get(&row.symbol) else {
                continue;
            };
            let res = sqlx::query(
                "INSERT INTO Price (assetId, price, changePct, marketCap, volume, peRatio, eps, \
                 dividendYield, fiftyTwoWeekHigh, fiftyTwoWeekLow, beta, source, updatedAt) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'tradingview', ?12) \
                 ON CONFLICT(assetId) DO UPDATE SET price = excluded.price, \
                 changePct = excluded.changePct, \
                 marketCap = COALESCE(excluded.marketCap, Price.marketCap), \
                 volume = COALESCE(excluded.volume, Price.volume), \
                 peRatio = COALESCE(excluded.peRatio, Price.peRatio), \
                 eps = COALESCE(excluded.eps, Price.eps), \
                 dividendYield = COALESCE(excluded.dividendYield, Price.dividendYield), \
                 fiftyTwoWeekHigh = COALESCE(excluded.fiftyTwoWeekHigh, Price.fiftyTwoWeekHigh), \
                 fiftyTwoWeekLow = COALESCE(excluded.fiftyTwoWeekLow, Price.fiftyTwoWeekLow), \
                 beta = COALESCE(excluded.beta, Price.beta), \
                 source = 'tradingview', updatedAt = excluded.updatedAt",
            )
            .bind(asset_id)
            .bind(row.price)
            .bind(row.change_pct)
            .bind(row.market_cap)
            .bind(row.volume)
            .bind(row.pe_ratio)
            .bind(row.eps)
            .bind(row.dividend_yield)
            .bind(row.fifty_two_week_high)
            .bind(row.fifty_two_week_low)
            .bind(row.beta)
            .bind(&now)
            .execute(pool)
            .await;
            if res.is_err() {
                result.failed += priced_rows.len() - result.ok;
                return result;
            }
            result.ok += 1;
        }
    }

    // Deactivate symbols absent from the scan after the delist threshold.
    let mut delisted_ids: Vec<String> = Vec::new();
    for (symbol, (id, is_active)) in &existing_by_symbol {
        if scanned_ids.contains(symbol) {
            continue;
        }
        let prior = *misses_before.get(symbol).unwrap_or(&0);
        let now_count = prior + 1;
        misses.insert(symbol.clone(), now_count);
        if *is_active && now_count >= DELIST_THRESHOLD {
            delisted_ids.push(id.clone());
        }
    }
    if !delisted_ids.is_empty() {
        for id in &delisted_ids {
            let _ = sqlx::query("UPDATE Asset SET isActive = 0 WHERE id = ?1")
                .bind(id)
                .execute(pool)
                .await;
        }
        result.deactivated = delisted_ids.len();
    }
    let mut next_misses = Map::new();
    for (sym, count) in &misses {
        if *count > 0 {
            next_misses.insert(sym.clone(), json!(count));
        }
    }
    let misses_json = Value::Object(next_misses).to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(format!("universe_misses:{market}"))
    .bind(&misses_json)
    .execute(pool)
    .await;

    result
}

/* ------------------------------------------------------------ batch refresh */

async fn upsert_yahoo_price(
    pool: &SqlitePool,
    asset_id: &str,
    price: f64,
    change_pct: f64,
    volume: Option<f64>,
    source: &str,
    now: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO Price (assetId, price, changePct, volume, source, updatedAt) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
         ON CONFLICT(assetId) DO UPDATE SET price = excluded.price, \
         changePct = excluded.changePct, volume = COALESCE(excluded.volume, Price.volume), \
         source = excluded.source, updatedAt = excluded.updatedAt",
    )
    .bind(asset_id)
    .bind(price)
    .bind(change_pct)
    .bind(volume)
    .bind(source)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(())
}

/// Refresh one market's active assets (or a scoped symbol list) and return
/// `(total, ok, failed)`. TradingView-covered markets do a whole-market sync;
/// everything else batches through the yfinance bridge.
async fn refresh_market_batch_for(
    pool: &SqlitePool,
    market: &str,
    limit: i64,
    symbols: Option<&[String]>,
) -> (usize, usize, usize) {
    if is_tradingview_market(market) {
        let sync = sync_market_universe(pool, market, limit).await;
        return (sync.scanned, sync.ok, sync.failed);
    }
    let assets: Vec<(String, String)> = if let Some(symbols) = symbols {
        if symbols.is_empty() {
            Vec::new()
        } else {
            let mut qb = sqlx::QueryBuilder::<Sqlite>::new(
                "SELECT id, symbol FROM Asset WHERE marketId = ",
            );
            qb.push_bind(market.to_string());
            qb.push(" AND isActive = 1 AND symbol IN (");
            let mut sep = qb.separated(", ");
            for sym in symbols {
                sep.push_bind(sym.clone());
            }
            sep.push_unseparated(")");
            match qb.build().fetch_all(pool).await {
                Ok(rows) => rows
                    .iter()
                    .map(|r| {
                        (
                            r.try_get::<String, _>("id").unwrap_or_default(),
                            r.try_get::<String, _>("symbol").unwrap_or_default(),
                        )
                    })
                    .collect(),
                Err(_) => Vec::new(),
            }
        }
    } else if limit > 0 {
        sqlx::query("SELECT id, symbol FROM Asset WHERE marketId = ?1 AND isActive = 1 LIMIT ?2")
            .bind(market)
            .bind(limit)
            .fetch_all(pool)
            .await
            .map(|rows| {
                rows.iter()
                    .map(|r| {
                        (
                            r.try_get::<String, _>("id").unwrap_or_default(),
                            r.try_get::<String, _>("symbol").unwrap_or_default(),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default()
    } else {
        sqlx::query("SELECT id, symbol FROM Asset WHERE marketId = ?1 AND isActive = 1")
            .bind(market)
            .fetch_all(pool)
            .await
            .map(|rows| {
                rows.iter()
                    .map(|r| {
                        (
                            r.try_get::<String, _>("id").unwrap_or_default(),
                            r.try_get::<String, _>("symbol").unwrap_or_default(),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    if assets.is_empty() {
        return (0, 0, 0);
    }
    let now = iso_from_ms(now_ms());
    let total = assets.len();
    let mut ok = 0usize;
    let mut failed = 0usize;
    for chunk in assets.chunks(BRIDGE_CHUNK) {
        let symbols: Vec<String> = chunk.iter().map(|(_, s)| s.clone()).collect();
        let payload = match fetch_quotes(&symbols, market).await {
            Ok(payload) => payload,
            Err(_) => Value::Null,
        };
        for (asset_id, symbol) in chunk {
            match quote_from_payload(&payload, symbol, market) {
                Some(quote) => {
                    if upsert_yahoo_price(
                        pool,
                        asset_id,
                        quote.price,
                        quote.change_pct,
                        quote.volume,
                        "yfinance",
                        &now,
                    )
                    .await
                    .is_ok()
                    {
                        ok += 1;
                    } else {
                        failed += 1;
                    }
                }
                None => failed += 1,
            }
        }
    }
    (total, ok, failed)
}

async fn refresh_market_batch(pool: &SqlitePool, market: &str, limit: i64) -> (usize, usize, usize) {
    refresh_market_batch_for(pool, market, limit, None).await
}

/* ------------------------------------------------------------ rate limit + in-flight */

fn rate_buckets() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate(key: &str, limit: u32, window: Duration) -> Result<(), u64> {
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

fn client_key(headers: &HeaderMap) -> String {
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
        "unknown".to_string()
    } else {
        host.to_string()
    }
}

fn in_flight() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

struct InFlightGuard(String);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight().lock() {
            set.remove(&self.0);
        }
    }
}

/* ------------------------------------------------------------ handlers */

async fn get_cron(State(state): State<ScraperOpsState>) -> Response {
    let pool = state.db.pool();
    match sqlx::query("SELECT 1").execute(pool).await {
        Ok(_) => {}
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to load cron config" })),
            )
                .into_response()
        }
    }
    let interval = get_interval_minutes(pool).await;
    let markets = get_configured_markets(pool).await;
    Json(json!({ "intervalMinutes": interval, "markets": markets })).into_response()
}

async fn post_cron(
    State(state): State<ScraperOpsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let pool = state.db.pool();
    let fail = || {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to save cron config" })),
        )
            .into_response()
    };
    let body = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(Value::Null) | Err(_) => return fail(),
        Ok(_) => Map::new(),
    };
    let interval = body.get("intervalMinutes").and_then(Value::as_f64);
    if let Some(value) = interval {
        if value.is_finite() && value > 0.0 {
            let minutes = value as i64;
            if upsert_cron_job(pool, PRICE_REFRESH_TYPE, Some(minutes), true)
                .await
                .is_err()
            {
                return fail();
            }
            if upsert_cron_job(pool, NEWS_REFRESH_TYPE, Some(minutes), true)
                .await
                .is_err()
            {
                return fail();
            }
        }
    }
    if let Some(Value::Array(markets)) = body.get("markets") {
        if !markets.is_empty() {
            if set_markets(pool, markets).await.is_err() {
                return fail();
            }
        }
    }
    let current_interval = get_interval_minutes(pool).await;
    let current_markets = get_configured_markets(pool).await;
    Json(json!({
        "success": true,
        "intervalMinutes": current_interval,
        "markets": current_markets,
    }))
    .into_response()
}

async fn post_refresh(
    State(state): State<ScraperOpsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let rate_key = format!("refresh:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 30, Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Too many requests - slow down" })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    let fail = || {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to refresh prices" })),
        )
            .into_response()
    };
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(Value::Null) | Err(_) => Map::new(),
        Ok(_) => return fail(),
    };
    let market_raw = match body.get("market") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if s.is_empty() {
                None
            } else {
                Some(s.clone())
            }
        }
        Some(Value::Bool(false)) => None,
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => None,
        Some(_) => return fail(),
    };
    let market = to_market_id(&market_raw.unwrap_or_else(|| "US".to_string()).to_uppercase());
    let symbols: Vec<String> = match body.get("symbols") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_uppercase())
            .collect(),
        _ => Vec::new(),
    };

    {
        let mut set = in_flight().lock().unwrap_or_else(|e| e.into_inner());
        if set.contains(&market) {
            return Json(json!({
                "success": true,
                "total": 0,
                "ok": 0,
                "failed": 0,
                "skipped": true,
            }))
            .into_response();
        }
        set.insert(market.clone());
    }
    let _guard = InFlightGuard(market.clone());
    let pool = state.db.pool();

    if is_tradingview_market(&market) {
        if !symbols.is_empty() {
            let mut qb = sqlx::QueryBuilder::<Sqlite>::new(
                "SELECT id, symbol FROM Asset WHERE marketId = ",
            );
            qb.push_bind(market.clone());
            qb.push(" AND isActive = 1 AND symbol IN (");
            let mut sep = qb.separated(", ");
            for symbol in &symbols {
                sep.push_bind(symbol.clone());
            }
            sep.push_unseparated(")");
            let assets = qb.build().fetch_all(pool).await.unwrap_or_default();
            if !assets.is_empty() {
                let asset_pairs: Vec<(String, String)> = assets
                    .iter()
                    .map(|r| {
                        (
                            r.try_get::<String, _>("id").unwrap_or_default(),
                            r.try_get::<String, _>("symbol").unwrap_or_default(),
                        )
                    })
                    .collect();
                let symbols_list: Vec<String> = asset_pairs.iter().map(|(_, s)| s.clone()).collect();
                let payload = fetch_quotes(&symbols_list, &market)
                    .await
                    .unwrap_or(Value::Null);
                let now = iso_from_ms(now_ms());
                let mut ok = 0usize;
                for (asset_id, symbol) in &asset_pairs {
                    if let Some(quote) = quote_from_payload(&payload, symbol, &market) {
                        if upsert_yahoo_price(
                            pool,
                            asset_id,
                            quote.price,
                            quote.change_pct,
                            quote.volume,
                            "yfinance",
                            &now,
                        )
                        .await
                        .is_ok()
                        {
                            ok += 1;
                        }
                    }
                }
                if ok > 0 {
                    return Json(json!({
                        "success": true,
                        "total": asset_pairs.len(),
                        "ok": ok,
                        "failed": asset_pairs.len() - ok,
                        "source": "yfinance",
                    }))
                    .into_response();
                }
            }
        }
        let sync = sync_market_universe(pool, &market, 0).await;
        return Json(json!({
            "success": true,
            "total": sync.scanned,
            "ok": sync.ok,
            "failed": sync.failed,
            "source": "tradingview",
        }))
        .into_response();
    }

    let (total, ok, failed) = if symbols.is_empty() {
        refresh_market_batch_for(pool, &market, 0, None).await
    } else {
        refresh_market_batch_for(pool, &market, 0, Some(&symbols)).await
    };
    Json(json!({
        "success": true,
        "total": total,
        "ok": ok,
        "failed": failed,
    }))
    .into_response()
}

/* ------------------------------------------------------------ scraper engine */

static SCRAPE_RUNNING: AtomicBool = AtomicBool::new(false);
static SYNC_RUNNING: AtomicBool = AtomicBool::new(false);
static MARKET_CURSOR: AtomicUsize = AtomicUsize::new(0);

struct QuoteLite {
    price: f64,
    change_pct: f64,
    market_cap: Option<f64>,
    volume: Option<f64>,
}

/// Native subset of `fetchQuoteWithFallback`: crypto Binance ticker, cached
/// TradingView whole-market scan, and the yfinance bridge. Nothing fabricated:
/// a miss returns `ok = false` with the honest error.
async fn fetch_quote_with_fallback(
    pool: &SqlitePool,
    symbol: &str,
    market: &str,
) -> (bool, Option<QuoteLite>, String, Option<String>) {
    if market == "CRYPTO" && is_data_source_enabled(pool, "binance").await {
        if let Some((price, change_pct, volume)) = crypto_quote_for_scraper(pool, symbol).await {
            return (
                true,
                Some(QuoteLite {
                    price,
                    change_pct,
                    market_cap: None,
                    volume,
                }),
                "crypto".to_string(),
                None,
            );
        }
    }
    if is_data_source_enabled(pool, "tradingview").await && is_tradingview_market(market) {
        if let Ok(rows) = get_cached_market_scan(market).await {
            let base = symbol.split('.').next().unwrap_or(symbol);
            if let Some(row) = rows.iter().find(|r| r.symbol == symbol || r.symbol == base) {
                return (
                    true,
                    Some(QuoteLite {
                        price: row.price,
                        change_pct: row.change_pct,
                        market_cap: row.market_cap,
                        volume: row.volume,
                    }),
                    "tradingview".to_string(),
                    None,
                );
            }
        }
    }
    if is_data_source_enabled(pool, "yfinance").await {
        if let Ok(payload) = fetch_quotes(&[symbol.to_string()], market).await {
            if let Some(quote) = quote_from_payload(&payload, symbol, market) {
                return (
                    true,
                    Some(QuoteLite {
                        price: quote.price,
                        change_pct: quote.change_pct,
                        market_cap: None,
                        volume: quote.volume,
                    }),
                    "yfinance".to_string(),
                    None,
                );
            }
        }
    }
    (
        false,
        None,
        "none".to_string(),
        Some("All price sources are unavailable".to_string()),
    )
}

async fn learn(pool: &SqlitePool, source: &str, market: &str, status: &str, error: Option<&str>) {
    let success = if status == "ok" { 1_i64 } else { 0_i64 };
    let failure = if status == "ok" { 0_i64 } else { 1_i64 };
    let now = iso_from_ms(now_ms());
    let id = format!("{source}:{market}:*");
    let _ = sqlx::query(
        "INSERT INTO SourceHealth (id, source, market, symbol, successCount, failCount, lastStatus, lastError, updatedAt) \
         VALUES (?1, ?2, ?3, '*', ?4, ?5, ?6, ?7, ?8) \
         ON CONFLICT(source, market, symbol) DO UPDATE SET \
           successCount = SourceHealth.successCount + excluded.successCount, \
           failCount = SourceHealth.failCount + excluded.failCount, \
           lastStatus = excluded.lastStatus, lastError = excluded.lastError, \
           updatedAt = excluded.updatedAt",
    )
    .bind(new_id("sh"))
    .bind(source)
    .bind(market)
    .bind(success)
    .bind(failure)
    .bind(status)
    .bind(error)
    .bind(&now)
    .execute(pool)
    .await;
    let _ = id;
}

async fn scrape_asset(pool: &SqlitePool, asset_id: &str, symbol: &str, market: &str) -> bool {
    let (ok, quote, source, error) = fetch_quote_with_fallback(pool, symbol, market).await;
    if ok {
        if let Some(q) = quote {
            let now = iso_from_ms(now_ms());
            let stored = sqlx::query(
                "INSERT INTO Price (assetId, price, changePct, marketCap, volume, source, updatedAt) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 'scraper', ?6) \
                 ON CONFLICT(assetId) DO UPDATE SET price = excluded.price, \
                 changePct = excluded.changePct, \
                 marketCap = COALESCE(excluded.marketCap, Price.marketCap), \
                 volume = COALESCE(excluded.volume, Price.volume), \
                 source = 'scraper', updatedAt = excluded.updatedAt",
            )
            .bind(asset_id)
            .bind(q.price)
            .bind(q.change_pct)
            .bind(q.market_cap)
            .bind(q.volume)
            .bind(&now)
            .execute(pool)
            .await;
            if stored.is_ok() {
                learn(pool, &source, market, "ok", None).await;
                return true;
            }
            learn(pool, &source, market, "network_error", Some("Failed to store price in JDDS")).await;
            return false;
        }
    }
    learn(pool, &source, market, "blocked", error.as_deref()).await;
    false
}

async fn run_price_scraper(
    pool: &SqlitePool,
    markets: &[String],
    symbols: Option<&[String]>,
    limit: i64,
) -> Result<(usize, usize, usize), String> {
    seed_universe(pool, markets).await?;
    let mut qb = sqlx::QueryBuilder::<Sqlite>::new(
        "SELECT a.id, a.symbol, a.marketId FROM Asset a",
    );
    let has_symbols = symbols.map(|s| !s.is_empty()).unwrap_or(false);
    if !has_symbols {
        qb.push(" JOIN Market m ON m.id = a.marketId");
    }
    qb.push(" WHERE a.isActive = 1 AND a.marketId IN (");
    let mut sep = qb.separated(", ");
    for market in markets {
        sep.push_bind(market.clone());
    }
    if has_symbols {
        if let Some(syms) = symbols {
            qb.push(") AND a.symbol IN (");
            let mut sep2 = qb.separated(", ");
            for s in syms {
                sep2.push_bind(s.clone());
            }
        }
    } else {
        qb.push(") AND m.enabled = 1");
    }
    if has_symbols {
        qb.push(")");
    }
    let rows = qb
        .build()
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
    let mut targets: Vec<(String, String, String)> = rows
        .iter()
        .map(|r| {
            (
                r.try_get::<String, _>("id").unwrap_or_default(),
                r.try_get::<String, _>("symbol").unwrap_or_default(),
                r.try_get::<String, _>("marketId").unwrap_or_default(),
            )
        })
        .collect();
    if !has_symbols && limit >= 0 && (limit as usize) < targets.len() {
        targets.truncate(limit as usize);
    }
    let mut ok = 0usize;
    let mut failed = 0usize;
    for (id, symbol, market) in &targets {
        if scrape_asset(pool, id, symbol, market).await {
            ok += 1;
        } else {
            failed += 1;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    Ok((targets.len(), ok, failed))
}

#[derive(Default, Clone, Copy)]
pub(crate) struct ScrapeSummary {
    pub total: usize,
    pub ok: usize,
    pub failed: usize,
    pub disabled: bool,
}

impl ScrapeSummary {
    pub(crate) fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("total".into(), json!(self.total));
        obj.insert("ok".into(), json!(self.ok));
        obj.insert("failed".into(), json!(self.failed));
        if self.disabled {
            obj.insert("disabled".into(), json!(true));
        }
        Value::Object(obj)
    }
}

pub(crate) async fn trigger_scrape(
    pool: &SqlitePool,
    market: Option<&str>,
    symbols: Option<&[String]>,
    limit: Option<i64>,
) -> Result<ScrapeSummary, String> {
    let (mode, page_size) = get_price_scraper_config(pool).await;
    if mode == "off" {
        return Ok(ScrapeSummary {
            disabled: true,
            ..ScrapeSummary::default()
        });
    }
    let has_symbols = symbols.map(|s| !s.is_empty()).unwrap_or(false);
    if !has_symbols && SYNC_RUNNING.load(Ordering::SeqCst) {
        return Ok(ScrapeSummary::default());
    }
    if SCRAPE_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(ScrapeSummary::default());
    }
    struct FlagGuard;
    impl Drop for FlagGuard {
        fn drop(&mut self) {
            SCRAPE_RUNNING.store(false, Ordering::SeqCst);
        }
    }
    let _flag = FlagGuard;

    let all_markets: Vec<String> = match market {
        Some(m) => vec![m.to_string()],
        None => get_configured_markets(pool).await,
    };
    let effective_limit = limit.unwrap_or(if has_symbols { page_size } else { 0 });
    let summary = if has_symbols {
        let syms = symbols.unwrap_or(&[]);
        let (total, ok, failed) =
            run_price_scraper(pool, &all_markets, Some(syms), effective_limit).await?;
        ScrapeSummary {
            total,
            ok,
            failed,
            disabled: false,
        }
    } else if all_markets.is_empty() {
        ScrapeSummary::default()
    } else {
        let start = MARKET_CURSOR.load(Ordering::SeqCst);
        let take = all_markets.len().min(4);
        let mut summary = ScrapeSummary::default();
        for i in 0..take {
            let market = &all_markets[(start + i) % all_markets.len()];
            let (total, ok, failed) = refresh_market_batch(pool, market, 0).await;
            summary.total += total;
            summary.ok += ok;
            summary.failed += failed;
        }
        MARKET_CURSOR.store((start + take) % all_markets.len(), Ordering::SeqCst);
        summary
    };

    let now = now_ms();
    let interval = get_interval_minutes(pool).await;
    let next = now + interval * 60_000;
    let _ = sqlx::query(
        "INSERT INTO CronJob (id, type, intervalMinutes, lastRunAt, nextRunAt, enabled) \
         VALUES (?1, ?2, 15, ?3, ?4, 1) \
         ON CONFLICT(type) DO UPDATE SET lastRunAt = excluded.lastRunAt, \
         nextRunAt = excluded.nextRunAt, enabled = 1",
    )
    .bind(new_id("cj"))
    .bind(PRICE_REFRESH_TYPE)
    .bind(iso_from_ms(now))
    .bind(iso_from_ms(next))
    .execute(pool)
    .await;

    Ok(summary)
}

pub(crate) async fn run_universe_sync(pool: &SqlitePool) -> (usize, usize, usize) {
    if SYNC_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return (0, 0, 0);
    }
    struct SyncGuard;
    impl Drop for SyncGuard {
        fn drop(&mut self) {
            SYNC_RUNNING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = SyncGuard;
    let configured = get_configured_markets(pool).await;
    let tv_markets: Vec<String> = configured
        .into_iter()
        .filter(|m| is_tradingview_market(m))
        .collect();
    let mut ok = 0usize;
    let mut created = 0usize;
    for (index, market) in tv_markets.iter().enumerate() {
        let r = sync_market_universe(pool, market, 0).await;
        ok += r.ok;
        created += r.created;
        if index + 1 < tv_markets.len() {
            tokio::time::sleep(Duration::from_millis(3000)).await;
        }
    }
    let now = iso_from_ms(now_ms());
    let _ = sqlx::query(
        "INSERT INTO CronJob (id, type, intervalMinutes, lastRunAt, enabled) \
         VALUES (?1, 'universe_sync', 1440, ?2, 1) \
         ON CONFLICT(type) DO UPDATE SET lastRunAt = excluded.lastRunAt, enabled = 1",
    )
    .bind(new_id("cj"))
    .bind(&now)
    .execute(pool)
    .await;
    (tv_markets.len(), ok, created)
}

/* ------------------------------------------------------------ scraper routes */

fn opt_iso_z(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.trim().is_empty() => {
            let trimmed = s.trim();
            if let Some(stem) = trimmed.strip_suffix("+00:00") {
                json!(format!("{stem}Z"))
            } else if trimmed.ends_with('Z') {
                json!(trimmed)
            } else if trimmed.contains(' ') {
                json!(format!("{}Z", trimmed.replacen(' ', "T", 1)))
            } else {
                json!(format!("{trimmed}Z"))
            }
        }
        _ => Value::Null,
    }
}

async fn scraper_status_json(pool: &SqlitePool) -> Result<Value, sqlx::Error> {
    let markets = get_configured_markets(pool).await;
    let interval = get_interval_minutes(pool).await;
    let (mode, page_size) = get_price_scraper_config(pool).await;
    let job = sqlx::query(
        "SELECT lastRunAt, nextRunAt FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(PRICE_REFRESH_TYPE)
    .fetch_optional(pool)
    .await?;
    let (last_run, next_run) = match job {
        Some(row) => (
            row.try_get::<Option<String>, _>("lastRunAt").ok().flatten(),
            row.try_get::<Option<String>, _>("nextRunAt").ok().flatten(),
        ),
        None => (None, None),
    };
    let health_rows = sqlx::query(
        "SELECT source, market, COALESCE(SUM(successCount), 0) AS successCount, \
         COALESCE(SUM(failCount), 0) AS failCount, MAX(lastStatus) AS lastStatus \
         FROM SourceHealth GROUP BY source, market ORDER BY source, market",
    )
    .fetch_all(pool)
    .await?;
    let source_health: Vec<Value> = health_rows
        .iter()
        .map(|row| {
            json!({
                "source": row.try_get::<String, _>("source").unwrap_or_default(),
                "market": row.try_get::<String, _>("market").unwrap_or_default(),
                "_sum": {
                    "successCount": row.try_get::<i64, _>("successCount").unwrap_or(0),
                    "failCount": row.try_get::<i64, _>("failCount").unwrap_or(0),
                },
                "_max": {
                    "lastStatus": row.try_get::<Option<String>, _>("lastStatus").ok().flatten(),
                },
            })
        })
        .collect();
    Ok(json!({
        "markets": markets,
        "intervalMinutes": interval,
        "enabled": mode != "off",
        "mode": mode,
        "pageSize": page_size,
        "config": { "mode": mode, "pageSize": page_size },
        "lastRunAt": opt_iso_z(last_run),
        "nextRunAt": opt_iso_z(next_run),
        "sourceHealth": source_health,
    }))
}

fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

async fn get_scraper(State(state): State<ScraperOpsState>) -> Response {
    match scraper_status_json(state.db.pool()).await {
        Ok(value) => Json(value).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to load scraper status" })),
        )
            .into_response(),
    }
}

async fn post_scraper(
    State(state): State<ScraperOpsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let rate_key = format!("scraper:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 20, Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Too many requests - slow down" })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    let pool = state.db.pool();
    let fail = || {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to trigger scrape" })),
        )
            .into_response()
    };
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(Value::Null) => return fail(),
        Ok(_) => Map::new(),
        Err(_) => Map::new(),
    };

    if let Some(config) = body.get("config").filter(|v| js_truthy(v)) {
        if let Some(obj) = config.as_object() {
            let mut cfg_mode: Option<String> = None;
            let mut cfg_page: Option<i64> = None;
            if let Some(mode) = obj.get("mode").and_then(Value::as_str) {
                if matches!(mode, "auto" | "off" | "manual") {
                    cfg_mode = Some(mode.to_string());
                }
            }
            if let Some(size) = obj.get("pageSize").and_then(Value::as_f64) {
                if size.is_finite() && size > 0.0 {
                    cfg_page = Some(size as i64);
                }
            }
            if (cfg_mode.is_some() || cfg_page.is_some())
                && set_price_scraper_config(pool, cfg_mode.as_deref(), cfg_page)
                    .await
                    .is_err()
            {
                return fail();
            }
        }
    }

    if matches!(body.get("sync"), Some(Value::Bool(true))) {
        let (markets, ok, created) = run_universe_sync(pool).await;
        return Json(json!({
            "success": true,
            "sync": { "markets": markets, "ok": ok, "created": created },
        }))
        .into_response();
    }

    let has_symbols = matches!(body.get("symbols"), Some(Value::Array(items)) if !items.is_empty());
    let has_scrape_params = has_symbols
        || matches!(body.get("market"), Some(Value::String(_)))
        || matches!(body.get("limit"), Some(Value::Number(_)));
    let wants_scrape = has_scrape_params || body.is_empty();
    if !wants_scrape {
        return Json(json!({
            "success": true,
            "total": 0,
            "ok": 0,
            "failed": 0,
        }))
        .into_response();
    }

    let symbols: Option<Vec<String>> = match body.get("symbols") {
        Some(Value::Array(items)) if !items.is_empty() => Some(
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
        ),
        _ => None,
    };
    let market = body.get("market").and_then(Value::as_str);
    let limit = body.get("limit").and_then(Value::as_f64).map(|n| n as i64);
    match trigger_scrape(pool, market, symbols.as_deref(), limit).await {
        Ok(summary) => {
            let mut obj = Map::new();
            obj.insert("success".into(), json!(true));
            obj.insert("total".into(), json!(summary.total));
            obj.insert("ok".into(), json!(summary.ok));
            obj.insert("failed".into(), json!(summary.failed));
            if summary.disabled {
                obj.insert("disabled".into(), json!(true));
            }
            Json(Value::Object(obj)).into_response()
        }
        Err(_) => fail(),
    }
}

async fn get_cron_run(
    State(state): State<ScraperOpsState>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    match trigger_scrape(state.db.pool(), None, None, None).await {
        Ok(summary) => Json(json!({ "success": true, "scrape": summary.to_json() })).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Cron cycle failed" })),
        )
            .into_response(),
    }
}

async fn post_cron_run(
    State(state): State<ScraperOpsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let fail = || {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Cron cycle failed" })),
        )
            .into_response()
    };
    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(map)) => map,
        Ok(Value::Null) => return fail(),
        Ok(_) => Map::new(),
        Err(_) => Map::new(),
    };
    let pool = state.db.pool();
    let scrape = match trigger_scrape(pool, None, None, None).await {
        Ok(summary) => summary.to_json(),
        Err(_) => return fail(),
    };
    let sync = if matches!(body.get("universeSync"), Some(Value::Bool(true))) {
        let (markets, ok, created) = run_universe_sync(pool).await;
        json!({ "markets": markets, "ok": ok, "created": created })
    } else {
        Value::Null
    };
    let mut news = false;
    if matches!(body.get("news"), Some(Value::Bool(true))) {
        if trigger_news_ingest(&state.db).await.is_err() {
            return fail();
        }
        news = true;
    }
    Json(json!({
        "success": true,
        "scrape": scrape,
        "sync": sync,
        "news": news,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-scraper-ops-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)",
            "CREATE TABLE CronJob (id TEXT PRIMARY KEY, type TEXT UNIQUE, intervalMinutes INTEGER DEFAULT 15, lastRunAt TEXT, nextRunAt TEXT, enabled INTEGER DEFAULT 1)",
            "CREATE TABLE Market (id TEXT PRIMARY KEY, country TEXT UNIQUE, exchange TEXT, timezone TEXT, openHour INTEGER, closeHour INTEGER, enabled INTEGER DEFAULT 1, isCrypto INTEGER DEFAULT 0, createdAt TEXT)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, sector TEXT, industry TEXT, country TEXT, securityType TEXT, assetClass TEXT, isActive INTEGER DEFAULT 1, createdAt TEXT, UNIQUE(marketId, symbol))",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, marketCap REAL, volume REAL, peRatio REAL, eps REAL, dividendYield REAL, fiftyTwoWeekHigh REAL, fiftyTwoWeekLow REAL, beta REAL, source TEXT, updatedAt TEXT)",
            "CREATE TABLE SourceHealth (id TEXT PRIMARY KEY, source TEXT, market TEXT, symbol TEXT, successCount INTEGER DEFAULT 0, failCount INTEGER DEFAULT 0, lastStatus TEXT, lastError TEXT, lastSuccessAt TEXT, lastFailureAt TEXT, updatedAt TEXT, UNIQUE(source, market, symbol))",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn body_json(resp: Response) -> Value {
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn scan_row_parsing_and_change_pct_match_contract() {
        let payload = json!({
            "totalCount": 3,
            "data": [
                {
                    "s": "NASDAQ:AAPL",
                    "d": ["AAPL", "Apple Inc.", 190.5, 2950000000000.0, "stock", "USD", "Technology", "Consumer Electronics", 52000000, 30.1, 6.42, 0.55, 199.0, 164.0, 1.3, -1.25]
                },
                {
                    "s": "NYSE:SPY",
                    "d": ["SPY", "SPDR", 500.0, 500000000000.0, "fund", "USD", "", "", 1000, 0, 0, 0, 0, 0, 0, 0]
                },
                {
                    "s": "NASDAQ:BAD",
                    "d": ["BAD", "Bad", 0, 0, "stock", "USD", "", "", 0, 0, 0, 0, 0, 0, 0, 0]
                },
                {
                    "s": "XETR:SAP",
                    "d": ["SAP", "SAP SE", 180.0, 200000000000.0, "stock", "EUR", "Technology", "Software", 1000, 0, 0, 0, 0, 0, 0, 0]
                }
            ]
        });
        let rows = parse_scan_rows(&payload);
        assert_eq!(rows.len(), 2);
        let aapl = &rows[0];
        assert_eq!(aapl.symbol, "AAPL");
        assert_eq!(aapl.exchange, "NASDAQ");
        assert_eq!(aapl.name, "Apple Inc.");
        assert_eq!(aapl.price, 190.5);
        // changePctFromAbsolute(190.5, -1.25) = -1.25 / 191.75 * 100 = -0.6519
        assert!((aapl.change_pct - (-0.6519)).abs() < 1e-6);
        assert_eq!(aapl.market_cap, Some(2950000000000.0));
        assert_eq!(aapl.pe_ratio, Some(30.1));
        assert_eq!(aapl.beta, Some(1.3));
        assert_eq!(aapl.sector.as_deref(), Some("Technology"));
        let sap = &rows[1];
        assert_eq!(sap.symbol, "SAP");
        assert_eq!(sap.change_pct, 0.0);
        assert_eq!(sap.eps, None);
        assert_eq!(change_pct_from_absolute(10.0, 0.0), 0.0);
        assert_eq!(change_pct_from_absolute(0.0, 1.0), 0.0);
    }

    #[test]
    fn config_defaults_and_mode_parsing() {
        assert_eq!(parse_scraper_config("{}"), ("auto".into(), 20));
        assert_eq!(
            parse_scraper_config(r#"{"mode":"off","pageSize":45}"#),
            ("off".into(), 45)
        );
        assert_eq!(
            parse_scraper_config(r#"{"mode":"weird","pageSize":0}"#),
            ("auto".into(), 20)
        );
    }

    #[tokio::test]
    async fn cron_config_read_write_and_refresh_empty_market() {
        let (db, path) = setup_db().await;
        let state = ScraperOpsState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        // Defaults: interval 15 and fallback market US.
        let resp = get_cron(State(state.clone())).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let json = body_json(resp).await;
        assert_eq!(json["intervalMinutes"], 15);
        assert_eq!(json["markets"], json!(["US"]));

        // Set interval only: both cron rows are upserted, no refresh triggered.
        let resp = post_cron(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"intervalMinutes": 7}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let json = body_json(resp).await;
        assert_eq!(json["success"], true);
        assert_eq!(json["intervalMinutes"], 7);
        assert_eq!(json["markets"], json!(["US"]));
        let price_row: (i64, i64) = sqlx::query_as(
            "SELECT intervalMinutes, enabled FROM CronJob WHERE type = 'price_refresh'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(price_row, (7, 1));
        let news_row: (i64, i64) = sqlx::query_as(
            "SELECT intervalMinutes, enabled FROM CronJob WHERE type = 'news_refresh'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(news_row, (7, 1));

        // Set markets with scraper off -> persisted, no network refresh.
        let _ = set_price_scraper_config(db.pool(), Some("off"), None)
            .await
            .unwrap();
        let resp = post_cron(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"markets": ["PK", "IN"]}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let json = body_json(resp).await;
        assert_eq!(json["markets"], json!(["PK", "IN"]));
        // Disabled markets fallback reads the stored list.
        assert_eq!(
            get_configured_markets(db.pool()).await,
            vec!["PK".to_string(), "IN".to_string()]
        );

        // Invalid JSON -> 500.
        let resp = post_cron(
            State(state.clone()),
            headers.clone(),
            Bytes::from_static(b"not-json"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        // /api/refresh with no assets for market -> zeros (no bridge spawn).
        let resp = post_refresh(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"market": "ZZ"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let json = body_json(resp).await;
        assert_eq!(
            json,
            json!({"success": true, "total": 0, "ok": 0, "failed": 0})
        );

        // /api/refresh with explicit symbols and no matching assets -> zeros.
        let resp = post_refresh(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"market": "US", "symbols": ["NOPE"]}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body_json(resp).await["total"], 0);

        // Cross-origin mutation is blocked.
        let mut bad = headers.clone();
        bad.insert("origin", HeaderValue::from_static("https://evil.example"));
        let resp = post_cron(
            State(state),
            bad,
            Bytes::from(json!({"intervalMinutes": 9}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn scraper_status_group_health_and_post_controls() {
        let (db, path) = setup_db().await;
        let state = ScraperOpsState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        sqlx::query(
            "INSERT INTO CronJob (id, type, intervalMinutes, lastRunAt, nextRunAt, enabled) \
             VALUES ('cj1','price_refresh',12,'2026-12-21T10:00:00.000+00:00',NULL,1)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO SystemConfig (key, value) VALUES ('price_scraper_config', '{\"mode\":\"off\",\"pageSize\":50}')",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO SourceHealth (id, source, market, symbol, successCount, failCount, lastStatus, updatedAt) \
             VALUES ('h1','yfinance','US','*',5,1,'ok','2026-12-21T10:01:00Z'), \
                    ('h3','tradingview','PK','*',0,2,'error','2026-12-21T10:02:00Z')",
        )
        .execute(db.pool())
        .await
        .unwrap();

        // GET /api/scraper status shape.
        let resp = get_scraper(State(state.clone())).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let status = body_json(resp).await;
        assert_eq!(status["markets"], json!(["US"]));
        assert_eq!(status["intervalMinutes"], 12);
        assert_eq!(status["enabled"], false);
        assert_eq!(status["mode"], "off");
        assert_eq!(status["pageSize"], 50);
        assert_eq!(status["config"], json!({"mode": "off", "pageSize": 50}));
        assert_eq!(status["lastRunAt"], "2026-12-21T10:00:00.000Z");
        assert_eq!(status["nextRunAt"], Value::Null);
        let health = status["sourceHealth"].as_array().unwrap();
        assert_eq!(health.len(), 2);
        let tv = health.iter().find(|h| h["source"] == "tradingview").unwrap();
        assert_eq!(tv["market"], "PK");
        assert_eq!(tv["_sum"]["successCount"], 0);
        assert_eq!(tv["_sum"]["failCount"], 2);
        assert_eq!(tv["_max"]["lastStatus"], "error");
        let yf = health.iter().find(|h| h["source"] == "yfinance").unwrap();
        assert_eq!(yf["_sum"]["successCount"], 5);
        assert_eq!(yf["_sum"]["failCount"], 1);

        // Config-only POST persists and does not scrape.
        let resp = post_scraper(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"config": {"mode": "auto", "pageSize": 30}}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(
            body,
            json!({"success": true, "total": 0, "ok": 0, "failed": 0})
        );
        assert_eq!(
            get_price_scraper_config(db.pool()).await,
            ("auto".to_string(), 30)
        );

        // Empty body triggers a scrape; mode off -> honest disabled summary.
        let _ = set_price_scraper_config(db.pool(), Some("off"), None)
            .await
            .unwrap();
        let resp = post_scraper(
            State(state.clone()),
            headers.clone(),
            Bytes::from_static(b"{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            body_json(resp).await,
            json!({"success": true, "total": 0, "ok": 0, "failed": 0, "disabled": true})
        );

        // Universe sync with only non-TradingView configured markets is a no-op.
        let resp = post_scraper(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"sync": true}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            body_json(resp).await,
            json!({"success": true, "sync": {"markets": 0, "ok": 0, "created": 0}})
        );

        // Rate limit: after enough POSTs the limiter returns 429 + Retry-After.
        // (Guard labels are per client key; use a dedicated tab key.)
        let mut limited = headers.clone();
        limited.insert("x-be-client", HeaderValue::from_static("tab-limit-12345"));
        let mut saw_429 = false;
        for _ in 0..25 {
            let resp = post_scraper(
                State(state.clone()),
                limited.clone(),
                Bytes::from(json!({"config": {}}).to_string()),
            )
            .await;
            if resp.status() == StatusCode::TOO_MANY_REQUESTS {
                assert!(resp.headers().contains_key(RETRY_AFTER));
                saw_429 = true;
                break;
            }
        }
        assert!(saw_429);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn cron_run_routes_report_disabled_scrape_and_optional_blocks() {
        let (db, path) = setup_db().await;
        let state = ScraperOpsState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));
        let _ = set_price_scraper_config(db.pool(), Some("off"), None)
            .await
            .unwrap();

        let resp = get_cron_run(State(state.clone()), headers.clone()).await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            body_json(resp).await,
            json!({
                "success": true,
                "scrape": {"total": 0, "ok": 0, "failed": 0, "disabled": true}
            })
        );

        let resp = post_cron_run(
            State(state.clone()),
            headers.clone(),
            Bytes::from_static(b"{}"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            body_json(resp).await,
            json!({
                "success": true,
                "scrape": {"total": 0, "ok": 0, "failed": 0, "disabled": true},
                "sync": null,
                "news": false
            })
        );

        // Invalid JSON is tolerated like `.catch(() => ({}))`.
        let resp = post_cron_run(
            State(state.clone()),
            headers.clone(),
            Bytes::from_static(b"not-json"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body_json(resp).await["news"], false);

        // JSON null throws in the TS destructure path -> 500.
        let resp = post_cron_run(
            State(state),
            headers,
            Bytes::from_static(b"null"),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
