//! Native market feed routes that read Yahoo quotes through the Python bridge:
//! - `GET /api/forex` (major FX pairs, SWR cache + persisted `SystemConfig`)
//! - `GET /api/commodities` (major commodity futures, same cache contract)
//! - `POST/DELETE /api/symbols` (add verified Yahoo symbols to JDDS / remove)
//!
//! Mirrors the former Next routes: an expired cache is served immediately while
//! a background rebuild runs; a cold start serves the persisted last-good
//! payload and refreshes in the background; nothing is fabricated (`found:false`
//! with zero price when the bridge has no usable quote).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::yahoo_bridge::{fetch_quotes, quote_from_payload};

const CACHE_TTL_MS: i64 = 2 * 60 * 1000;
const FOREX_PERSIST_KEY: &str = "api_cache:forex";
const COMMODITY_PERSIST_KEY: &str = "api_cache:commodities";

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
struct CommodityDef {
    symbol: &'static str,
    name: &'static str,
    unit: &'static str,
}

#[derive(Clone, Copy)]
struct ForexDef {
    symbol: &'static str,
    name: &'static str,
    base: &'static str,
    quote: &'static str,
}

/// Mirrors `COMMODITY_CATALOG` in `src/lib/market-catalog.ts`.
const COMMODITY_CATALOG: &[CommodityDef] = &[
    CommodityDef { symbol: "GC=F", name: "Gold", unit: "USD/oz" },
    CommodityDef { symbol: "SI=F", name: "Silver", unit: "USD/oz" },
    CommodityDef { symbol: "CL=F", name: "Crude Oil (WTI)", unit: "USD/bbl" },
    CommodityDef { symbol: "BZ=F", name: "Brent Crude", unit: "USD/bbl" },
    CommodityDef { symbol: "NG=F", name: "Natural Gas", unit: "USD/MMBtu" },
    CommodityDef { symbol: "HG=F", name: "Copper", unit: "USD/lb" },
    CommodityDef { symbol: "PL=F", name: "Platinum", unit: "USD/oz" },
    CommodityDef { symbol: "PA=F", name: "Palladium", unit: "USD/oz" },
    CommodityDef { symbol: "ALI=F", name: "Aluminum", unit: "USD/t" },
    CommodityDef { symbol: "ZW=F", name: "Wheat", unit: "USc/bu" },
    CommodityDef { symbol: "ZC=F", name: "Corn", unit: "USc/bu" },
    CommodityDef { symbol: "ZS=F", name: "Soybeans", unit: "USc/bu" },
    CommodityDef { symbol: "KC=F", name: "Coffee", unit: "USc/lb" },
    CommodityDef { symbol: "CC=F", name: "Cocoa", unit: "USD/t" },
    CommodityDef { symbol: "SB=F", name: "Sugar", unit: "USc/lb" },
    CommodityDef { symbol: "CT=F", name: "Cotton", unit: "USc/lb" },
    CommodityDef { symbol: "LE=F", name: "Live Cattle", unit: "USc/lb" },
];

