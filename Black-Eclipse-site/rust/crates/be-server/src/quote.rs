//! Native `GET /api/quote` — autocomplete symbol search (`?q=`) and pinned
//! quote resolution (`?symbols=`) across Assets, IndexQuote, registry indices
//! and live read-through quotes.
//!
//! Mirrors `src/app/api/quote/route.ts` + `src/lib/scraper/live-quote.ts`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::global_overview::market_currency;
use crate::index_registry::{resolve_index, search_indices};
use crate::journal::iso_z;
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::live_quote::{get_live_quotes, STORED_QUOTE_FRESH_MS};
use crate::market_series::fetch_psx_index_quote;
use crate::yahoo_chart::strip_exchange_suffix;

#[derive(Clone)]
struct QuoteState {
    db: JddsDb,
}

pub fn build_quote_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/quote", get(get_quote))
        .with_state(QuoteState { db })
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

fn opt_row_str(row: &sqlx::sqlite::SqliteRow, name: &str) -> Option<String> {
    row.try_get::<Option<String>, _>(name).ok().flatten()
}

fn opt_row_f64(row: &sqlx::sqlite::SqliteRow, name: &str) -> Option<f64> {
    row.try_get::<Option<f64>, _>(name).ok().flatten()
}

/* ------------------------------------------------------------ search */

async fn search_symbols(pool: &SqlitePool, q: &str) -> Result<Vec<Value>, sqlx::Error> {
    let like = format!("%{q}%");
    let exact = q.to_string();
    let prefix = format!("{q}%");
    let asset_rows = sqlx::query(
        r#"SELECT a."symbol" AS symbol, a."name" AS name, a."marketId" AS marketId, p."price" AS price
           FROM "Asset" a JOIN "Price" p ON p."assetId" = a."id"
           WHERE a."isActive" = 1 AND (a."symbol" LIKE ?1 OR a."name" LIKE ?1)
           ORDER BY
             CASE WHEN UPPER(a."symbol") = ?2 THEN 0 ELSE 1 END,
             CASE WHEN UPPER(a."symbol") LIKE ?3 THEN 0 ELSE 1 END,
             p."marketCap" IS NULL,
             p."marketCap" DESC
           LIMIT 100"#,
    )
    .bind(&like)
    .bind(&exact)
    .bind(&prefix)
    .fetch_all(pool)
    .await?;
    let index_rows = sqlx::query(
        r#"SELECT "symbol" AS symbol, "name" AS name, "marketId" AS marketId, "price" AS price
           FROM "IndexQuote"
           WHERE "price" > 0 AND ("symbol" LIKE ?1 OR "name" LIKE ?1)
           LIMIT 20"#,
    )
    .bind(&like)
    .fetch_all(pool)
    .await?;

    let mut merged: Vec<(Map<String, Value>, bool)> = Vec::new();
    for row in &asset_rows {
        let market_id = row.try_get::<String, _>("marketId").unwrap_or_default();
        let mut obj = Map::new();
        obj.insert("symbol".into(), json!(row.try_get::<String, _>("symbol").unwrap_or_default()));
        obj.insert("name".into(), json!(row.try_get::<String, _>("name").unwrap_or_default()));
        obj.insert("marketId".into(), json!(market_id));
        obj.insert(
            "currency".into(),
            json!(market_currency(&market_id)),
        );
        obj.insert(
            "price".into(),
            value_from_f64(row.try_get::<Option<f64>, _>("price").ok().flatten().unwrap_or(0.0)),
        );
        obj.insert("isIndex".into(), json!(false));
        merged.push((obj, false));
    }
    for row in &index_rows {
        let market_id = row.try_get::<String, _>("marketId").unwrap_or_default();
        let mut obj = Map::new();
        obj.insert("symbol".into(), json!(row.try_get::<String, _>("symbol").unwrap_or_default()));
        obj.insert("name".into(), json!(row.try_get::<String, _>("name").unwrap_or_default()));
        obj.insert("marketId".into(), json!(market_id));
        obj.insert("currency".into(), json!(market_currency(&market_id)));
        obj.insert(
            "price".into(),
            value_from_f64(row.try_get::<Option<f64>, _>("price").ok().flatten().unwrap_or(0.0)),
        );
        obj.insert("isIndex".into(), json!(true));
        merged.push((obj, true));
    }
    for def in search_indices(q, 6) {
        let mut obj = Map::new();
        obj.insert("symbol".into(), def.get("symbol").cloned().unwrap_or(Value::Null));
        obj.insert("name".into(), def.get("name").cloned().unwrap_or(Value::Null));
        obj.insert("marketId".into(), def.get("market").cloned().unwrap_or(Value::Null));
        obj.insert("currency".into(), def.get("currency").cloned().unwrap_or(Value::Null));
        obj.insert("price".into(), json!(0));
        obj.insert("isIndex".into(), json!(true));
        merged.push((obj, true));
    }

    let rank = |obj: &Map<String, Value>, is_index: bool| -> i32 {
        let sym = obj
            .get("symbol")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_uppercase();
        if sym == exact {
            0
        } else if sym.starts_with(q) {
            1
        } else if is_index {
            2
        } else {
            3
        }
    };
    merged.sort_by_key(|(obj, is_index)| rank(obj, *is_index));
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::new();
    for (obj, _) in merged {
        let symbol = obj.get("symbol").and_then(Value::as_str).unwrap_or("").to_uppercase();
        let market = obj.get("marketId").and_then(Value::as_str).unwrap_or("").to_string();
        let key = format!("{symbol}|{market}");
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(Value::Object(obj));
        if out.len() >= 100 {
            break;
        }
    }
    Ok(out)
}

