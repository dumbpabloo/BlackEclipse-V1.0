//! Native `GET /api/global-overview` — top stocks for every priced enabled
//! market in JDDS, with each market's own cached headline index. Mirrors the
//! former Next route + `heatmapMeta`/`MARKET_CURRENCY` metadata.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

const TOP_PER_MARKET: i64 = 10;
const CACHE_TTL: Duration = Duration::from_secs(5 * 60);

const GENERIC_INDEXES: [&str; 6] = ["^GSPC", "^IXIC", "^DJI", "^RUT", "BTC-USD", "GC=F"];

/// Mirrors `HEATMAP_MARKETS[].country` (falling back to the market id).
pub(crate) fn heatmap_country(market_id: &str) -> &str {
    match market_id {
        "US" => "United States",
        "CRYPTO" => "Global Crypto",
        "FOREX" => "Forex",
        "COMMODITIES" => "Commodities",
        "IN" => "India",
        "CN" => "China",
        "TW" => "Taiwan",
        "HK" => "Hong Kong",
        "JP" => "Japan",
        "KR" => "South Korea",
        "SG" => "Singapore",
        "MY" => "Malaysia",
        "AU" => "Australia",
        "UK" => "United Kingdom",
        "DE" => "Germany",
        "FR" => "France",
        "NL" => "Netherlands",
        "CA" => "Canada",
        "BR" => "Brazil",
        "MX" => "Mexico",
        "SA" => "Saudi Arabia",
        "AE" => "United Arab Emirates",
        "ZA" => "South Africa",
        "EG" => "Egypt",
        "NG" => "Nigeria",
        "RU" => "Russia",
        "TR" => "Turkey",
        "ID" => "Indonesia",
        "TH" => "Thailand",
        "VN" => "Vietnam",
        "PK" => "Pakistan",
        other => other,
    }
}

/// Mirrors `toMarketId` for the already-uppercased query value used by routes.
pub(crate) fn to_market_id(raw: &str) -> String {
    let key = raw.trim();
    match key {
        "USA" => "US".to_string(),
        _ => key.to_string(),
    }
}

#[derive(Clone)]
struct GlobalOverviewState {
    db: JddsDb,
}

pub fn build_global_overview_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/global-overview", get(get_overview))
        .with_state(GlobalOverviewState { db })
}

fn market_display_name(market_id: &str) -> &str {
    match market_id {
        "US" => "United States",
        "CRYPTO" => "Global Crypto",
        "PK" => "Pakistan",
        "IN" => "India",
        "CN" => "China",
        "TW" => "Taiwan",
        "HK" => "Hong Kong",
        "JP" => "Japan",
        "KR" => "South Korea",
        "SG" => "Singapore",
        "MY" => "Malaysia",
        "AU" => "Australia",
        "UK" => "United Kingdom",
        "DE" => "Germany",
        "FR" => "France",
        "NL" => "Netherlands",
        "CA" => "Canada",
        "BR" => "Brazil",
        "MX" => "Mexico",
        "SA" => "Saudi Arabia",
        "AE" => "United Arab Emirates",
        "ZA" => "South Africa",
        "EG" => "Egypt",
        "NG" => "Nigeria",
        "RU" => "Russia",
        "TR" => "Turkey",
        "ID" => "Indonesia",
        "TH" => "Thailand",
        "VN" => "Vietnam",
        "CH" => "Switzerland",
        "KW" => "Kuwait",
        "QA" => "Qatar",
        "FOREX" => "Forex",
        "COMMODITIES" => "Commodities",
        other => other,
    }
}

pub(crate) fn market_currency(market_id: &str) -> &str {
    match market_id {
        "US" | "CRYPTO" => "$",
        "PK" => "PKR",
        "IN" => "INR",
        "CN" => "CNY",
        "TW" => "TWD",
        "HK" => "HKD",
        "JP" => "JPY",
        "KR" => "KRW",
        "SG" => "SGD",
        "MY" => "MYR",
        "AU" => "AUD",
        "UK" => "GBP",
        "DE" | "FR" | "NL" => "EUR",
        "CA" => "CAD",
        "BR" => "BRL",
        "MX" => "MXN",
        "SA" => "SAR",
        "AE" => "AED",
        "ZA" => "ZAR",
        "EG" => "EGP",
        "NG" => "NGN",
        "RU" => "RUB",
        "TR" => "TRY",
        "ID" => "IDR",
        "TH" => "THB",
        "VN" => "VND",
        _ => "$",
    }
}