/// Mirrors `FOREX_CATALOG` in `src/lib/market-catalog.ts`.
const FOREX_CATALOG: &[ForexDef] = &[
    ForexDef { symbol: "XAUUSD=X", name: "Gold / US Dollar (spot)", base: "XAU", quote: "USD" },
    ForexDef { symbol: "EURUSD=X", name: "Euro / US Dollar", base: "EUR", quote: "USD" },
    ForexDef { symbol: "GBPUSD=X", name: "British Pound / US Dollar", base: "GBP", quote: "USD" },
    ForexDef { symbol: "USDJPY=X", name: "US Dollar / Japanese Yen", base: "USD", quote: "JPY" },
    ForexDef { symbol: "USDCHF=X", name: "US Dollar / Swiss Franc", base: "USD", quote: "CHF" },
    ForexDef { symbol: "AUDUSD=X", name: "Australian Dollar / US Dollar", base: "AUD", quote: "USD" },
    ForexDef { symbol: "USDCAD=X", name: "US Dollar / Canadian Dollar", base: "USD", quote: "CAD" },
    ForexDef { symbol: "NZDUSD=X", name: "New Zealand Dollar / US Dollar", base: "NZD", quote: "USD" },
    ForexDef { symbol: "USDCNY=X", name: "US Dollar / Chinese Yuan", base: "USD", quote: "CNY" },
    ForexDef { symbol: "USDINR=X", name: "US Dollar / Indian Rupee", base: "USD", quote: "INR" },
    ForexDef { symbol: "USDPKR=X", name: "US Dollar / Pakistani Rupee", base: "USD", quote: "PKR" },
    ForexDef { symbol: "USDTRY=X", name: "US Dollar / Turkish Lira", base: "USD", quote: "TRY" },
    ForexDef { symbol: "USDBRL=X", name: "US Dollar / Brazilian Real", base: "USD", quote: "BRL" },
    ForexDef { symbol: "USDMXN=X", name: "US Dollar / Mexican Peso", base: "USD", quote: "MXN" },
    ForexDef { symbol: "USDZAR=X", name: "US Dollar / South African Rand", base: "USD", quote: "ZAR" },
    ForexDef { symbol: "USDSGD=X", name: "US Dollar / Singapore Dollar", base: "USD", quote: "SGD" },
    ForexDef { symbol: "USDHKD=X", name: "US Dollar / Hong Kong Dollar", base: "USD", quote: "HKD" },
    ForexDef { symbol: "USDKRW=X", name: "US Dollar / South Korean Won", base: "USD", quote: "KRW" },
    ForexDef { symbol: "USDTHB=X", name: "US Dollar / Thai Baht", base: "USD", quote: "THB" },
    ForexDef { symbol: "USDIDR=X", name: "US Dollar / Indonesian Rupiah", base: "USD", quote: "IDR" },
    ForexDef { symbol: "USDVND=X", name: "US Dollar / Vietnamese Dong", base: "USD", quote: "VND" },
    ForexDef { symbol: "USDAED=X", name: "US Dollar / UAE Dirham", base: "USD", quote: "AED" },
    ForexDef { symbol: "USDSAR=X", name: "US Dollar / Saudi Riyal", base: "USD", quote: "SAR" },
    ForexDef { symbol: "USDEGP=X", name: "US Dollar / Egyptian Pound", base: "USD", quote: "EGP" },
    ForexDef { symbol: "USDNGN=X", name: "US Dollar / Nigerian Naira", base: "USD", quote: "NGN" },
    ForexDef { symbol: "USDRUB=X", name: "US Dollar / Russian Ruble", base: "USD", quote: "RUB" },
    ForexDef { symbol: "USDPLN=X", name: "US Dollar / Polish Zloty", base: "USD", quote: "PLN" },
    ForexDef { symbol: "USDSEK=X", name: "US Dollar / Swedish Krona", base: "USD", quote: "SEK" },
    ForexDef { symbol: "USDNOK=X", name: "US Dollar / Norwegian Krone", base: "USD", quote: "NOK" },
    ForexDef { symbol: "USDDKK=X", name: "US Dollar / Danish Krone", base: "USD", quote: "DKK" },
    ForexDef { symbol: "USDHUF=X", name: "US Dollar / Hungarian Forint", base: "USD", quote: "HUF" },
    ForexDef { symbol: "USDCZK=X", name: "US Dollar / Czech Koruna", base: "USD", quote: "CZK" },
    ForexDef { symbol: "USDILS=X", name: "US Dollar / Israeli Shekel", base: "USD", quote: "ILS" },
    ForexDef { symbol: "USDPHP=X", name: "US Dollar / Philippine Peso", base: "USD", quote: "PHP" },
    ForexDef { symbol: "USDMYR=X", name: "US Dollar / Malaysian Ringgit", base: "USD", quote: "MYR" },
];