/* ------------------------------------------------------------ resolve */

struct PriceQuote {
    price: f64,
    change_pct: Option<f64>,
    source: Option<String>,
    updated_at: Option<String>,
}

struct QuoteAssetRow {
    symbol: String,
    name: String,
    market_id: String,
    sector: Option<String>,
    price: Option<PriceQuote>,
}

struct QuoteIndexRow {
    symbol: String,
    name: String,
    market_id: String,
    price: f64,
    change_pct: Option<f64>,
    updated_at: Option<String>,
}

fn asset_key(symbol: &str) -> String {
    strip_exchange_suffix(symbol)
}

async fn fetch_asset_rows(
    pool: &SqlitePool,
    symbols: &[String],
    scope: Option<&str>,
) -> Result<Vec<QuoteAssetRow>, sqlx::Error> {
    if symbols.is_empty() {
        return Ok(Vec::new());
    }
    let keys: Vec<String> = symbols.iter().map(|s| asset_key(s)).collect();
    let placeholders = vec!["?"; keys.len()].join(",");
    let sql = if scope.is_some() {
        format!(
            r#"SELECT a.symbol AS symbol, a.name AS name, a.marketId AS marketId, a.sector AS sector,
                      p.price AS price, p.changePct AS changePct, p.source AS source, p.updatedAt AS updatedAt
               FROM Asset a LEFT JOIN Price p ON p.assetId = a.id
               WHERE a.isActive = 1 AND a.symbol IN ({placeholders}) AND a.marketId = ?"#
        )
    } else {
        format!(
            r#"SELECT a.symbol AS symbol, a.name AS name, a.marketId AS marketId, a.sector AS sector,
                      p.price AS price, p.changePct AS changePct, p.source AS source, p.updatedAt AS updatedAt
               FROM Asset a LEFT JOIN Price p ON p.assetId = a.id
               WHERE a.isActive = 1 AND a.symbol IN ({placeholders})"#
        )
    };
    let mut query = sqlx::query(&sql);
    for key in &keys {
        query = query.bind(key);
    }
    if let Some(scope) = scope {
        query = query.bind(scope);
    }
    let rows = query.fetch_all(pool).await?;
    Ok(rows
        .iter()
        .map(|row| {
            let price_val = opt_row_f64(row, "price");
            let price = price_val.map(|p| PriceQuote {
                price: p,
                change_pct: opt_row_f64(row, "changePct"),
                source: opt_row_str(row, "source"),
                updated_at: opt_row_str(row, "updatedAt"),
            });
            QuoteAssetRow {
                symbol: row.try_get::<String, _>("symbol").unwrap_or_default(),
                name: row.try_get::<String, _>("name").unwrap_or_default(),
                market_id: row.try_get::<String, _>("marketId").unwrap_or_default(),
                sector: opt_row_str(row, "sector"),
                price,
            }
        })
        .collect())
}