/// Mirrors `heatmapMeta`: returns `(index label, optional Yahoo head-index symbol)`.
pub(crate) fn heatmap_meta(market_id: &str) -> (&str, Option<&str>) {
    match market_id {
        "US" => ("S&P 500", Some("^GSPC")),
        "CRYPTO" => ("Top Assets", None),
        "FOREX" => ("Major Pairs", None),
        "COMMODITIES" => ("Futures", None),
        "IN" => ("Nifty 50", Some("^NSEI")),
        "CN" => ("Shanghai Composite", Some("000001.SS")),
        "TW" => ("TAIEX Weighted", Some("^TWII")),
        "HK" => ("Hang Seng", Some("^HSI")),
        "JP" => ("Nikkei 225", Some("^N225")),
        "KR" => ("KOSPI", Some("^KS11")),
        "SG" => ("Straits Times", Some("^STI")),
        "MY" => ("FTSE Bursa KLCI", Some("^KLSE")),
        "AU" => ("S&P/ASX 200", Some("^AXJO")),
        "UK" => ("FTSE 100", Some("^FTSE")),
        "DE" => ("DAX", Some("^GDAXI")),
        "FR" => ("CAC 40", Some("^FCHI")),
        "NL" => ("AEX", Some("^AEX")),
        "CA" => ("S&P/TSX Composite", Some("^GSPTSE")),
        "BR" => ("Ibovespa", Some("^BVSP")),
        "MX" => ("IPC Mexico", Some("^MXX")),
        "SA" => ("Tadawul All Share", Some("^TASI.SR")),
        "AE" => ("DFM General", Some("^DFMGI")),
        "ZA" => ("JSE All Share", Some("^JALSH")),
        "EG" => ("EGX 30", Some("^EGX30")),
        "NG" => ("NGX All Share", Some("^NGXALLSH")),
        "RU" => ("MOEX Russia", Some("^IMOEX.ME")),
        "TR" => ("BIST 100", Some("^XU100")),
        "ID" => ("Jakarta Composite", Some("^JKSE")),
        "TH" => ("SET Index", Some("^SET.BK")),
        "VN" => ("VN Index", Some("^VNINDEX")),
        "PK" => ("KSE 100", Some("^KSE100")),
        other => (other, None),
    }
}

#[derive(Clone)]
struct IndexRow {
    symbol: String,
    name: String,
    price: f64,
    change_pct: f64,
}

