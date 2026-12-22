//! Native `POST /api/harness/data` - the read-only JDDS bridge used by the
//! Python runtime's tools.
//!
//! Mirrors `src/app/api/harness/data/route.ts`: mutation/CSRF guard, the exact
//! capability allowlist, and a dispatcher. Migrated capabilities read JDDS /
//! native provider paths; capabilities that are not yet native return an honest
//! `status: "UNAVAILABLE"` envelope instead of fabricating data.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::journal::iso_z;
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::web_search::{configured_search_providers, search_web};

const RESPONSE_CONTRACT: &str = include_str!("response_contract_catalog.json");

const CAPABILITIES: [&str; 44] = [
    "market_snapshot",
    "fundamentals",
    "financial_statements",
    "sec_filings",
    "news",
    "source_health",
    "research_health",
    "route_probe",
    "coverage",
    "capability_matrix",
    "provider_key_status",
    "live_quote",
    "price_history",
    "crypto_market_data",
    "macro_series",
    "macro_resolve",
    "web_search",
    "web_fetch",
    "web_collect",
    "academic_search",
    "news_search",
    "image_search",
    "video_search",
    "playlist_search",
    "video_metadata",
    "transcript_fetch",
    "course_search",
    "github_search",
    "mcp_secret_resolve",
    "broker_secret_resolve",
    "mcp_oauth_token_get",
    "mcp_oauth_token_set",
    "mcp_oauth_token_clear",
    "market_data",
    "market_stream_config",
    "world_events",
    "response_contract",
    "sec_filing_list",
    "custom_dataset_records",
    "journal_trades",
    "alexandria_discover",
    "alexandria_execute",
    "firecrawl_self_hosted_health",
    "firecrawl_self_hosted_scrape",
];

#[derive(Clone)]
struct DataBridgeState {
    db: JddsDb,
}

pub fn build_data_bridge_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/harness/data", post(post_data))
        .with_state(DataBridgeState { db })
}

fn unavailable(message: impl Into<String>) -> Value {
    json!({"status": "UNAVAILABLE", "error": message.into()})
}

fn unavailable_class(class: &str, message: impl Into<String>) -> Value {
    json!({"status": "UNAVAILABLE", "failureClass": class, "error": message.into()})
}