/// Commodity catalog lookup by symbol (case-insensitive).
pub(crate) fn catalog_commodity(symbol: &str) -> Option<(&'static str, &'static str, &'static str)> {
    let key = symbol.trim().to_uppercase();
    COMMODITY_CATALOG
        .iter()
        .find(|c| c.symbol == key)
        .map(|c| (c.symbol, c.name, c.unit))
}

/// Forex catalog lookup by symbol (case-insensitive).
pub(crate) fn catalog_forex(symbol: &str) -> Option<(&'static str, &'static str)> {
    let key = symbol.trim().to_uppercase();
    FOREX_CATALOG
        .iter()
        .find(|f| f.symbol == key)
        .map(|f| (f.symbol, f.name))
}

/// Mirror `FOREX_CATALOG.find(pair => pair.symbol === upper || pair.symbol === upper+"=X")`.
pub(crate) fn forex_symbol_for_query(upper: &str) -> Option<&'static str> {
    let with_x = format!("{upper}=X");
    FOREX_CATALOG
        .iter()
        .find(|f| f.symbol == upper || f.symbol == with_x)
        .map(|f| f.symbol)
}

struct FeedCache {
    t: i64,
    data: Value,
}

fn forex_cache() -> &'static Mutex<Option<FeedCache>> {
    static C: OnceLock<Mutex<Option<FeedCache>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}
fn commodity_cache() -> &'static Mutex<Option<FeedCache>> {
    static C: OnceLock<Mutex<Option<FeedCache>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}
static FOREX_REBUILDING: AtomicBool = AtomicBool::new(false);
static COMMODITY_REBUILDING: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
struct MarketFeedsState {
    db: JddsDb,
}

pub fn build_market_feeds_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/forex", get(get_forex))
        .route("/api/commodities", get(get_commodities))
        .route("/api/symbols", axum::routing::post(post_symbols).delete(delete_symbols))
        .with_state(MarketFeedsState { db })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    format!(
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{:x}{:x}", (nanos & 0xffff_ffff_ffff) as u64, seq & 0xfff)
}

fn body_map(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/* ------------------------------------------------------------ payloads */

fn build_pairs_payload(payload: &Value) -> Value {
    let pairs: Vec<Value> = FOREX_CATALOG
        .iter()
        .map(|p| match quote_from_payload(payload, p.symbol, "US") {
            Some(q) => json!({
                "symbol": p.symbol,
                "name": p.name,
                "base": p.base,
                "quote": p.quote,
                "price": q.price,
                "changePct": q.change_pct,
                "found": true,
            }),
            None => json!({
                "symbol": p.symbol,
                "name": p.name,
                "base": p.base,
                "quote": p.quote,
                "price": 0,
                "changePct": 0,
                "found": false,
            }),
        })
        .collect();
    let any_found = pairs
        .iter()
        .any(|p| p.get("found").and_then(Value::as_bool) == Some(true));
    json!({
        "pairs": pairs,
        "source": if any_found { "yfinance" } else { "cache" },
    })
}

fn build_commodities_payload(payload: &Value) -> Value {
    let commodities: Vec<Value> = COMMODITY_CATALOG
        .iter()
        .map(|c| match quote_from_payload(payload, c.symbol, "US") {
            Some(q) => json!({
                "symbol": c.symbol,
                "name": c.name,
                "unit": c.unit,
                "price": q.price,
                "changePct": q.change_pct,
                "found": true,
            }),
            None => json!({
                "symbol": c.symbol,
                "name": c.name,
                "unit": c.unit,
                "price": 0,
                "changePct": 0,
                "found": false,
            }),
        })
        .collect();
    let any_found = commodities
        .iter()
        .any(|c| c.get("found").and_then(Value::as_bool) == Some(true));
    json!({
        "commodities": commodities,
        "source": if any_found { "yfinance" } else { "cache" },
    })
}

async fn build_forex() -> Result<Value, String> {
    let symbols: Vec<String> = FOREX_CATALOG.iter().map(|p| p.symbol.to_string()).collect();
    let payload = fetch_quotes(&symbols, "US").await?;
    Ok(build_pairs_payload(&payload))
}

async fn build_commodities() -> Result<Value, String> {
    let symbols: Vec<String> = COMMODITY_CATALOG.iter().map(|c| c.symbol.to_string()).collect();
    let payload = fetch_quotes(&symbols, "US").await?;
    Ok(build_commodities_payload(&payload))
}

fn is_good_forex(data: &Value) -> bool {
    data.get("pairs")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|p| p.get("found").and_then(Value::as_bool) == Some(true)))
        .unwrap_or(false)
}