async fn fetch_index_rows(
    pool: &SqlitePool,
    symbols: &[String],
) -> Result<Vec<QuoteIndexRow>, sqlx::Error> {
    if symbols.is_empty() {
        return Ok(Vec::new());
    }
    let mut wanted: Vec<String> = Vec::new();
    for s in symbols {
        match resolve_index(s) {
            Some(def) => {
                if let Some(sym) = def.get("symbol").and_then(Value::as_str) {
                    wanted.push(sym.to_uppercase());
                }
                if let Some(aliases) = def.get("aliases").and_then(Value::as_array) {
                    for alias in aliases.iter().filter_map(Value::as_str) {
                        wanted.push(alias.to_uppercase());
                    }
                }
            }
            None => wanted.push(s.clone()),
        }
    }
    let placeholders = vec!["?"; wanted.len()].join(",");
    let sql = format!(
        "SELECT symbol, name, marketId, price, changePct, updatedAt FROM IndexQuote WHERE symbol IN ({placeholders})"
    );
    let mut query = sqlx::query(&sql);
    for sym in &wanted {
        query = query.bind(sym);
    }
    let rows = query.fetch_all(pool).await?;
    Ok(rows
        .iter()
        .map(|row| QuoteIndexRow {
            symbol: row.try_get::<String, _>("symbol").unwrap_or_default(),
            name: row.try_get::<String, _>("name").unwrap_or_default(),
            market_id: row.try_get::<String, _>("marketId").unwrap_or_default(),
            price: opt_row_f64(row, "price").unwrap_or(0.0),
            change_pct: opt_row_f64(row, "changePct"),
            updated_at: opt_row_str(row, "updatedAt"),
        })
        .collect())
}

fn find_index<'a>(rows: &'a [QuoteIndexRow], s: &str) -> Option<&'a QuoteIndexRow> {
    let mut candidates: Vec<String> = Vec::new();
    match resolve_index(s) {
        Some(def) => {
            if let Some(sym) = def.get("symbol").and_then(Value::as_str) {
                candidates.push(sym.to_uppercase());
            }
            if let Some(aliases) = def.get("aliases").and_then(Value::as_array) {
                for alias in aliases.iter().filter_map(Value::as_str) {
                    candidates.push(alias.to_uppercase());
                }
            }
            candidates.push(s.to_string());
        }
        None => candidates.push(s.to_string()),
    }
    for candidate in candidates {
        if let Some(row) = rows
            .iter()
            .find(|r| r.symbol.to_uppercase() == candidate)
        {
            return Some(row);
        }
    }
    None
}

fn rank_row(row: &QuoteAssetRow) -> i64 {
    match &row.price {
        Some(p) if p.price > 0.0 => {
            if row.market_id == "US" {
                2
            } else {
                1
            }
        }
        _ => 0,
    }
}

fn looks_like_index(symbol: &str) -> bool {
    resolve_index(symbol).is_some() || symbol.starts_with('^')
}

fn live_refresh_in_flight() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

async fn persist_live_quotes(
    pool: &SqlitePool,
    quotes: &HashMap<String, crate::live_quote::LiveQuote>,
) {
    if quotes.is_empty() {
        return;
    }
    let now_iso = iso_from_ms(now_ms());
    for q in quotes.values() {
        if !(q.price > 0.0 && q.price.is_finite()) {
            continue;
        }
        let change_pct = q.change_pct.filter(|v| v.is_finite());
        let _ = if let Some(cp) = change_pct {
            sqlx::query(
                r#"UPDATE Price
                   SET price = ?1, changePct = ?2, updatedAt = ?3
                   WHERE assetId IN (
                     SELECT id FROM Asset WHERE UPPER(symbol) = ?4 AND marketId = ?5
                   )"#,
            )
            .bind(q.price)
            .bind(cp)
            .bind(&now_iso)
            .bind(q.symbol.to_uppercase())
            .bind(&q.market)
            .execute(pool)
            .await
        } else {
            sqlx::query(
                r#"UPDATE Price
                   SET price = ?1, updatedAt = ?2
                   WHERE assetId IN (
                     SELECT id FROM Asset WHERE UPPER(symbol) = ?3 AND marketId = ?4
                   )"#,
            )
            .bind(q.price)
            .bind(&now_iso)
            .bind(q.symbol.to_uppercase())
            .bind(&q.market)
            .execute(pool)
            .await
        };
    }
}