fn str_param(params: &Map<String, Value>, key: &str) -> String {
    params
        .get(key)
        .map(|v| match v {
            Value::String(s) => s.trim().to_string(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .unwrap_or_default()
}

fn f64_param(params: &Map<String, Value>, key: &str) -> Option<f64> {
    match params.get(key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn str_array(value: &Value, key: &str) -> Vec<Value> {
    value
        .get(key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn world_row(event: &Value) -> Value {
    json!({
        "id": event.get("id").cloned().unwrap_or(Value::Null),
        "dedupKey": event.get("dedupKey").cloned().unwrap_or(Value::Null),
        "title": event.get("title").cloned().unwrap_or(Value::Null),
        "summary": event.get("summary").cloned().unwrap_or(Value::Null),
        "eventType": event.get("eventType").cloned().unwrap_or(Value::Null),
        "category": event.get("category").cloned().unwrap_or(Value::Null),
        "severity": event.get("severity").cloned().unwrap_or(Value::Null),
        "countries": str_array(event, "countries"),
        "placeName": event.get("placeName").cloned().unwrap_or(Value::Null),
        "lon": event.get("lon").cloned().unwrap_or(Value::Null),
        "lat": event.get("lat").cloned().unwrap_or(Value::Null),
        "publishedAt": event.get("publishedAt").cloned().unwrap_or(Value::Null),
        "sourceCount": event.get("sourceCount").cloned().unwrap_or(json!(1)),
        "primarySource": event.get("primarySource").cloned().unwrap_or(Value::Null),
        "relevance": event.get("relevance").cloned().unwrap_or(Value::Null),
        "channels": str_array(event, "channels"),
        "commodities": str_array(event, "commodities"),
        "sectors": str_array(event, "sectors"),
        "sources": str_array(event, "sources"),
    })
}

fn response_contract(params: &Map<String, Value>) -> Value {
    let op = str_param(params, "op");
    if op == "schema" {
        let mut catalog: Value = serde_json::from_str(RESPONSE_CONTRACT).unwrap_or_else(|_| json!({}));
        let wanted = str_param(params, "block_type");
        if !wanted.is_empty() {
            if let Some(blocks) = catalog.get("blocks").and_then(Value::as_array) {
                let filtered: Vec<Value> = blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(Value::as_str) == Some(wanted.as_str()))
                    .cloned()
                    .collect();
                catalog["blocks"] = Value::Array(filtered);
            }
        }
        return catalog;
    }
    if op == "validate" || op == "finalize" {
        let markdown = str_param(params, "markdown");
        if markdown.trim().is_empty() {
            return unavailable("markdown is required");
        }
        return unavailable(format!(
            "response_contract {op} is not available in the native data bridge yet"
        ));
    }
    unavailable("op must be schema, validate or finalize")
}

async fn world_events(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let hours = f64_param(params, "hours")
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(1.0, 24.0 * 90.0))
        .unwrap_or(168.0);
    let limit = f64_param(params, "limit")
        .filter(|v| v.is_finite())
        .map(|v| (v.trunc() as i64).clamp(1, 200))
        .unwrap_or(60);
    let id = str_param(params, "id");
    if !id.is_empty() {
        let sql = format!(
            "SELECT id, dedupKey, title, summary, eventType, category, severity, countries, placeName, lon, lat, \
             publishedAt, sourceCount, primarySource, relevance, channels, commodities, sectors, sources \
             FROM GeopoliticalEvent WHERE id = ?1 OR dedupKey = ?1 LIMIT 1"
        );
        let row = sqlx::query(&sql).bind(&id).fetch_optional(pool).await;
        return match row {
            Ok(Some(row)) => {
                let mut obj = Map::new();
                for (key, col) in [
                    ("id", "id"),
                    ("dedupKey", "dedupKey"),
                    ("title", "title"),
                    ("summary", "summary"),
                    ("eventType", "eventType"),
                    ("category", "category"),
                    ("severity", "severity"),
                    ("placeName", "placeName"),
                    ("primarySource", "primarySource"),
                ] {
                    if let Ok(Some(s)) = row.try_get::<Option<String>, _>(col) {
                        obj.insert(key.into(), json!(s));
                    } else if matches!(col, "id" | "dedupKey" | "title" | "eventType" | "severity" | "primarySource") {
                        obj.insert(key.into(), json!(row.try_get::<String, _>(col).unwrap_or_default()));
                    } else {
                        obj.insert(key.into(), Value::Null);
                    }
                }
                for key in ["lon", "lat", "relevance"] {
                    obj.insert(
                        key.into(),
                        row.try_get::<Option<f64>, _>(key)
                            .ok()
                            .flatten()
                            .map(|v| json!(v))
                            .unwrap_or(Value::Null),
                    );
                }
                let published: String = row.try_get("publishedAt").unwrap_or_default();
                obj.insert("publishedAt".into(), json!(iso_z(&published)));
                obj.insert(
                    "sourceCount".into(),
                    json!(row.try_get::<Option<i64>, _>("sourceCount").ok().flatten().unwrap_or(1)),
                );
                for (key, col) in [
                    ("countries", "countries"),
                    ("channels", "channels"),
                    ("commodities", "commodities"),
                    ("sectors", "sectors"),
                    ("sources", "sources"),
                ] {
                    let raw: Option<String> = row.try_get::<Option<String>, _>(col).ok().flatten();
                    let parsed: Value = raw
                        .and_then(|r| serde_json::from_str::<Value>(&r).ok())
                        .filter(|v| v.is_array())
                        .unwrap_or_else(|| json!([]));
                    obj.insert(key.into(), parsed);
                }
                json!({"status": "OK", "event": Value::Object(obj)})
            }
            Ok(None) => json!({"status": "OK", "failureClass": "not_found", "event": null}),
            Err(err) => unavailable_class("source_failure", format!("geopolitical event store read failed: {err}")),
        };
    }
    let event_type = str_param(params, "type");
    let severity = str_param(params, "severity");
    let iso2 = str_param(params, "iso2").to_uppercase();
    match crate::investor_events::query_events(pool, hours, &event_type, &severity, &iso2, limit).await {
        Ok(events) => {
            let text = str_param(params, "text").to_lowercase();
            let mut mapped: Vec<Value> = events.iter().map(world_row).collect();
            if !text.is_empty() {
                mapped.retain(|e| {
                    let title = e.get("title").and_then(Value::as_str).unwrap_or("");
                    let place = e.get("placeName").and_then(Value::as_str).unwrap_or("");
                    format!("{title} {place}").to_lowercase().contains(&text)
                });
            }
            json!({"status": "OK", "count": mapped.len(), "hours": hours, "events": mapped})
        }
        Err(err) => unavailable_class("source_failure", format!("geopolitical event store read failed: {err}")),
    }
}

async fn news(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let query = str_param(params, "query");
    let needle = format!("%{}%", query.to_lowercase());
    let rows = sqlx::query(
        "SELECT source, headline, summary, sentiment, url, timestamp FROM NewsItem \
         WHERE (?1 = '%%' OR lower(headline) LIKE ?1 OR lower(summary) LIKE ?1) \
         ORDER BY timestamp DESC LIMIT 10",
    )
    .bind(&needle)
    .fetch_all(pool)
    .await;
    match rows {
        Ok(rows) => {
            let items: Vec<Value> = rows
                .iter()
                .map(|r| {
                    let timestamp: String = r.try_get("timestamp").unwrap_or_default();
                    json!({
                        "source": r.try_get::<String, _>("source").unwrap_or_default(),
                        "headline": r.try_get::<String, _>("headline").unwrap_or_default(),
                        "summary": r.try_get::<Option<String>, _>("summary").ok().flatten(),
                        "sentiment": r.try_get::<Option<String>, _>("sentiment").ok().flatten(),
                        "url": r.try_get::<Option<String>, _>("url").ok().flatten(),
                        "timestamp": iso_z(&timestamp),
                    })
                })
                .collect();
            if !items.is_empty() || query.is_empty() {
                return json!({"status": "OK", "sourceKind": "vault", "items": items});
            }
        }
        Err(_) => {}
    }
    if !query.is_empty() {
        let (providers, _) = configured_search_providers(pool).await;
        let outcome = search_web(&providers, &format!("{query} news"), 5).await;
        if !outcome.results.is_empty() {
            let results: Vec<Value> = outcome
                .results
                .iter()
                .map(|r| json!({"title": r.title, "url": r.url, "snippet": r.snippet}))
                .collect();
            return json!({
                "status": "OK",
                "sourceKind": "web",
                "searchProvider": outcome.provider,
                "diagnostics": outcome.diagnostics,
                "results": results,
            });
        }
    }
    unavailable_class("source_failure", "news vault and web search returned no results")
}

async fn source_health(pool: &sqlx::SqlitePool) -> Value {
    let rows = sqlx::query(
        "SELECT source, market, COALESCE(SUM(successCount),0) AS ok, COALESCE(SUM(failCount),0) AS fail, MAX(lastStatus) AS last \
         FROM SourceHealth GROUP BY source, market",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    let sources: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "source": r.try_get::<String, _>("source").unwrap_or_default(),
                "market": r.try_get::<String, _>("market").unwrap_or_default(),
                "successCount": r.try_get::<i64, _>("ok").unwrap_or(0),
                "failCount": r.try_get::<i64, _>("fail").unwrap_or(0),
                "lastStatus": r.try_get::<Option<String>, _>("last").ok().flatten(),
            })
        })
        .collect();
    json!({"status": "OK", "sources": sources})
}

async fn fundamentals(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    let market_hint = str_param(params, "market").to_uppercase();
    let row = sqlx::query(
        "SELECT a.symbol AS symbol, a.name AS name, a.sector AS sector, a.industry AS industry, \
         a.country AS country, a.securityType AS securityType, a.assetClass AS assetClass, \
         a.marketId AS marketId, m.exchange AS exchange, p.price AS price, p.changePct AS changePct, \
         p.marketCap AS marketCap, p.volume AS volume, p.peRatio AS peRatio, p.forwardPE AS forwardPE, \
         p.dividendYield AS dividendYield, p.eps AS eps, p.beta AS beta, p.source AS priceSource, \
         p.updatedAt AS updatedAt \
         FROM Asset a JOIN Market m ON m.id = a.marketId LEFT JOIN Price p ON p.assetId = a.id \
         WHERE a.symbol = ?1 AND (?2 = '' OR a.marketId = ?2) LIMIT 1",
    )
    .bind(&symbol)
    .bind(&market_hint)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let cached = sqlx::query("SELECT payload FROM FundamentalsCache WHERE symbol = ?1 AND (?2 = '' OR market = ?2) LIMIT 1")
        .bind(&symbol)
        .bind(&market_hint)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<String, _>("payload").ok())
        .and_then(|p| serde_json::from_str::<Value>(&p).ok());
    let Some(row) = row else {
        if let Some(snapshot) = cached {
            let mut out = snapshot.as_object().cloned().unwrap_or_default();
            out.insert("status".into(), json!("OK"));
            return Value::Object(out);
        }
        return unavailable_class("not_found", format!("no asset \"{symbol}\" in JDDS or fundamentals cache"));
    };
    let market: String = row.try_get("marketId").unwrap_or_default();
    let mut out = Map::new();
    out.insert("status".into(), json!("OK"));
    out.insert("symbol".into(), json!(row.try_get::<String, _>("symbol").unwrap_or_default()));
    for (key, col) in [
        ("name", "name"),
        ("sector", "sector"),
        ("industry", "industry"),
        ("country", "country"),
        ("securityType", "securityType"),
        ("assetClass", "assetClass"),
        ("market", "marketId"),
        ("exchange", "exchange"),
    ] {
        out.insert(
            key.into(),
            row.try_get::<Option<String>, _>(col)
                .ok()
                .flatten()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
    }
    for (key, col) in [
        ("price", "price"),
        ("changePct", "changePct"),
        ("marketCap", "marketCap"),
        ("volume", "volume"),
        ("peRatio", "peRatio"),
        ("forwardPE", "forwardPE"),
        ("dividendYield", "dividendYield"),
        ("eps", "eps"),
        ("beta", "beta"),
    ] {
        out.insert(
            key.into(),
            row.try_get::<Option<f64>, _>(col)
                .ok()
                .flatten()
                .map(|v| json!(v))
                .unwrap_or(Value::Null),
        );
    }
    out.insert(
        "priceSource".into(),
        row.try_get::<Option<String>, _>("priceSource")
            .ok()
            .flatten()
            .map(Value::String)
            .unwrap_or(Value::Null),
    );
    out.insert(
        "updatedAt".into(),
        row.try_get::<Option<String>, _>("updatedAt")
            .ok()
            .flatten()
            .map(|s| json!(iso_z(&s)))
            .unwrap_or(Value::Null),
    );
    if let Some(snapshot) = cached {
        for key in ["currency", "company", "valuation", "metrics", "periods", "quote"] {
            if let Some(v) = snapshot.get(key) {
                out.insert(key.into(), v.clone());
            }
        }
    }
    let _ = market;
    Value::Object(out)
}

async fn financial_statements(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    let market = {
        let m = str_param(params, "market").to_uppercase();
        if m.is_empty() { "US".to_string() } else { m }
    };
    let row = sqlx::query("SELECT payload, fetchedAt FROM FundamentalsCache WHERE symbol = ?1 AND market = ?2 LIMIT 1")
        .bind(&symbol)
        .bind(&market)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let Some(row) = row else {
        return unavailable_class("no_data", format!("no fundamentals snapshot for {symbol} ({market})"));
    };
    let payload: String = row.try_get("payload").unwrap_or_default();
    let Ok(snapshot) = serde_json::from_str::<Value>(&payload) else {
        return unavailable_class("source_failure", "stored fundamentals snapshot is unreadable");
    };
    let periods = snapshot.get("periods").cloned().unwrap_or(json!([]));
    if periods.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        return unavailable_class("no_data", format!("no statement periods for {symbol} ({market})"));
    }
    let fetched_at: String = row.try_get("fetchedAt").unwrap_or_default();
    json!({
        "status": "OK",
        "symbol": symbol,
        "market": market,
        "currency": snapshot.get("currency").cloned().unwrap_or(Value::Null),
        "provider": snapshot.get("primarySource").cloned().unwrap_or(json!("derived")),
        "retrievedAt": iso_z(&fetched_at),
        "company": snapshot.get("company").cloned().unwrap_or(Value::Null),
        "periods": periods,
        "provenance": snapshot.get("provenance").cloned().unwrap_or(json!("CACHED")),
        "stale": false,
    })
}

async fn live_quote(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    let market = str_param(params, "market").to_uppercase();
    let row = sqlx::query(
        "SELECT a.symbol AS symbol, a.name AS name, a.marketId AS market, a.securityType AS securityType, \
         a.assetClass AS assetClass, m.exchange AS exchange, p.price AS price, p.changePct AS changePct, \
         p.marketCap AS marketCap, p.volume AS volume, p.source AS source, p.updatedAt AS updatedAt \
         FROM Asset a JOIN Market m ON m.id = a.marketId LEFT JOIN Price p ON p.assetId = a.id \
         WHERE a.symbol = ?1 AND (?2 = '' OR a.marketId = ?2) AND a.isActive = 1 LIMIT 1",
    )
    .bind(&symbol)
    .bind(&market)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    if let Some(row) = row {
        let market_id: String = row.try_get("market").unwrap_or_default();
        let mut out = Map::new();
        out.insert("status".into(), json!("OK"));
        out.insert("symbol".into(), json!(row.try_get::<String, _>("symbol").unwrap_or_default()));
        out.insert("name".into(), row.try_get::<Option<String>, _>("name").ok().flatten().map(Value::String).unwrap_or(Value::Null));
        out.insert("market".into(), json!(market_id));
        out.insert("exchange".into(), row.try_get::<Option<String>, _>("exchange").ok().flatten().map(Value::String).unwrap_or(Value::Null));
        out.insert("currency".into(), json!(crate::global_overview::market_currency(&market_id)));
        out.insert("provider".into(), row.try_get::<Option<String>, _>("source").ok().flatten().map(Value::String).unwrap_or(Value::Null));
        out.insert("price".into(), row.try_get::<Option<f64>, _>("price").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
        out.insert("changePct".into(), row.try_get::<Option<f64>, _>("changePct").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
        out.insert("marketCap".into(), row.try_get::<Option<f64>, _>("marketCap").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
        out.insert("volume".into(), row.try_get::<Option<f64>, _>("volume").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
        out.insert(
            "observationTime".into(),
            row.try_get::<Option<String>, _>("updatedAt")
                .ok()
                .flatten()
                .map(|s| json!(iso_z(&s)))
                .unwrap_or(Value::Null),
        );
        out.insert("observationSource".into(), json!("JDDS"));
        return Value::Object(out);
    }
    let symbols = vec![symbol.clone()];
    match crate::yahoo_bridge::fetch_quotes(&symbols, &market).await {
        Ok(payload) => {
            if let Some(q) = crate::yahoo_bridge::quote_from_payload(&payload, &symbol, &market) {
                return json!({
                    "status": "OK",
                    "symbol": symbol,
                    "market": if market.is_empty() { "US" } else { market.as_str() },
                    "price": q.price,
                    "changePct": q.change_pct,
                    "volume": q.volume,
                    "provider": "yahoo",
                    "observationSource": "live",
                    "observationTime": iso_from_ms(now_ms()),
                });
            }
            unavailable_class("not_found", format!("no quote found for {symbol}"))
        }
        Err(err) => unavailable_class("source_failure", format!("live quote failed: {err}")),
    }
}

async fn market_snapshot(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    let market = str_param(params, "market").to_uppercase();
    let row = sqlx::query(
        "SELECT a.symbol AS symbol, a.name AS name, a.sector AS sector, a.industry AS industry, \
         a.country AS country, a.securityType AS securityType, a.assetClass AS assetClass, \
         a.marketId AS marketId, m.exchange AS exchange, p.price AS price, p.changePct AS changePct, \
         p.marketCap AS marketCap, p.volume AS volume, p.source AS source, p.updatedAt AS updatedAt \
         FROM Asset a JOIN Market m ON m.id = a.marketId LEFT JOIN Price p ON p.assetId = a.id \
         WHERE a.symbol = ?1 AND (?2 = '' OR a.marketId = ?2) AND a.isActive = 1 LIMIT 1",
    )
    .bind(&symbol)
    .bind(&market)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    let Some(row) = row else {
        return unavailable_class("not_found", format!("no asset {symbol} in JDDS"));
    };
    let market_id: String = row.try_get("marketId").unwrap_or_default();
    let price: Option<f64> = row.try_get("price").ok().flatten();
    json!({
        "status": "OK",
        "symbol": row.try_get::<String, _>("symbol").unwrap_or_default(),
        "name": row.try_get::<Option<String>, _>("name").ok().flatten(),
        "sector": row.try_get::<Option<String>, _>("sector").ok().flatten(),
        "industry": row.try_get::<Option<String>, _>("industry").ok().flatten(),
        "securityType": row.try_get::<Option<String>, _>("securityType").ok().flatten(),
        "assetClass": row.try_get::<Option<String>, _>("assetClass").ok().flatten(),
        "country": row.try_get::<Option<String>, _>("country").ok().flatten(),
        "market": market_id,
        "exchange": row.try_get::<Option<String>, _>("exchange").ok().flatten(),
        "currency": crate::global_overview::market_currency(&row.try_get::<String, _>("marketId").unwrap_or_default()),
        "priceSource": row.try_get::<Option<String>, _>("source").ok().flatten(),
        "price": price,
        "changePct": row.try_get::<Option<f64>, _>("changePct").ok().flatten(),
        "marketCap": row.try_get::<Option<f64>, _>("marketCap").ok().flatten(),
        "volume": row.try_get::<Option<f64>, _>("volume").ok().flatten(),
        "updatedAt": row.try_get::<Option<String>, _>("updatedAt").ok().flatten().map(|s| iso_z(&s)),
        "served": if price.is_some() { "jdds" } else { "profile_only" },
    })
}

async fn price_history(params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    let market = {
        let m = str_param(params, "market").to_uppercase();
        if m.is_empty() { "US".to_string() } else { m }
    };
    let range = {
        let r = str_param(params, "range");
        if r.is_empty() { "1y".to_string() } else { r }
    };
    let interval = {
        let i = str_param(params, "interval");
        if i.is_empty() { "1d".to_string() } else { i }
    };
    for ticker in crate::yahoo_chart::yahoo_chart_candidates(&symbol, &market) {
        if let Some(series) = crate::yahoo_chart::fetch_yahoo_chart_series(&ticker, &range, &interval, None).await {
            return json!({
                "status": "OK",
                "symbol": symbol,
                "market": market,
                "range": range,
                "interval": interval,
                "provider": "yahoo",
                "ticker": ticker,
                "bars": series.bars,
            });
        }
    }
    unavailable_class("no_data", format!("no price history for {symbol} ({market})"))
}

async fn dispatch(state: &DataBridgeState, capability: &str, params: &Map<String, Value>) -> Value {
    let pool = state.db.pool();
    match capability {
        "response_contract" => response_contract(params),
        "world_events" => world_events(pool, params).await,
        "news" => news(pool, params).await,
        "source_health" => source_health(pool).await,
        "fundamentals" => fundamentals(pool, params).await,
        "financial_statements" => financial_statements(pool, params).await,
        "live_quote" => live_quote(pool, params).await,
        "market_snapshot" => market_snapshot(pool, params).await,
        "price_history" => price_history(params).await,
        other => unavailable(format!(
            "capability \"{other}\" is not available in the native data bridge yet"
        )),
    }
}

async fn post_data(
    State(state): State<DataBridgeState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body: Map<String, Value> = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let capability = body.get("capability").and_then(Value::as_str).unwrap_or("");
    if !CAPABILITIES.contains(&capability) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "status": "UNAVAILABLE",
                "error": format!("capability must be one of: {}", CAPABILITIES.join(", ")),
            })),
        )
            .into_response();
    }
    let params = body
        .get("params")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let result = dispatch(&state, capability, &params).await;
    Json(result).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-harness-data-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE GeopoliticalEvent (id TEXT PRIMARY KEY, dedupKey TEXT, title TEXT, summary TEXT, eventType TEXT, category TEXT, severity TEXT, countries TEXT, placeName TEXT, lon REAL, lat REAL, publishedAt TEXT, sourceCount INTEGER, primarySource TEXT, relevance REAL, channels TEXT, commodities TEXT, sectors TEXT, sources TEXT, relevanceReasons TEXT, firstSeen TEXT, lastUpdated TEXT, status TEXT, headline TEXT, description TEXT, actors TEXT, providerCodes TEXT, geoMethod TEXT, securities TEXT, confidence REAL)",
            "CREATE TABLE NewsItem (id TEXT PRIMARY KEY, source TEXT, headline TEXT, summary TEXT, sentiment TEXT, url TEXT, timestamp TEXT)",
            "CREATE TABLE SourceHealth (id TEXT PRIMARY KEY, source TEXT, market TEXT, successCount INTEGER, failCount INTEGER, lastStatus TEXT)",
            "CREATE TABLE Market (id TEXT PRIMARY KEY, country TEXT, exchange TEXT, enabled INTEGER DEFAULT 1)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, name TEXT, marketId TEXT, sector TEXT, industry TEXT, country TEXT, securityType TEXT, assetClass TEXT, isActive INTEGER DEFAULT 1)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL, marketCap REAL, volume REAL, peRatio REAL, forwardPE REAL, dividendYield REAL, eps REAL, beta REAL, source TEXT, updatedAt TEXT)",
            "CREATE TABLE FundamentalsCache (id TEXT PRIMARY KEY, symbol TEXT, market TEXT, primarySource TEXT, payload TEXT, fetchedAt TEXT, updatedAt TEXT, UNIQUE(symbol, market))",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO GeopoliticalEvent (id, dedupKey, title, summary, eventType, category, severity, countries, placeName, lon, lat, publishedAt, sourceCount, primarySource, relevance, channels, commodities, sectors, sources, relevanceReasons, firstSeen, lastUpdated, status) VALUES ('e1','d1','Tanker struck','A tanker was struck.','shipping',NULL,'high','[\"YE\"]','Red Sea',38.5,20.1,?1,2,'gdelt',0.9,'[\"Shipping & Logistics\"]','[\"Crude Oil\"]','[]','[{\"name\":\"GDELT\"}]','[]',?1,?1,'active')")
            .bind(iso_from_ms(now_ms()))
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO NewsItem (id, source, headline, summary, sentiment, url, timestamp) VALUES ('n1','Wire','Oil rises','Crude up','bullish','https://example.com','2026-12-21T10:00:00Z')")
            .execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO SourceHealth (id, source, market, successCount, failCount, lastStatus) VALUES ('h1','gdelt','US',4,1,'ok')")
            .execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO Market (id, country, exchange, enabled) VALUES ('US','US','NYSE',1)")
            .execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO Asset (id, symbol, name, marketId, sector, industry, country, securityType, assetClass, isActive) VALUES ('a1','AAPL','Apple Inc.','US','Technology','Consumer Electronics','US','Common Stock','Equity',1)")
            .execute(db.pool()).await.unwrap();
        sqlx::query("INSERT INTO Price (assetId, price, changePct, marketCap, volume, peRatio, forwardPE, dividendYield, eps, beta, source, updatedAt) VALUES ('a1',190.5,1.25,2950000000000,52000000,30.1,28.5,0.55,6.42,1.3,'yfinance','2026-12-21T10:00:00+00:00')")
            .execute(db.pool()).await.unwrap();
        (db, path)
    }

    async fn post_json(base: &str, body: Value, origin: &str) -> (StatusCode, Value) {
        let client = reqwest::Client::new();
        let resp = client
            .post(format!("{base}/api/harness/data"))
            .header("origin", origin)
            .json(&body)
            .send()
            .await
            .unwrap();
        let status = resp.status();
        let json: Value = resp.json().await.unwrap();
        (status, json)
    }

    #[tokio::test]
    async fn allowlist_guard_and_contract_dispatch() {
        let (db, path) = setup_db().await;
        let app = build_data_bridge_router(db.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "schema"}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "OK");
        assert!(!body["blocks"].as_array().unwrap().is_empty());
        assert!(!body["iconKeys"].as_array().unwrap().is_empty());

        let (status, body) = post_json(&base, json!({"capability": "drop-tables"}), &base).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(body["error"].as_str().unwrap().contains("response_contract"));

        let (status, _) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "schema"}}), "http://evil.example").await;
        assert_eq!(status, StatusCode::FORBIDDEN);

        let (status, body) = post_json(&base, json!({"capability": "sec_filing_list", "params": {}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "UNAVAILABLE");

        let (status, body) = post_json(&base, json!({"capability": "world_events", "params": {"hours": 48}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "OK");
        assert_eq!(body["count"], 1);
        assert_eq!(body["events"][0]["id"], "e1");
        assert_eq!(body["events"][0]["countries"], json!(["YE"]));

        let (status, body) = post_json(&base, json!({"capability": "news", "params": {"query": "oil"}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "OK");
        assert_eq!(body["items"][0]["headline"], "Oil rises");

        let (status, body) = post_json(&base, json!({"capability": "fundamentals", "params": {"symbol": "AAPL"}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "OK");
        assert_eq!(body["sector"], "Technology");
        assert_eq!(body["price"], 190.5);

        let (status, body) = post_json(&base, json!({"capability": "live_quote", "params": {"symbol": "AAPL", "market": "US"}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["price"], 190.5);
        assert_eq!(body["currency"], "$");

        let (status, body) = post_json(&base, json!({"capability": "source_health", "params": {}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["sources"][0]["successCount"], 4);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