fn is_good_commodities(data: &Value) -> bool {
    data.get("commodities")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|c| c.get("found").and_then(Value::as_bool) == Some(true)))
        .unwrap_or(false)
}

async fn load_persisted(db: &JddsDb, key: &str, good: fn(&Value) -> bool) -> Option<Value> {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(key)
        .fetch_optional(db.pool())
        .await
        .ok()??;
    let raw: String = row.get("value");
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    if good(&parsed) {
        Some(parsed)
    } else {
        None
    }
}

async fn persist(db: &JddsDb, key: &str, data: &Value) {
    let value = data.to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(db.pool())
    .await;
}

fn cached(cache: &Mutex<Option<FeedCache>>) -> Option<(i64, Value)> {
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|c| (c.t, c.data.clone()))
}

fn set_cached(cache: &Mutex<Option<FeedCache>>, data: Value) {
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(FeedCache {
        t: now_ms(),
        data,
    });
}

fn spawn_forex_rebuild(db: JddsDb) {
    if FOREX_REBUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        if let Ok(data) = build_forex().await {
            if is_good_forex(&data) {
                set_cached(forex_cache(), data.clone());
                persist(&db, FOREX_PERSIST_KEY, &data).await;
            }
        }
        FOREX_REBUILDING.store(false, Ordering::SeqCst);
    });
}

fn spawn_commodities_rebuild(db: JddsDb) {
    if COMMODITY_REBUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        if let Ok(data) = build_commodities().await {
            if is_good_commodities(&data) {
                set_cached(commodity_cache(), data.clone());
                persist(&db, COMMODITY_PERSIST_KEY, &data).await;
            }
        }
        COMMODITY_REBUILDING.store(false, Ordering::SeqCst);
    });
}

async fn get_forex(State(state): State<MarketFeedsState>) -> Response {
    let now = now_ms();
    if let Some((t, data)) = cached(forex_cache()) {
        if now - t < CACHE_TTL_MS {
            return Json(data).into_response();
        }
        spawn_forex_rebuild(state.db.clone());
        return Json(data).into_response();
    }
    if let Some(data) = load_persisted(&state.db, FOREX_PERSIST_KEY, is_good_forex).await {
        set_cached(forex_cache(), data.clone());
        spawn_forex_rebuild(state.db.clone());
        return Json(data).into_response();
    }
    match build_forex().await {
        Ok(data) => {
            set_cached(forex_cache(), data.clone());
            persist(&state.db, FOREX_PERSIST_KEY, &data).await;
            Json(data).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"pairs": [], "source": "error"})),
        )
            .into_response(),
    }
}