fn spawn_background_live_quotes(db: JddsDb, stale_assets: Vec<(String, String)>) {
    let mut to_fetch = Vec::new();
    {
        let mut set = live_refresh_in_flight()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for (sym, market) in stale_assets {
            let key = format!("{}|{}", sym.to_uppercase(), market.to_uppercase());
            if set.insert(key) {
                to_fetch.push((sym, market));
            }
        }
    }
    if to_fetch.is_empty() {
        return;
    }
    struct ReleaseGuard(Vec<(String, String)>);
    impl Drop for ReleaseGuard {
        fn drop(&mut self) {
            let mut set = live_refresh_in_flight()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for (sym, market) in &self.0 {
                let key = format!("{}|{}", sym.to_uppercase(), market.to_uppercase());
                set.remove(&key);
            }
        }
    }
    tokio::spawn(async move {
        let guard = ReleaseGuard(to_fetch);
        let fetched = get_live_quotes(&guard.0, 6).await;
        persist_live_quotes(db.pool(), &fetched).await;
    });
}

async fn get_quote(
    State(state): State<QuoteState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();

    // --- Autocomplete path ---
    let q_raw = query
        .get("q")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if !q_raw.is_empty() {
        let q: String = q_raw.chars().take(30).collect();
        return match search_symbols(pool, &q).await {
            Ok(suggestions) => Json(json!({ "suggestions": suggestions })).into_response(),
            Err(_) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "suggestions": [] })),
            )
                .into_response(),
        };
    }

    // --- Resolve pinned symbols path ---
    let raw = query.get("symbols").cloned().unwrap_or_default();
    let market_scope = query
        .get("market")
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());
    let mut symbols: Vec<String> = Vec::new();
    for s in raw.split(',').map(|s| s.trim().to_uppercase()).filter(|s| !s.is_empty()) {
        if !symbols.contains(&s) {
            symbols.push(s);
        }
    }
    symbols.truncate(20);
    if symbols.is_empty() {
        return Json(json!({ "quotes": [] })).into_response();
    }

    let index_symbols: Vec<String> = symbols
        .iter()
        .filter(|s| looks_like_index(s))
        .cloned()
        .collect();
    let asset_symbols: Vec<String> = symbols
        .iter()
        .filter(|s| !looks_like_index(s))
        .cloned()
        .collect();

    let asset_rows = match fetch_asset_rows(pool, &asset_symbols, market_scope.as_deref()).await {
        Ok(rows) => rows,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "quotes": [] }))).into_response(),
    };
    let index_rows = match fetch_index_rows(pool, &index_symbols).await {
        Ok(rows) => rows,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "quotes": [] }))).into_response(),
    };

    // Deterministic asset winner per uppercase symbol.
    let mut by_symbol: HashMap<String, usize> = HashMap::new();
    for (i, row) in asset_rows.iter().enumerate() {
        let key = row.symbol.to_uppercase();
        match by_symbol.get(&key) {
            Some(&prev) if rank_row(&asset_rows[prev]) >= rank_row(row) => {}
            _ => {
                by_symbol.insert(key, i);
            }
        }
    }

    // PSX benchmarks have no IndexQuote row: ask the exchange directly.
    let psx_symbols: Vec<String> = index_symbols
        .iter()
        .filter(|s| {
            resolve_index(s)
                .and_then(|d| d.get("provider"))
                .and_then(Value::as_str)
                == Some("psx")
        })
        .cloned()
        .collect();
    let psx_results = join_all(psx_symbols.iter().map(|s| async move {
        let quote = fetch_psx_index_quote(s).await;
        (s.clone(), quote)
    }))
    .await;
    let mut psx_quotes: HashMap<String, (f64, f64)> = HashMap::new();
    for (sym, quote) in psx_results {
        if let Some(q) = quote {
            psx_quotes.insert(sym, q);
        }
    }

    let force_live = query
        .get("live")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let now = now_ms();
    // Stored rows older than the freshness window get a live read-through.
    // By default (non-blocking SWR), return the stored JDdS price immediately
    // with its honest `updatedAt`/`ageMs`/`freshness: "stale"` metadata and
    // refresh Yahoo in the background (writing back to JDdS `Price`). Pass
    // `?live=1` to force a synchronous read-through.
    let mut stale_assets: Vec<(String, String)> = Vec::new();
    for sym in &asset_symbols {
        let key = asset_key(sym);
        let Some(&idx) = by_symbol.get(&key) else {
            continue;
        };
        let row = &asset_rows[idx];
        let Some(price) = &row.price else {
            continue;
        };
        let stored_ms = price
            .updated_at
            .as_deref()
            .and_then(parse_ms)
            .unwrap_or(now);
        if now - stored_ms > STORED_QUOTE_FRESH_MS {
            stale_assets.push((row.symbol.clone(), row.market_id.clone()));
        }
    }
    let live = if stale_assets.is_empty() {
        HashMap::new()
    } else if force_live {
        let fetched = get_live_quotes(&stale_assets, 6).await;
        persist_live_quotes(state.db.pool(), &fetched).await;
        fetched
    } else {
        spawn_background_live_quotes(state.db.clone(), stale_assets);
        HashMap::new()
    };

    let mut quotes: Vec<Value> = Vec::new();
    for sym in &symbols {
        if looks_like_index(sym) {
            let idx = find_index(&index_rows, sym);
            let def = resolve_index(sym);
            let currency = def
                .and_then(|d| d.get("currency"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    idx.map(|r| market_currency(&r.market_id).to_string())
                })
                .unwrap_or_else(|| "$".to_string());
            let psx = psx_quotes.get(sym).or_else(|| {
                def.filter(|d| d.get("provider").and_then(Value::as_str) == Some("psx"))
                    .and_then(|d| d.get("symbol").and_then(Value::as_str))
                    .and_then(|dsym| psx_quotes.get(dsym))
            });
            let idx_price_ok = idx.map(|r| r.price > 0.0).unwrap_or(false);
            let price = if idx_price_ok {
                idx.map(|r| r.price).unwrap_or(0.0)
            } else {
                psx.map(|(p, _)| *p).unwrap_or(0.0)
            };
            if price > 0.0 {
                let from_stored = idx_price_ok;
                let stored_ms = idx
                    .and_then(|r| r.updated_at.as_deref())
                    .and_then(parse_ms)
                    .unwrap_or(now);
                let age_ms = if from_stored {
                    (now - stored_ms).max(0)
                } else {
                    0
                };
                let freshness = if from_stored {
                    if age_ms <= STORED_QUOTE_FRESH_MS {
                        "delayed"
                    } else {
                        "stale"
                    }
                } else {
                    "live"
                };
                let mut obj = Map::new();
                obj.insert("symbol".into(), json!(sym));
                obj.insert(
                    "name".into(),
                    json!(idx
                        .map(|r| r.name.clone())
                        .or_else(|| def.and_then(|d| d.get("name")).and_then(Value::as_str).map(str::to_string))
                        .unwrap_or_else(|| sym.clone())),
                );
                obj.insert("price".into(), value_from_f64(price));
                obj.insert(
                    "changePercent".into(),
                    value_from_f64(if idx_price_ok {
                        idx.and_then(|r| r.change_pct).unwrap_or(0.0)
                    } else {
                        psx.map(|(_, c)| *c).unwrap_or(0.0)
                    }),
                );
                obj.insert("currency".into(), json!(currency));
                if let Some(market_id) = idx.map(|r| r.market_id.clone()).or_else(|| {
                    def.and_then(|d| d.get("market"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                }) {
                    obj.insert("marketId".into(), json!(market_id));
                }
                obj.insert(
                    "source".into(),
                    json!(if idx_price_ok { "index" } else { "psx" }),
                );
                if let Some(updated) = idx.and_then(|r| r.updated_at.clone()).filter(|s| !s.is_empty()) {
                    obj.insert("updatedAt".into(), json!(iso_z(&updated)));
                }
                if from_stored {
                    if let Some(updated) = idx.and_then(|r| r.updated_at.clone()).filter(|s| !s.is_empty()) {
                        obj.insert("observationTime".into(), json!(iso_z(&updated)));
                    }
                }
                obj.insert("freshness".into(), json!(freshness));
                obj.insert("stale".into(), json!(freshness == "stale"));
                obj.insert(
                    "ageMs".into(),
                    if from_stored { json!(age_ms) } else { Value::Null },
                );
                obj.insert("found".into(), json!(true));
                quotes.push(Value::Object(obj));
            } else {
                let mut obj = Map::new();
                obj.insert("symbol".into(), json!(sym));
                obj.insert(
                    "name".into(),
                    json!(def
                        .and_then(|d| d.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(sym)),
                );
                obj.insert("price".into(), json!(0));
                obj.insert("changePercent".into(), json!(0));
                obj.insert("currency".into(), json!(currency));
                if let Some(market_id) = def
                    .and_then(|d| d.get("market"))
                    .and_then(Value::as_str)
                {
                    obj.insert("marketId".into(), json!(market_id));
                }
                obj.insert("found".into(), json!(false));
                quotes.push(Value::Object(obj));
            }
            continue;
        }

        let key = asset_key(sym);
        let row = by_symbol.get(&key).map(|&i| &asset_rows[i]);
        let Some(row) = row else {
            quotes.push(json!({"symbol": sym, "name": sym, "price": 0, "changePercent": 0, "currency": "$", "found": false}));
            continue;
        };
        let Some(price_data) = &row.price else {
            quotes.push(json!({"symbol": sym, "name": sym, "price": 0, "changePercent": 0, "currency": "$", "found": false}));
            continue;
        };
        if price_data.price <= 0.0 {
            quotes.push(json!({"symbol": sym, "name": sym, "price": 0, "changePercent": 0, "currency": "$", "found": false}));
            continue;
        }
        let live_q = live.get(&row.symbol.to_uppercase());
        let using_live = live_q.is_some();
        let stored_ms = price_data
            .updated_at
            .as_deref()
            .and_then(parse_ms)
            .unwrap_or(now);
        let age_ms = (now - stored_ms).max(0);
        let freshness = if using_live {
            "live"
        } else if age_ms <= STORED_QUOTE_FRESH_MS {
            "delayed"
        } else {
            "stale"
        };
        let currency = live_q
            .and_then(|q| q.currency.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| market_currency(&row.market_id).to_string());
        let updated_at = if let Some(q) = live_q {
            iso_from_ms(q.at)
        } else {
            price_data
                .updated_at
                .as_deref()
                .filter(|s| !s.is_empty())
                .map(iso_z)
                .unwrap_or_else(|| iso_from_ms(now))
        };
        let mut obj = Map::new();
        obj.insert("symbol".into(), json!(sym));
        obj.insert("name".into(), json!(row.name));
        obj.insert(
            "price".into(),
            value_from_f64(if let Some(q) = live_q {
                q.price
            } else {
                price_data.price
            }),
        );
        obj.insert(
            "changePercent".into(),
            value_from_f64(if let Some(q) = live_q {
                q.change_pct.unwrap_or(0.0)
            } else {
                price_data.change_pct.unwrap_or(0.0)
            }),
        );
        obj.insert("currency".into(), json!(currency));
        obj.insert("marketId".into(), json!(row.market_id));
        if let Some(sector) = &row.sector {
            obj.insert("sector".into(), json!(sector));
        }
        obj.insert(
            "source".into(),
            if using_live {
                json!("live")
            } else {
                json!(price_data.source.clone().unwrap_or_else(|| "scraper".to_string()))
            },
        );
        obj.insert("updatedAt".into(), json!(updated_at));
        obj.insert("observationTime".into(), json!(updated_at));
        obj.insert("freshness".into(), json!(freshness));
        obj.insert("stale".into(), json!(freshness == "stale"));
        obj.insert("ageMs".into(), json!(age_ms));
        obj.insert("found".into(), json!(true));
        quotes.push(Value::Object(obj));
    }
    Json(json!({ "quotes": quotes })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-quote-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT,
               sector TEXT, isActive INTEGER DEFAULT 1)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL,
               marketCap REAL, source TEXT, updatedAt TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            r#"CREATE TABLE IndexQuote (id TEXT PRIMARY KEY, marketId TEXT, symbol TEXT,
               name TEXT, price REAL, change REAL, changePct REAL, updatedAt TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        (db, path)
    }

    #[tokio::test]
    async fn resolves_quotes_indices_suggestions_and_scoped_lookup() {
        let (db, path) = test_db().await;
        let recent = iso_from_ms(now_ms());
        sqlx::query(
            "INSERT INTO Asset (id, symbol, name, marketId, sector, isActive) VALUES ('a1','AAPL','Apple Inc.','US','Technology',1)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("INSERT INTO Price (assetId, price, changePct, marketCap, source, updatedAt) VALUES ('a1', 190.5, 1.25, 2900000000000, 'scraper', ?1)")
            .bind(&recent)
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO IndexQuote (id, marketId, symbol, name, price, change, changePct, updatedAt) VALUES ('i1','US','^GSPC','S&P 500',6100.5,12.5,0.25,?1)")
            .bind(&recent)
            .execute(db.pool())
            .await
            .unwrap();
        let state = QuoteState { db: db.clone() };

        let mut q = HashMap::new();
        q.insert("symbols".to_string(), "aapl,SPX,^GSPC,MISSING".to_string());
        let resp = get_quote(State(state.clone()), Query(q)).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let quotes = json["quotes"].as_array().unwrap();
        assert_eq!(quotes.len(), 4);
        let aapl = &quotes[0];
        assert_eq!(aapl["symbol"], "AAPL");
        assert_eq!(aapl["name"], "Apple Inc.");
        assert_eq!(aapl["price"], 190.5);
        assert_eq!(aapl["changePercent"], 1.25);
        assert_eq!(aapl["currency"], "$");
        assert_eq!(aapl["marketId"], "US");
        assert_eq!(aapl["sector"], "Technology");
        assert_eq!(aapl["source"], "scraper");
        assert_eq!(aapl["freshness"], "delayed");
        assert_eq!(aapl["stale"], false);
        assert_eq!(aapl["found"], true);
        assert!(aapl["updatedAt"].as_str().unwrap().ends_with('Z'));
        assert_eq!(aapl["observationTime"], aapl["updatedAt"]);
        assert!(aapl["ageMs"].as_i64().unwrap() >= 0);

        let spx = &quotes[1];
        assert_eq!(spx["symbol"], "SPX");
        assert_eq!(spx["name"], "S&P 500");
        assert_eq!(spx["price"], 6100.5);
        assert_eq!(spx["changePercent"], 0.25);
        assert_eq!(spx["currency"], "USD");
        assert_eq!(spx["source"], "index");
        assert_eq!(spx["freshness"], "delayed");
        assert_eq!(spx["found"], true);
        assert_eq!(&quotes[2]["symbol"], "^GSPC");
        assert_eq!(quotes[2]["price"], 6100.5);

        let missing = &quotes[3];
        assert_eq!(missing["symbol"], "MISSING");
        assert_eq!(missing["price"], 0);
        assert_eq!(missing["currency"], "$");
        assert_eq!(missing["found"], false);

        // Market scope filters assets out when they don't match, without network.
        let mut q = HashMap::new();
        q.insert("symbols".to_string(), "AAPL".to_string());
        q.insert("market".to_string(), "PK".to_string());
        let resp = get_quote(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["quotes"][0]["found"], false);

        // Autocomplete merges asset rows + registry indices.
        let mut q = HashMap::new();
        q.insert("q".to_string(), "aapl".to_string());
        let resp = get_quote(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let suggestions = json["suggestions"].as_array().unwrap();
        assert_eq!(suggestions[0]["symbol"], "AAPL");
        assert_eq!(suggestions[0]["isIndex"], false);
        assert_eq!(suggestions[0]["price"], 190.5);
        assert_eq!(suggestions[0]["currency"], "$");

        let mut q = HashMap::new();
        q.insert("q".to_string(), "nasdaq".to_string());
        let resp = get_quote(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        let suggestions = json["suggestions"].as_array().unwrap();
        assert!(suggestions.iter().any(|s| s["symbol"] == "^IXIC" && s["isIndex"] == true));

        // Empty symbols -> empty list.
        let resp = get_quote(State(state), Query(HashMap::new())).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["quotes"], json!([]));

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