async fn build_overview(db: &JddsDb) -> Result<Value, String> {
    let pool = db.pool();
    let market_rows = sqlx::query(
        "SELECT id, country, exchange, isCrypto FROM Market WHERE enabled = 1 ORDER BY country ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut markets = Vec::new();
    for row in market_rows {
        let is_crypto: i64 = row.get("isCrypto");
        markets.push((
            row.get::<String, _>("id"),
            row.get::<String, _>("country"),
            row.get::<String, _>("exchange"),
            is_crypto != 0,
        ));
    }

    let enabled: HashSet<String> = markets.iter().map(|(id, _, _, _)| id.clone()).collect();
    let index_rows = sqlx::query(
        "SELECT marketId, symbol, name, price, changePct FROM IndexQuote WHERE price > 0",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut indexes_by_market: HashMap<String, Vec<IndexRow>> = HashMap::new();
    for row in index_rows {
        let market_id: String = row.get("marketId");
        if !enabled.contains(&market_id) {
            continue;
        }
        indexes_by_market
            .entry(market_id)
            .or_default()
            .push(IndexRow {
                symbol: row.get("symbol"),
                name: row.get("name"),
                price: row.get("price"),
                change_pct: row.get("changePct"),
            });
    }

    let mut groups: Vec<Value> = Vec::new();
    for (id, country, exchange, is_crypto) in markets {
        let (index_name, index_symbol) = heatmap_meta(&id);
        let mut headline: Option<Value> = None;
        if let Some(list) = indexes_by_market.get(&id) {
            let wanted = index_symbol.map(|s| s.to_uppercase());
            let pick = wanted
                .as_ref()
                .and_then(|w| {
                    list.iter()
                        .find(|r| r.symbol.to_uppercase() == *w)
                })
                .or_else(|| {
                    list.iter().find(|r| {
                        r.symbol.starts_with('^')
                            && !GENERIC_INDEXES.iter().any(|g| *g == r.symbol)
                    })
                });
            if let Some(pick) = pick {
                if pick.price > 0.0 {
                    headline = Some(json!({
                        "symbol": pick.symbol,
                        "name": pick.name,
                        "price": pick.price,
                        "changePct": pick.change_pct,
                    }));
                }
            }
        }

        let sql = if is_crypto {
            "SELECT a.symbol, a.name, p.price, p.changePct, p.marketCap \
             FROM Asset a JOIN Price p ON p.assetId = a.id \
             WHERE a.marketId = ?1 AND a.isActive = 1 \
             ORDER BY (p.rank IS NULL) ASC, p.rank ASC LIMIT ?2"
        } else {
            "SELECT a.symbol, a.name, p.price, p.changePct, p.marketCap \
             FROM Asset a JOIN Price p ON p.assetId = a.id \
             WHERE a.marketId = ?1 AND a.isActive = 1 \
             ORDER BY (p.marketCap IS NULL) ASC, p.marketCap DESC LIMIT ?2"
        };
        let rows = sqlx::query(sql)
            .bind(&id)
            .bind(TOP_PER_MARKET)
            .fetch_all(pool)
            .await
            .map_err(|e| e.to_string())?;
        let mut stocks = Vec::new();
        for row in rows {
            let price: f64 = row.get("price");
            if !(price > 0.0) {
                continue;
            }
            let change_pct: f64 = row.get("changePct");
            let market_cap: Option<f64> = row.get("marketCap");
            stocks.push(json!({
                "symbol": row.get::<String, _>("symbol"),
                "name": row.get::<String, _>("name"),
                "price": price,
                "changePct": change_pct,
                "marketCap": market_cap,
            }));
        }
        if stocks.is_empty() && headline.is_none() {
            continue;
        }
        groups.push(json!({
            "id": id,
            "country": country,
            "name": market_display_name(&id),
            "exchange": exchange,
            "isCrypto": is_crypto,
            "currency": market_currency(&id),
            "indexName": index_name,
            "index": headline.unwrap_or(Value::Null),
            "stocks": stocks,
        }));
    }
    Ok(json!({ "groups": groups }))
}

struct CacheEntry {
    at: Instant,
    data: Value,
}

fn cache() -> &'static Mutex<Option<CacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

static REBUILDING: AtomicBool = AtomicBool::new(false);

fn cached() -> Option<Value> {
    let guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.as_ref().map(|entry| entry.data.clone())
}

fn cache_age() -> Option<Duration> {
    let guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.as_ref().map(|entry| entry.at.elapsed())
}

fn store(data: Value) {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(CacheEntry {
        at: Instant::now(),
        data,
    });
}

fn start_background_rebuild(db: JddsDb) {
    if REBUILDING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        match build_overview(&db).await {
            Ok(data) => store(data),
            Err(err) => tracing::error!(error = %err, "global-overview background rebuild failed"),
        }
        REBUILDING.store(false, Ordering::SeqCst);
    });
}

/// Pre-hydrate the in-memory global-overview cache from JDdS on boot.
pub async fn warm_overview_from_db(db: &JddsDb) {
    if cached().is_some() {
        return;
    }
    if let Ok(data) = build_overview(db).await {
        store(data);
    }
}