async fn get_commodities(State(state): State<MarketFeedsState>) -> Response {
    let now = now_ms();
    if let Some((t, data)) = cached(commodity_cache()) {
        if now - t < CACHE_TTL_MS {
            return Json(data).into_response();
        }
        spawn_commodities_rebuild(state.db.clone());
        return Json(data).into_response();
    }
    if let Some(data) = load_persisted(&state.db, COMMODITY_PERSIST_KEY, is_good_commodities).await {
        set_cached(commodity_cache(), data.clone());
        spawn_commodities_rebuild(state.db.clone());
        return Json(data).into_response();
    }
    match build_commodities().await {
        Ok(data) => {
            if is_good_commodities(&data) {
                set_cached(commodity_cache(), data.clone());
                persist(&state.db, COMMODITY_PERSIST_KEY, &data).await;
            }
            Json(data).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"commodities": [], "source": "error"})),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------- symbols */

fn market_id_map(raw: &str) -> String {
    let upper = raw.trim().to_uppercase();
    match upper.as_str() {
        "USA" => "US".into(),
        "CHINA" => "CN".into(),
        "TAIWAN" => "TW".into(),
        "" => "US".into(),
        other => other.to_string(),
    }
}

fn extract_symbols(body: &Map<String, Value>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = body.get("symbols").and_then(Value::as_array) {
        for item in arr {
            let s = item
                .as_str()
                .map(str::trim)
                .unwrap_or("")
                .to_uppercase();
            if !s.is_empty() {
                out.push(s);
            }
        }
    } else if let Some(single) = body.get("symbol") {
        for part in single.as_str().unwrap_or("").split(',') {
            let s = part.trim().to_uppercase();
            if !s.is_empty() {
                out.push(s);
            }
        }
    }
    out
}

async fn post_symbols(State(state): State<MarketFeedsState>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = body_map(&body);
    let market = market_id_map(body.get("market").and_then(Value::as_str).unwrap_or("US"));
    let raw_symbols = extract_symbols(&body);
    if raw_symbols.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "Enter a symbol"}))).into_response();
    }
    let payload = match fetch_quotes(&raw_symbols, &market).await {
        Ok(p) => p,
        Err(_) => {
            // TS fetchYahooBatchQuote catches bridge failures and reports every
            // symbol as failed rather than failing the request.
            Value::Null
        }
    };
    let now_iso = iso_from_ms(now_ms());
    let mut added = Vec::new();
    let mut failed = Vec::new();
    let pool = state.db.pool();
    for symbol in &raw_symbols {
        let Some(quote) = quote_from_payload(&payload, symbol, &market) else {
            failed.push(symbol.clone());
            continue;
        };
        let existing = sqlx::query(
            "SELECT id, name FROM Asset WHERE marketId = ?1 AND symbol = ?2 LIMIT 1",
        )
        .bind(&market)
        .bind(symbol)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
        let (asset_id, asset_name) = if let Some(row) = existing {
            let id: String = row.get("id");
            let name: String = row.get("name");
            let _ = sqlx::query("UPDATE Asset SET isActive = 1 WHERE id = ?1")
                .bind(&id)
                .execute(pool)
                .await;
            (id, name)
        } else {
            let id = new_id("cm");
            let inserted = sqlx::query(
                "INSERT INTO Asset (id, symbol, name, marketId, isActive, createdAt) VALUES (?1, ?2, ?3, ?4, 1, ?5)",
            )
            .bind(&id)
            .bind(symbol)
            .bind(symbol)
            .bind(&market)
            .bind(&now_iso)
            .execute(pool)
            .await;
            if inserted.is_err() {
                failed.push(symbol.clone());
                continue;
            }
            (id, symbol.clone())
        };
        let price_ok = sqlx::query(
            r#"INSERT INTO Price (assetId, price, changePct, volume, source, updatedAt)
               VALUES (?1, ?2, ?3, ?4, 'yfinance', ?5)
               ON CONFLICT(assetId) DO UPDATE SET
                 price = excluded.price,
                 changePct = excluded.changePct,
                 volume = COALESCE(excluded.volume, Price.volume),
                 source = 'yfinance',
                 updatedAt = excluded.updatedAt"#,
        )
        .bind(&asset_id)
        .bind(quote.price)
        .bind(quote.change_pct)
        .bind(quote.volume)
        .bind(&now_iso)
        .execute(pool)
        .await;
        if price_ok.is_err() {
            failed.push(symbol.clone());
            continue;
        }
        added.push(json!({
            "symbol": symbol,
            "name": asset_name,
            "price": quote.price,
            "changePct": quote.change_pct,
        }));
    }
    let total = added.len();
    Json(json!({
        "success": true,
        "market": market,
        "added": added,
        "failed": failed,
        "total": total,
    }))
    .into_response()
}

