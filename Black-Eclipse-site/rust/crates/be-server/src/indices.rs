//! Native `GET /api/indices` — live index quotes (Yahoo bridge) cached in the
//! JDDS `IndexQuote` table, plus sector performance and market shifters with
//! the same SWR memory/persisted cache and explicit zero-price simulated
//! fallback as `src/app/api/indices/route.ts`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

use crate::global_overview::{market_currency, to_market_id};
use crate::journal_trades::{iso_from_ms, new_id, now_ms};
use crate::yahoo_bridge::fetch_quotes;

const CACHE_TTL_MS: i64 = 2 * 60 * 1000;
const PERSIST_PREFIX: &str = "api_cache:indices:";

#[derive(Clone)]
struct IndicesState {
    db: JddsDb,
}

pub fn build_indices_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/indices", get(get_indices))
        .with_state(IndicesState { db })
}

fn seed() -> &'static Value {
    static SEED: OnceLock<Value> = OnceLock::new();
    SEED.get_or_init(|| {
        serde_json::from_str(include_str!("indices_seed.json")).unwrap_or_else(|_| json!({}))
    })
}

fn universe_for(market: &str) -> Vec<(String, String)> {
    let entry = seed()
        .get("universe")
        .and_then(|u| u.get(market))
        .or_else(|| seed().get("universe").and_then(|u| u.get("US")));
    entry
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    Some((
                        item.get("symbol")?.as_str()?.to_string(),
                        item.get("name")?.as_str()?.to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn simulated_for(market: &str) -> Value {
    let key = if market == "CRYPTO" { "CRYPTO" } else { "US" };
    seed()
        .get("simulated")
        .and_then(|s| s.get(key))
        .cloned()
        .unwrap_or_else(|| json!({"indices": [], "sectors": [], "shifters": {"gainers": [], "losers": []}}))
}

fn sparkline(price: f64) -> Vec<f64> {
    if !(price > 0.0) {
        return vec![0.0, 0.0, 0.0, 0.0, 0.0];
    }
    let start = price * 0.995;
    (1..=5)
        .map(|i| {
            let v = start + (price - start) * (i as f64) / 5.0;
            (v * 100.0).round() / 100.0
        })
        .collect()
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/* ------------------------------------------------------------ cache */

fn memory_cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn rebuilding() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

fn get_cached(market: &str) -> Option<(i64, Value)> {
    memory_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(market)
        .cloned()
}

fn set_cached(market: &str, data: Value) {
    let mut guard = memory_cache().lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= 128 && !guard.contains_key(market) {
        guard.clear();
    }
    guard.insert(market.to_string(), (now_ms(), data));
}

async fn load_persisted_payload(db: &JddsDb, market: &str) -> Option<Value> {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(format!("{PERSIST_PREFIX}{market}"))
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten()?;
    let raw: Option<String> = row.get("value");
    let raw = raw?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let indices = parsed.get("indices")?.as_array()?;
    if indices
        .iter()
        .any(|i| i.get("price").and_then(Value::as_f64).unwrap_or(0.0) > 0.0)
    {
        Some(parsed)
    } else {
        None
    }
}

async fn persist_payload(db: &JddsDb, market: &str, data: &Value) {
    let value = data.to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(format!("{PERSIST_PREFIX}{market}"))
    .bind(value)
    .execute(db.pool())
    .await;
}

fn schedule_rebuild(db: JddsDb, market: String) {
    {
        let mut set = rebuilding().lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(market.clone()) {
            return;
        }
    }
    tokio::spawn(async move {
        match build_indices_payload(&db, &market).await {
            Ok(data) => {
                set_cached(&market, data.clone());
                persist_payload(&db, &market, &data).await;
            }
            Err(err) => tracing::error!(error = %err, market = %market, "indices background rebuild failed"),
        }
        rebuilding()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&market);
    });
}

/* ------------------------------------------------------------ payloads */

fn fallback_payload(market: &str, simulated: bool) -> Value {
    let fallback = simulated_for(market);
    let total = universe_for(market).len();
    if simulated {
        json!({
            "market": market,
            "indices": fallback["indices"],
            "sectors": fallback["sectors"],
            "shifters": fallback["shifters"],
            "live": 0,
            "total": total,
            "source": "fallback",
            "simulated": true,
        })
    } else {
        json!({
            "market": market,
            "indices": fallback["indices"],
            "sectors": fallback["sectors"],
            "shifters": fallback["shifters"],
            "live": 0,
            "total": total,
            "source": "cache",
        })
    }
}

fn payload_from_cache(market: &str, rows: &[(String, String, f64, f64, f64)]) -> Value {
    let currency = market_currency(market);
    let indices: Vec<Value> = rows
        .iter()
        .filter(|(_, _, price, _, _)| *price > 0.0)
        .map(|(symbol, name, price, change, change_pct)| {
            json!({
                "name": name,
                "symbol": symbol,
                "price": price,
                "change": change,
                "changePercent": change_pct,
                "sparkline": sparkline(*price),
                "currency": currency,
            })
        })
        .collect();
    let total = rows.len();
    let live = indices.len();
    json!({
        "market": market,
        "indices": indices,
        "sectors": [],
        "shifters": {"gainers": [], "losers": []},
        "live": live,
        "total": total,
        "source": "cache",
    })
}

#[derive(Clone)]
struct CachedQuote {
    symbol: String,
    name: String,
    price: f64,
    change: f64,
    change_pct: f64,
}

async fn upsert_index_quote(
    pool: &sqlx::SqlitePool,
    market: &str,
    symbol: &str,
    name: &str,
    price: f64,
    change: f64,
    change_pct: f64,
) {
    let existing = sqlx::query(
        "SELECT id FROM IndexQuote WHERE marketId = ?1 AND symbol = ?2 LIMIT 1",
    )
    .bind(market)
    .bind(symbol)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let now = iso_from_ms(now_ms());
    if let Some(row) = existing {
        let id: String = row.get("id");
        let _ = sqlx::query(
            "UPDATE IndexQuote SET price = ?1, change = ?2, changePct = ?3, updatedAt = ?4 WHERE id = ?5",
        )
        .bind(price)
        .bind(change)
        .bind(change_pct)
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await;
    } else {
        let _ = sqlx::query(
            "INSERT INTO IndexQuote (id, marketId, symbol, name, price, change, changePct, updatedAt) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .bind(new_id("idx"))
        .bind(market)
        .bind(symbol)
        .bind(name)
        .bind(price)
        .bind(change)
        .bind(change_pct)
        .bind(&now)
        .execute(pool)
        .await;
    }
}

async fn build_indices_payload(db: &JddsDb, market: &str) -> Result<Value, String> {
    let pool = db.pool();
    let universe = universe_for(market);
    let currency = market_currency(market);

    let cached_rows = sqlx::query(
        "SELECT symbol, name, price, change, changePct FROM IndexQuote WHERE marketId = ?1",
    )
    .bind(market)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut cached_by_symbol: HashMap<String, CachedQuote> = HashMap::new();
    for row in cached_rows {
        let symbol: String = row.get("symbol");
        cached_by_symbol.insert(
            symbol.clone(),
            CachedQuote {
                symbol,
                name: row.get("name"),
                price: row.get("price"),
                change: row.get("change"),
                change_pct: row.get("changePct"),
            },
        );
    }

    let symbols: Vec<String> = universe.iter().map(|(s, _)| s.clone()).collect();
    if !symbols.is_empty() {
        if let Ok(payload) = fetch_quotes(&symbols, "US").await {
            if let Some(quotes) = payload.get("quotes").and_then(Value::as_object) {
                for (symbol, name) in &universe {
                    let q = quotes
                        .get(symbol)
                        .or_else(|| quotes.get(&symbol.to_uppercase()));
                    let Some(q) = q else {
                        continue;
                    };
                    let price = q.get("price").and_then(Value::as_f64).unwrap_or(0.0);
                    if !(price > 0.0) || !price.is_finite() {
                        continue;
                    }
                    let change_pct = q
                        .get("changePct")
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.0);
                    let prev_close = if change_pct != 0.0 {
                        price / (1.0 + change_pct / 100.0)
                    } else {
                        price
                    };
                    let change = round2(price - prev_close);
                    upsert_index_quote(
                        pool,
                        market,
                        symbol,
                        name,
                        price,
                        change,
                        change_pct,
                    )
                    .await;
                    cached_by_symbol.insert(
                        symbol.clone(),
                        CachedQuote {
                            symbol: symbol.clone(),
                            name: name.clone(),
                            price,
                            change,
                            change_pct,
                        },
                    );
                }
            }
        }
    }

    let mut live = 0usize;
    let mut indices: Vec<Value> = Vec::new();
    for (symbol, name) in &universe {
        let c = cached_by_symbol.get(symbol);
        if c.is_some() {
            live += 1;
        }
        let price = c.map(|q| q.price).unwrap_or(0.0);
        if !(price > 0.0) {
            continue;
        }
        indices.push(json!({
            "name": c.and_then(|q| (!q.name.is_empty()).then(|| q.name.clone())).unwrap_or_else(|| name.clone()),
            "symbol": c.map(|q| q.symbol.clone()).unwrap_or_else(|| symbol.clone()),
            "price": price,
            "change": c.map(|q| q.change).unwrap_or(0.0),
            "changePercent": c.map(|q| q.change_pct).unwrap_or(0.0),
            "sparkline": sparkline(price),
            "currency": currency,
        }));
    }

    if indices.is_empty() && market != "US" {
        let rows = sqlx::query(
            "SELECT a.symbol, a.name, p.price, p.changePct \
             FROM Asset a JOIN Price p ON p.assetId = a.id \
             WHERE a.marketId = ?1 AND a.isActive = 1 \
             ORDER BY (p.marketCap IS NULL) ASC, p.marketCap DESC, \
                      (p.volume IS NULL) ASC, p.volume DESC LIMIT 6",
        )
        .bind(market)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
        for row in rows {
            let price: f64 = row.get("price");
            if !(price > 0.0) {
                continue;
            }
            let change_pct: f64 = row.get("changePct");
            let denom = 1.0 + change_pct / 100.0;
            let change = if denom != 0.0 {
                round2(price - price / denom)
            } else {
                0.0
            };
            indices.push(json!({
                "name": row.get::<String, _>("name"),
                "symbol": row.get::<String, _>("symbol"),
                "price": price,
                "change": change,
                "changePercent": change_pct,
                "sparkline": sparkline(price),
                "currency": currency,
            }));
        }
    }

    // Sector performance
    let rows = sqlx::query(
        "SELECT a.sector, p.changePct FROM Asset a JOIN Price p ON p.assetId = a.id \
         WHERE a.marketId = ?1 AND a.isActive = 1 AND a.sector IS NOT NULL LIMIT 2000",
    )
    .bind(market)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut by_sector: Vec<(String, f64, usize)> = Vec::new();
    for row in rows {
        let sector: Option<String> = row.get("sector");
        let Some(sector) = sector.filter(|s| !s.is_empty()) else {
            continue;
        };
        let change_pct: f64 = row.get("changePct");
        if let Some(entry) = by_sector.iter_mut().find(|(name, _, _)| name == &sector) {
            entry.1 += change_pct;
            entry.2 += 1;
        } else {
            by_sector.push((sector, change_pct, 1));
        }
    }
    let min_count = if market != "CRYPTO" { 5 } else { 3 };
    let limit = if market != "CRYPTO" { 11 } else { 6 };
    let mut sectors: Vec<(String, f64)> = by_sector
        .into_iter()
        .filter(|(_, _, count)| *count >= min_count)
        .map(|(name, sum, count)| (name, round2(sum / count as f64)))
        .collect();
    sectors.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    sectors.truncate(limit);
    let sectors_json: Value = if sectors.is_empty() {
        simulated_for(market)["sectors"].clone()
    } else {
        json!(sectors
            .iter()
            .map(|(name, change)| json!({"name": name, "change": change}))
            .collect::<Vec<_>>())
    };

    // Shifters
    let priced_rows = sqlx::query(
        "SELECT a.symbol, a.name, p.price, p.changePct FROM Asset a JOIN Price p ON p.assetId = a.id \
         WHERE a.marketId = ?1 AND a.isActive = 1 ORDER BY p.changePct DESC LIMIT 6",
    )
    .bind(market)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let loser_rows = sqlx::query(
        "SELECT a.symbol, a.name, p.price, p.changePct FROM Asset a JOIN Price p ON p.assetId = a.id \
         WHERE a.marketId = ?1 AND a.isActive = 1 ORDER BY p.changePct ASC LIMIT 6",
    )
    .bind(market)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let to_shifter = |row: &sqlx::sqlite::SqliteRow| -> Value {
        json!({
            "symbol": row.get::<String, _>("symbol"),
            "name": row.get::<String, _>("name"),
            "price": row.get::<f64, _>("price"),
            "changePercent": row.get::<f64, _>("changePct"),
        })
    };
    let mut gainers: Vec<Value> = priced_rows
        .iter()
        .map(to_shifter)
        .filter(|s| s["changePercent"].as_f64().unwrap_or(0.0) > 0.0)
        .take(3)
        .collect();
    let mut losers: Vec<Value> = loser_rows
        .iter()
        .map(to_shifter)
        .filter(|s| s["changePercent"].as_f64().unwrap_or(0.0) < 0.0)
        .take(3)
        .collect();
    if gainers.is_empty() || losers.is_empty() {
        let fallback = simulated_for(market);
        if gainers.is_empty() {
            gainers = fallback["shifters"]["gainers"]
                .as_array()
                .cloned()
                .unwrap_or_default();
        }
        if losers.is_empty() {
            losers = fallback["shifters"]["losers"]
                .as_array()
                .cloned()
                .unwrap_or_default();
        }
    }
    let shifters = json!({"gainers": gainers, "losers": losers});

    Ok(json!({
        "market": market,
        "indices": indices,
        "sectors": sectors_json,
        "shifters": shifters,
        "live": live,
        "total": universe.len(),
        "source": if live > 0 { "yfinance" } else { "cache" },
    }))
}

async fn get_indices(
    State(state): State<IndicesState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let raw_market = params
        .get("market")
        .filter(|m| !m.is_empty())
        .cloned()
        .unwrap_or_else(|| "US".to_string())
        .to_uppercase();
    let market = to_market_id(&raw_market);
    if let Some((at, data)) = get_cached(&market) {
        if now_ms() - at < CACHE_TTL_MS {
            return Json(data).into_response();
        }
        schedule_rebuild(state.db.clone(), market.clone());
        return Json(data).into_response();
    }
    if let Some(persisted_full) = load_persisted_payload(&state.db, &market).await {
        set_cached(&market, persisted_full.clone());
        schedule_rebuild(state.db.clone(), market.clone());
        return Json(persisted_full).into_response();
    }
    let persisted = sqlx::query(
        "SELECT symbol, name, price, change, changePct FROM IndexQuote WHERE marketId = ?1",
    )
    .bind(&market)
    .fetch_all(state.db.pool())
    .await;
    if let Ok(rows) = persisted {
        let mut usable: Vec<(String, String, f64, f64, f64)> = Vec::new();
        for row in rows {
            let price: f64 = row.get("price");
            if price > 0.0 {
                usable.push((
                    row.get("symbol"),
                    row.get("name"),
                    price,
                    row.get("change"),
                    row.get("changePct"),
                ));
            }
        }
        if !usable.is_empty() {
            let data = payload_from_cache(&market, &usable);
            set_cached(&market, data.clone());
            schedule_rebuild(state.db.clone(), market.clone());
            return Json(data).into_response();
        }
    }
    match build_indices_payload(&state.db, &market).await {
        Ok(data) => {
            set_cached(&market, data.clone());
            persist_payload(&state.db, &market, &data).await;
            Json(data).into_response()
        }
        Err(err) => {
            tracing::error!(error = %err, market = %market, "indices GET failed");
            Json(fallback_payload(&market, true)).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_and_pure_payload_helpers_match_contract() {
        assert_eq!(universe_for("US").len(), 6);
        assert_eq!(universe_for("PK").len(), 0);
        assert_eq!(universe_for("UNKNOWN").len(), 6);
        assert_eq!(simulated_for("CRYPTO")["sectors"].as_array().unwrap().len(), 6);
        assert_eq!(simulated_for("PK")["sectors"].as_array().unwrap().len(), 11);

        assert_eq!(sparkline(0.0), vec![0.0; 5]);
        let line = sparkline(100.0);
        assert_eq!(line.len(), 5);
        assert_eq!(line[0], 99.6);
        assert_eq!(line[4], 100.0);

        let data = payload_from_cache(
            "US",
            &[
                ("^GSPC".into(), "S&P 500".into(), 6000.0, 12.5, 0.2),
                ("^IXIC".into(), "Nasdaq".into(), 0.0, 0.0, 0.0),
            ],
        );
        assert_eq!(data["market"], "US");
        assert_eq!(data["live"], 1);
        assert_eq!(data["total"], 2);
        assert_eq!(data["indices"][0]["symbol"], "^GSPC");
        assert_eq!(data["indices"][0]["sparkline"].as_array().unwrap().len(), 5);
        assert_eq!(data["indices"][0]["currency"], "$");

        let fallback = fallback_payload("CRYPTO", true);
        assert_eq!(fallback["source"], "fallback");
        assert_eq!(fallback["simulated"], true);
        assert_eq!(fallback["live"], 0);
        assert_eq!(fallback["total"], 6);
    }
}