async fn get_overview(State(state): State<GlobalOverviewState>) -> Response {
    if let Some(data) = cached() {
        if let Some(age) = cache_age() {
            if age < CACHE_TTL {
                return Json(data).into_response();
            }
        }
        start_background_rebuild(state.db.clone());
        return Json(data).into_response();
    }
    match build_overview(&state.db).await {
        Ok(data) => {
            store(data.clone());
            Json(data).into_response()
        }
        Err(err) => {
            tracing::error!(error = %err, "global-overview GET failed");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"groups": []}))).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-global-overview-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE Market (id TEXT PRIMARY KEY, country TEXT UNIQUE, exchange TEXT, isCrypto INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, isActive INTEGER DEFAULT 1)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, marketCap REAL, rank REAL)",
            "CREATE TABLE IndexQuote (id TEXT PRIMARY KEY, marketId TEXT, symbol TEXT, name TEXT, price REAL, changePct REAL)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn builds_groups_with_ordering_indices_and_skips_empty_markets() {
        let (db, path) = setup_db().await;
        let pool = db.pool();
        for sql in [
            "INSERT INTO Market VALUES ('US','United States','NYSE',0,1)",
            "INSERT INTO Market VALUES ('PK','Pakistan','PSX',0,1)",
            "INSERT INTO Market VALUES ('CRYPTO','Global Crypto','CRYPTO',1,1)",
            "INSERT INTO Market VALUES ('OFF','Off','X',0,0)",
            // US: two priced assets (marketCap gating order), one inactive, one zero price.
            "INSERT INTO Asset VALUES ('a1','AAA','Alpha','US',1)",
            "INSERT INTO Asset VALUES ('a2','BBB','Beta','US',1)",
            "INSERT INTO Asset VALUES ('a3','CCC','Gamma','US',1)",
            "INSERT INTO Asset VALUES ('a4','DDD','Delta','US',1)",
            "INSERT INTO Asset VALUES ('off','ZZZ','Off','OFF',1)",
            "INSERT INTO Price VALUES ('a1',10.0,1.5,100.0,NULL)",
            "INSERT INTO Price VALUES ('a2',20.0,-2.0,500.0,NULL)",
            "INSERT INTO Price VALUES ('a3',0.0,0.0,9999.0,NULL)",
            "INSERT INTO Price VALUES ('a4',5.0,0.5,NULL,NULL)",
            "INSERT INTO Price VALUES ('off',9.0,9.0,9.0,NULL)",
            // PK has no wanted index and no assets -> only a fallback index row makes it appear.
            "INSERT INTO IndexQuote VALUES ('i1','US','^IXIC','Nasdaq',20000.0,0.5)",
            "INSERT INTO IndexQuote VALUES ('i2','US','^GSPC','S&P 500',6000.0,0.25)",
            "INSERT INTO IndexQuote VALUES ('i3','PK','^FALLBACK','Fallback Index',123.0,1.0)",
            "INSERT INTO IndexQuote VALUES ('i4','PK','ABC','Not an index',5.0,0.0)",
            // Crypto ordered by rank asc nulls last.
            "INSERT INTO Asset VALUES ('c1','C1','Coin One','CRYPTO',1)",
            "INSERT INTO Asset VALUES ('c2','C2','Coin Two','CRYPTO',1)",
            "INSERT INTO Asset VALUES ('c3','C3','Coin Three','CRYPTO',1)",
            "INSERT INTO Price VALUES ('c1',1.0,1.0,NULL,10.0)",
            "INSERT INTO Price VALUES ('c2',2.0,2.0,NULL,2.0)",
            "INSERT INTO Price VALUES ('c3',3.0,3.0,NULL,NULL)",
        ] {
            sqlx::query(sql).execute(pool).await.unwrap();
        }

        let data = build_overview(&db).await.unwrap();
        let groups = data["groups"].as_array().unwrap();
        // OFF is excluded, PK appears via fallback index.
        assert_eq!(groups.len(), 3);
        let us = groups.iter().find(|g| g["id"] == "US").unwrap();
        assert_eq!(us["name"], "United States");
        assert_eq!(us["currency"], "$");
        assert_eq!(us["indexName"], "S&P 500");
        assert_eq!(us["index"]["symbol"], "^GSPC");
        assert_eq!(us["index"]["price"], 6000.0);
        let us_symbols: Vec<&str> = us["stocks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["symbol"].as_str().unwrap())
            .collect();
        // BBB (500) then AAA (100) then DDD (null); CCC price 0 filtered out.
        assert_eq!(us_symbols, vec!["BBB", "AAA", "DDD"]);
        assert!(us["stocks"][2]["marketCap"].is_null());

        let pk = groups.iter().find(|g| g["id"] == "PK").unwrap();
        assert_eq!(pk["indexName"], "KSE 100");
        assert_eq!(pk["index"]["symbol"], "^FALLBACK");
        assert_eq!(pk["stocks"], json!([]));

        let crypto = groups.iter().find(|g| g["id"] == "CRYPTO").unwrap();
        assert_eq!(crypto["isCrypto"], true);
        let c_symbols: Vec<&str> = crypto["stocks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["symbol"].as_str().unwrap())
            .collect();
        assert_eq!(c_symbols, vec!["C2", "C1", "C3"]);

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn metadata_matches_heatmap_contract() {
        assert_eq!(heatmap_meta("IN"), ("Nifty 50", Some("^NSEI")));
        assert_eq!(heatmap_meta("CRYPTO"), ("Top Assets", None));
        assert_eq!(heatmap_meta("ZZ"), ("ZZ", None));
        assert_eq!(market_display_name("UK"), "United Kingdom");
        assert_eq!(market_display_name("CH"), "Switzerland");
        assert_eq!(market_currency("PK"), "PKR");
        assert_eq!(market_currency("CH"), "$");
    }
}