async fn delete_symbols(
    State(state): State<MarketFeedsState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = body_map(&body);
    let market = market_id_map(body.get("market").and_then(Value::as_str).unwrap_or("US"));
    let symbol = body
        .get("symbol")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_uppercase();
    if symbol.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "Missing symbol"}))).into_response();
    }
    let pool = state.db.pool();
    let ids: Vec<String> = sqlx::query("SELECT id FROM Asset WHERE marketId = ?1 AND symbol = ?2")
        .bind(&market)
        .bind(&symbol)
        .fetch_all(pool)
        .await
        .map(|rows| rows.iter().map(|r| r.get::<String, _>("id")).collect())
        .unwrap_or_default();
    for id in &ids {
        let _ = sqlx::query("DELETE FROM Price WHERE assetId = ?1")
            .bind(id)
            .execute(pool)
            .await;
        let _ = sqlx::query("DELETE FROM Asset WHERE id = ?1")
            .bind(id)
            .execute(pool)
            .await;
    }
    Json(json!({"success": true, "removed": symbol})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn maps_bridge_quotes_into_catalog_shapes() {
        let payload = json!({"quotes": {
            "EURUSD=X": {"price": 1.085, "changePct": -0.2},
            "GC=F": {"price": 2350.0, "changePct": 0.5}
        }});
        let forex = build_pairs_payload(&payload);
        let eur = forex["pairs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["symbol"] == "EURUSD=X")
            .unwrap();
        assert_eq!(eur["found"], true);
        assert_eq!(eur["price"], 1.085);
        assert_eq!(forex["source"], "yfinance");
        let gbp = forex["pairs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["symbol"] == "GBPUSD=X")
            .unwrap();
        assert_eq!(gbp["found"], false);
        assert_eq!(gbp["price"], 0);

        let commodities = build_commodities_payload(&payload);
        let gold = commodities["commodities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["symbol"] == "GC=F")
            .unwrap();
        assert_eq!(gold["found"], true);
        assert_eq!(gold["unit"], "USD/oz");
        assert_eq!(commodities["commodities"].as_array().unwrap().len(), COMMODITY_CATALOG.len());
    }

    #[tokio::test]
    async fn symbols_delete_removes_asset_and_price() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let path = std::env::temp_dir().join(format!(
            "be-market-feeds-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, isActive INTEGER, createdAt TEXT)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, volume REAL, source TEXT, updatedAt TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO Asset VALUES ('a1','TSLA','TSLA','US',1,'2026-01-01T00:00:00.000Z')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Price VALUES ('a1',250.0,1.5,NULL,'yfinance','2026-01-01T00:00:00.000Z')")
            .execute(db.pool())
            .await
            .unwrap();
        let app = build_market_feeds_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let empty: reqwest::Response = client
            .post(format!("{base}/api/symbols"))
            .json(&json!({"market": "US", "symbols": []}))
            .send()
            .await
            .unwrap();
        assert_eq!(empty.status(), StatusCode::BAD_REQUEST);

        let removed: Value = client
            .delete(format!("{base}/api/symbols"))
            .json(&json!({"market": "US", "symbol": "tsla"}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(removed["success"], true);
        assert_eq!(removed["removed"], "TSLA");
        let assets: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM Asset")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(assets, 0);
        let prices: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM Price")
            .fetch_one(db.pool())
            .await
            .unwrap();
        assert_eq!(prices, 0);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
