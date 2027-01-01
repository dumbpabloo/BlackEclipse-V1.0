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
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::live_quote::STORED_QUOTE_FRESH_MS;
use crate::web_search::{configured_search_providers, search_web};

const RESPONSE_CONTRACT: &str = include_str!("response_contract_catalog.json");

fn response_contract_catalog() -> &'static Value {
    static CATALOG: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    CATALOG.get_or_init(|| serde_json::from_str(RESPONSE_CONTRACT).unwrap_or_else(|_| json!({})))
}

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

fn extract_response_json_source(markdown: &str) -> Option<String> {
    let trimmed = markdown.trim();
    if trimmed.starts_with('{') {
        return Some(trimmed.to_string());
    }
    let mut fence_len: Option<usize> = None;
    let mut body_lines: Vec<&str> = Vec::new();
    for raw_line in markdown.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let t = line.trim();
        if let Some(open_len) = fence_len {
            let tick_count = t.bytes().take_while(|&b| b == b'`').count();
            if tick_count >= open_len && t[tick_count..].trim().is_empty() {
                return Some(body_lines.join("\n").trim().to_string());
            }
            body_lines.push(line);
        } else {
            let tick_count = t.bytes().take_while(|&b| b == b'`').count();
            if tick_count >= 3 && t[tick_count..].trim().eq_ignore_ascii_case("eclipse-response") {
                fence_len = Some(tick_count);
            }
        }
    }
    // An unclosed fence (e.g. truncated draft) still returns its body so the
    // JSON parser reports `malformed JSON` instead of `NO_FENCE`.
    fence_len.map(|_| body_lines.join("\n").trim().to_string())
}

fn count_inline_numbers(value: &Value) -> usize {
    match value {
        Value::Number(_) => 1,
        Value::Array(arr) => arr.iter().map(count_inline_numbers).sum(),
        Value::Object(map) => map.values().map(count_inline_numbers).sum(),
        _ => 0,
    }
}

fn validate_block_against_spec(
    block: &Map<String, Value>,
    spec: &Value,
    icon_keys: &[&str],
) -> Option<String> {
    let Some(fields) = spec.get("fields").and_then(Value::as_array) else {
        return None;
    };
    for field in fields {
        let Some(name) = field.get("name").and_then(Value::as_str) else {
            continue;
        };
        let required = field
            .get("required")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let kind = field.get("kind").and_then(Value::as_str).unwrap_or("");
        match block.get(name) {
            None | Some(Value::Null) => {
                if required {
                    return Some(format!("BLOCK_INVALID: missing required field `{name}`"));
                }
            }
            Some(val) => {
                if let Some(rest) = kind.strip_prefix("enum(").and_then(|s| s.strip_suffix(')')) {
                    if let Some(s) = val.as_str() {
                        if !rest.split('|').any(|allowed| allowed == s) {
                            return Some(format!(
                                "BLOCK_INVALID: `{name}`={s:?} is not one of {rest}"
                            ));
                        }
                    } else {
                        return Some(format!("BLOCK_INVALID: `{name}` must be a string enum"));
                    }
                } else if kind == "icon-key" && !icon_keys.is_empty() {
                    if let Some(s) = val.as_str() {
                        if !icon_keys.contains(&s) {
                            return Some(format!(
                                "BLOCK_INVALID: `{name}`={s:?} is not a registered icon key"
                            ));
                        }
                    }
                }
            }
        }
    }
    None
}

fn response_contract(params: &Map<String, Value>) -> Value {
    let op = str_param(params, "op");
    let base_catalog = response_contract_catalog();
    if op == "schema" {
        let mut catalog = base_catalog.clone();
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
        let Some(raw_json) = extract_response_json_source(&markdown) else {
            if op == "finalize" {
                return json!({
                    "status": "OK",
                    "blocks": 0,
                    "blockTypes": {},
                    "repairedTypes": [],
                    "degradedTypes": [],
                    "refs": 0,
                    "computedRefs": 0,
                    "stateVars": 0,
                    "computedVars": 0,
                });
            }
            return json!({
                "status": "OK",
                "ok": false,
                "error": "No ```eclipse-response fence or JSON payload found",
                "blocks": [],
                "diagnostics": [{"code": "NO_FENCE", "message": "missing eclipse-response fence", "blockIndex": Value::Null}],
                "warnings": [],
            });
        };
        let parsed: Value = match serde_json::from_str(&raw_json) {
            Ok(v) => v,
            Err(err) => {
                if op == "finalize" {
                    return json!({
                        "status": "OK",
                        "blocks": 0,
                        "blockTypes": {},
                        "repairedTypes": [],
                        "degradedTypes": ["malformed_json"],
                        "refs": 0,
                        "computedRefs": 0,
                        "stateVars": 0,
                        "computedVars": 0,
                    });
                }
                return json!({
                    "status": "OK",
                    "ok": false,
                    "error": format!("malformed JSON: {err}"),
                    "blocks": [],
                    "diagnostics": [{"code": "MALFORMED_JSON", "message": err.to_string(), "blockIndex": Value::Null}],
                    "warnings": [],
                });
            }
        };
        let Some(blocks_arr) = parsed.get("blocks").and_then(Value::as_array) else {
            if op == "finalize" {
                return json!({
                    "status": "OK",
                    "blocks": 0,
                    "blockTypes": {},
                    "repairedTypes": [],
                    "degradedTypes": ["missing_blocks"],
                    "refs": 0,
                    "computedRefs": 0,
                    "stateVars": 0,
                    "computedVars": 0,
                });
            }
            return json!({
                "status": "OK",
                "ok": false,
                "error": "Top-level `blocks` array is required",
                "blocks": [],
                "diagnostics": [{"code": "MISSING_BLOCKS", "message": "top-level `blocks` array is required", "blockIndex": Value::Null}],
                "warnings": [],
            });
        };

        let catalog_blocks = base_catalog
            .get("blocks")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let icon_keys: Vec<&str> = base_catalog
            .get("iconKeys")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();

        let mut results = Vec::with_capacity(blocks_arr.len());
        let mut diagnostics = Vec::new();
        let mut block_types: Map<String, Value> = Map::new();
        let mut degraded_types: Vec<String> = Vec::new();
        let mut all_ok = true;

        for (index, item) in blocks_arr.iter().enumerate() {
            let Some(obj) = item.as_object() else {
                all_ok = false;
                let msg = "BLOCK_INVALID: block entry must be an object".to_string();
                results.push(json!({"index": index, "type": "unknown", "ok": false, "error": msg}));
                diagnostics.push(json!({"code": "BLOCK_INVALID", "message": "block entry must be an object", "blockIndex": index}));
                degraded_types.push("unknown".to_string());
                continue;
            };
            let btype = obj.get("type").and_then(Value::as_str).unwrap_or("").trim();
            if btype.is_empty() {
                all_ok = false;
                let msg = "BLOCK_INVALID: missing `type` field".to_string();
                results.push(json!({"index": index, "type": "unknown", "ok": false, "error": msg}));
                diagnostics.push(json!({"code": "BLOCK_INVALID", "message": "missing `type` field", "blockIndex": index}));
                degraded_types.push("unknown".to_string());
                continue;
            }
            let prev = block_types.get(btype).and_then(Value::as_u64).unwrap_or(0);
            block_types.insert(btype.to_string(), json!(prev + 1));

            let spec = catalog_blocks
                .iter()
                .find(|s| s.get("type").and_then(Value::as_str) == Some(btype));
            match spec {
                None => {
                    all_ok = false;
                    let msg = format!("UNKNOWN_BLOCK_TYPE: `{btype}` is not a registered block type");
                    results.push(json!({"index": index, "type": btype, "ok": false, "error": msg}));
                    diagnostics.push(json!({"code": "UNKNOWN_BLOCK_TYPE", "message": msg, "blockIndex": index}));
                    if !degraded_types.iter().any(|t| t == btype) {
                        degraded_types.push(btype.to_string());
                    }
                }
                Some(spec) => {
                    if let Some(err) = validate_block_against_spec(obj, spec, &icon_keys) {
                        all_ok = false;
                        results.push(json!({"index": index, "type": btype, "ok": false, "error": err}));
                        diagnostics.push(json!({"code": "BLOCK_INVALID", "message": err, "blockIndex": index}));
                        if !degraded_types.iter().any(|t| t == btype) {
                            degraded_types.push(btype.to_string());
                        }
                    } else {
                        results.push(json!({"index": index, "type": btype, "ok": true, "error": Value::Null}));
                    }
                }
            }
        }

        if op == "finalize" {
            let state_vars = parsed
                .get("state")
                .and_then(Value::as_object)
                .map(|m| m.len())
                .unwrap_or(0);
            let computed_vars = parsed
                .get("computed")
                .and_then(Value::as_object)
                .map(|m| m.len())
                .unwrap_or(0);
            let refs = parsed
                .get("sources")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            return json!({
                "status": "OK",
                "blocks": blocks_arr.len(),
                "blockTypes": Value::Object(block_types),
                "repairedTypes": [],
                "degradedTypes": degraded_types,
                "refs": refs,
                "computedRefs": 0,
                "stateVars": state_vars,
                "computedVars": computed_vars,
            });
        }

        let mut warnings = Vec::new();
        let num_count = count_inline_numbers(&parsed);
        if num_count > 400 {
            warnings.push(format!(
                "Payload contains {num_count} inline numbers (recommended <= 400); prefer `dataSource` for long series to prevent truncation."
            ));
        }

        return json!({
            "status": "OK",
            "ok": all_ok,
            "blocks": results,
            "diagnostics": diagnostics,
            "warnings": warnings,
        });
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
        let stored_price = row
            .try_get::<Option<f64>, _>("price")
            .ok()
            .flatten()
            .filter(|p| p.is_finite() && *p > 0.0);
        if let Some(price) = stored_price {
            let market_id: String = row.try_get("market").unwrap_or_default();
            let updated_raw = row.try_get::<Option<String>, _>("updatedAt").ok().flatten();
            let is_fresh = updated_raw
                .as_deref()
                .and_then(parse_ms)
                .map(|ts| now_ms() - ts < STORED_QUOTE_FRESH_MS)
                .unwrap_or(false);
            let mut out = Map::new();
            out.insert("status".into(), json!("OK"));
            out.insert("symbol".into(), json!(row.try_get::<String, _>("symbol").unwrap_or_default()));
            out.insert("name".into(), row.try_get::<Option<String>, _>("name").ok().flatten().map(Value::String).unwrap_or(Value::Null));
            out.insert("market".into(), json!(market_id));
            out.insert("exchange".into(), row.try_get::<Option<String>, _>("exchange").ok().flatten().map(Value::String).unwrap_or(Value::Null));
            out.insert("marketCap".into(), row.try_get::<Option<f64>, _>("marketCap").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
            out.insert("volume".into(), row.try_get::<Option<f64>, _>("volume").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
            // When the stored JDdS row is older than 60s, perform a bounded
            // pure-Rust live read-through (15s cache, no Python spawn), falling
            // back honestly to the stored row if the upstream is unreachable.
            if !is_fresh {
                if let Some(live) = crate::live_quote::get_live_quote(&symbol, &market_id).await {
                    out.insert("currency".into(), json!(live.currency.unwrap_or_else(|| crate::global_overview::market_currency(&market_id).to_string())));
                    out.insert("provider".into(), json!("yahoo"));
                    out.insert("price".into(), json!(live.price));
                    out.insert("changePct".into(), live.change_pct.map(|v| json!(v)).unwrap_or(Value::Null));
                    out.insert("observationTime".into(), json!(iso_from_ms(live.at)));
                    out.insert("observationSource".into(), json!("live"));
                    return Value::Object(out);
                }
            }
            out.insert("currency".into(), json!(crate::global_overview::market_currency(&market_id)));
            out.insert("provider".into(), row.try_get::<Option<String>, _>("source").ok().flatten().map(Value::String).unwrap_or(Value::Null));
            out.insert("price".into(), json!(price));
            out.insert("changePct".into(), row.try_get::<Option<f64>, _>("changePct").ok().flatten().map(|v| json!(v)).unwrap_or(Value::Null));
            out.insert(
                "observationTime".into(),
                updated_raw
                    .map(|s| json!(iso_z(&s)))
                    .unwrap_or(Value::Null),
            );
            out.insert("observationSource".into(), json!("JDDS"));
            return Value::Object(out);
        }
    }
    // Fast path: pure-Rust Yahoo v8 chart read-through (15s shared cache +
    // in-flight dedup, zero Python subprocess spawn).
    let live_market = if market.is_empty() { "US" } else { market.as_str() };
    if let Some(q) = crate::live_quote::get_live_quote(&symbol, live_market).await {
        return json!({
            "status": "OK",
            "symbol": symbol,
            "market": live_market,
            "price": q.price,
            "changePct": q.change_pct,
            "currency": q.currency.unwrap_or_else(|| crate::global_overview::market_currency(live_market).to_string()),
            "provider": "yahoo",
            "observationSource": "live",
            "observationTime": iso_from_ms(q.at),
        });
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

fn resolve_asset_class(
    raw_asset_class: Option<&str>,
    security_type: Option<&str>,
    market_id: &str,
) -> String {
    let haystack = format!(
        "{} {}",
        security_type.unwrap_or(""),
        raw_asset_class.unwrap_or("")
    )
    .to_lowercase();
    if haystack.contains("crypto")
        || haystack.contains("token")
        || haystack.contains("erc-20")
        || haystack.contains("bep-20")
    {
        return "crypto".to_string();
    }
    if haystack.contains("etf") {
        return "etf".to_string();
    }
    if haystack.contains("mutual fund")
        || haystack.contains("closed-end")
        || haystack.contains("fund")
        || haystack.contains("reit")
        || haystack.contains("trust")
        || haystack.contains("modaraba")
    {
        return "fund".to_string();
    }
    if haystack.contains("bond")
        || haystack.contains("debt")
        || haystack.contains("sukuk")
        || haystack.contains("note")
    {
        return "bond".to_string();
    }
    if haystack.contains("stock")
        || haystack.contains("equity")
        || haystack.contains("common")
        || haystack.contains("preferred")
        || haystack.contains("adr")
        || haystack.contains("warrant")
    {
        return "equity".to_string();
    }
    if haystack.contains("index") {
        return "index".to_string();
    }
    if haystack.contains("forex") || haystack.contains("currency") || haystack.trim() == "fx" {
        return "fx".to_string();
    }
    if haystack.contains("commodit") {
        return "commodity".to_string();
    }
    if haystack.contains("future") || haystack.contains("option") || haystack.contains("derivative") {
        return "derivative".to_string();
    }
    match market_id.to_uppercase().as_str() {
        "CRYPTO" => "crypto".to_string(),
        "FX" => "fx".to_string(),
        // A JDdS Asset row with no securityType/assetClass is still a listed
        // equity/fund instrument (most US rows previously stored null + null).
        // The former TS identity resolver returned "other", which the Python
        // bridge mapped to equity; returning equity directly keeps that route.
        _ => "equity".to_string(),
    }
}

fn catalog_snapshot(symbol: &str, market_hint: &str) -> Option<Value> {
    const CATALOG_RAW: &str = include_str!("stocks_catalog.json");
    static CATALOG: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    let catalog = CATALOG.get_or_init(|| serde_json::from_str(CATALOG_RAW).unwrap_or_else(|_| json!({})));
    let wanted = market_hint.trim().to_uppercase();
    let seeds = catalog.get("seeds")?.as_array()?;
    for seed in seeds {
        let market = seed.get("id").and_then(Value::as_str).unwrap_or("");
        if !wanted.is_empty() && wanted != market.to_uppercase() && wanted != "US" {
            continue;
        }
        let Some(symbols) = seed.get("symbols").and_then(Value::as_array) else {
            continue;
        };
        if let Some(entry) = symbols.iter().find(|row| {
            row.get("symbol")
                .and_then(Value::as_str)
                .map(|s| s.eq_ignore_ascii_case(symbol))
                .unwrap_or(false)
        }) {
            let name = entry.get("name").and_then(Value::as_str);
            let sector = entry.get("sector").and_then(Value::as_str);
            let industry = entry.get("industry").and_then(Value::as_str);
            let security_type = entry
                .get("securityType")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    if sector.unwrap_or("").to_lowercase().contains("index fund")
                        || name.unwrap_or("").to_uppercase().contains("ETF")
                        || name.unwrap_or("").to_uppercase().contains("TRUST")
                    {
                        Some("ETF".to_string())
                    } else {
                        Some("Stock".to_string())
                    }
                });
            let asset_class = resolve_asset_class(None, security_type.as_deref(), market);
            return Some(json!({
                "status": "OK",
                "symbol": symbol.to_uppercase(),
                "name": name,
                "sector": sector,
                "industry": industry,
                "securityType": security_type,
                "assetClass": asset_class,
                "country": market,
                "market": market,
                "exchange": Value::Null,
                "currency": crate::global_overview::market_currency(market),
                "instrumentId": format!("{}:{}", market, symbol.to_uppercase()),
                "priceSource": Value::Null,
                "price": Value::Null,
                "served": "identity",
                "identityOnly": true,
                "observationTime": Value::Null,
                "observationSource": "unknown",
            }));
        }
    }
    None
}

fn market_data_symbol_identity(symbol: &str, market_hint: &str) -> Option<Value> {
    let upper = symbol.trim().to_uppercase();
    let is_index = upper.starts_with('^');
    let is_fx_index = upper.starts_with("DX-");
    let is_future_like = upper
        .find('=')
        .map(|i| i > 0 && upper.len() == i + 2 && upper.as_bytes()[i] == b'=')
        .unwrap_or(false)
        && upper.chars().last().map(|c| c.is_ascii_alphabetic()).unwrap_or(false);
    if !is_index && !is_future_like && !is_fx_index {
        return None;
    }
    let (asset_class, market) = if is_index {
        ("index", if market_hint.is_empty() { "US" } else { market_hint })
    } else if is_future_like {
        ("commodity", if market_hint.is_empty() { "US" } else { market_hint })
    } else {
        ("fx", "FX")
    };
    let market = market.to_uppercase();
    Some(json!({
        "status": "OK",
        "symbol": upper,
        "name": Value::Null,
        "sector": Value::Null,
        "industry": Value::Null,
        "securityType": asset_class,
        "assetClass": asset_class,
        "country": market,
        "market": market,
        "exchange": Value::Null,
        "currency": if asset_class == "fx" { "USD" } else if asset_class == "commodity" { "USD" } else { "USD" },
        "instrumentId": format!("{}:{}", market, upper),
        "priceSource": Value::Null,
        "price": Value::Null,
        "served": "identity",
        "identityOnly": true,
        "observationTime": Value::Null,
        "observationSource": "unknown",
    }))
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
        if let Some(snapshot) = market_data_symbol_identity(&symbol, &market) {
            return snapshot;
        }
        if let Some(snapshot) = catalog_snapshot(&symbol, &market) {
            return snapshot;
        }
        return unavailable_class("not_found", format!("no asset {symbol} in JDDS"));
    };
    let market_id: String = row.try_get("marketId").unwrap_or_default();
    let price: Option<f64> = row.try_get("price").ok().flatten();
    let raw_security_type: Option<String> = row.try_get::<Option<String>, _>("securityType").ok().flatten();
    let raw_asset_class: Option<String> = row.try_get::<Option<String>, _>("assetClass").ok().flatten();
    let asset_class = resolve_asset_class(
        raw_asset_class.as_deref(),
        raw_security_type.as_deref(),
        &market_id,
    );
    json!({
        "status": "OK",
        "symbol": row.try_get::<String, _>("symbol").unwrap_or_default(),
        "name": row.try_get::<Option<String>, _>("name").ok().flatten(),
        "sector": row.try_get::<Option<String>, _>("sector").ok().flatten(),
        "industry": row.try_get::<Option<String>, _>("industry").ok().flatten(),
        "securityType": raw_security_type,
        "assetClass": asset_class,
        "country": row.try_get::<Option<String>, _>("country").ok().flatten(),
        "market": market_id,
        "exchange": row.try_get::<Option<String>, _>("exchange").ok().flatten(),
        "currency": crate::global_overview::market_currency(&row.try_get::<String, _>("marketId").unwrap_or_default()),
        "instrumentId": format!(
            "{}:{}",
            row.try_get::<String, _>("marketId").unwrap_or_default(),
            row.try_get::<String, _>("symbol").unwrap_or_default()
        ),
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

async fn web_search_cap(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let query = str_param(params, "query");
    if query.is_empty() {
        return unavailable_class("invalid_request", "query is required");
    }
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(8)
        .clamp(1, 20) as usize;
    let (providers, _has_keyed) = configured_search_providers(pool).await;
    let outcome = search_web(&providers, &query, limit).await;
    if outcome.results.is_empty() {
        return json!({
            "status": "UNAVAILABLE",
            "failureClass": "no_data",
            "error": "no search results returned",
            "provider": outcome.provider,
            "diagnostics": outcome.diagnostics,
            "results": [],
        });
    }
    json!({
        "status": "OK",
        "query": query,
        "provider": outcome.provider,
        "results": outcome.results.into_iter().map(|r| json!({
            "title": r.title,
            "url": r.url,
            "snippet": r.snippet,
            "publishedAt": r.published_at,
        })).collect::<Vec<_>>(),
    })
}

async fn journal_trades_cap(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let profile_id = match crate::journal_trades::guest_profile(pool).await {
        Ok(id) => id,
        Err(err) => return unavailable_class("source_failure", format!("journal profile unavailable: {err}")),
    };
    let rows = match crate::journal_trades::list_trade_rows(pool, &profile_id).await {
        Ok(rows) => rows,
        Err(err) => return unavailable_class("source_failure", format!("journal trades unavailable: {err}")),
    };
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(100)
        .clamp(1, 500) as usize;
    let symbol_filter = str_param(params, "symbol").to_uppercase();
    let filtered: Vec<Value> = rows
        .into_iter()
        .filter(|row| {
            if symbol_filter.is_empty() {
                return true;
            }
            row.get("symbol")
                .and_then(Value::as_str)
                .map(|s| s.eq_ignore_ascii_case(&symbol_filter))
                .unwrap_or(false)
        })
        .take(limit)
        .collect();
    let count = filtered.len();
    json!({
        "status": "OK",
        "count": count,
        "trades": filtered,
    })
}

async fn mcp_secret_resolve_cap(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let name = str_param(params, "name");
    if name.is_empty() {
        return unavailable_class("invalid_request", "name is required");
    }
    match crate::harness_mcp_secrets::read_vault_secret(pool, &name).await {
        Ok(Some(value)) => json!({
            "status": "OK",
            "name": name,
            "value": value,
        }),
        Ok(None) => unavailable_class("not_found", format!("MCP secret \"{name}\" is not stored")),
        Err(err) => unavailable_class("source_failure", err),
    }
}

async fn sec_filing_list_cap(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let symbol = str_param(params, "symbol").to_uppercase();
    if symbol.is_empty() {
        return unavailable_class("invalid_request", "symbol is required");
    }
    let market = {
        let m = str_param(params, "market").to_uppercase();
        if m.is_empty() { "US".to_string() } else { m }
    };
    if market != "US" {
        return unavailable_class(
            "not_covered",
            format!("SEC EDGAR covers US issuers only; \"{market}\" is not supported"),
        );
    }
    let form_filter = str_param(params, "form").to_uppercase();
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(50)
        .clamp(1, 200) as usize;
    let cik_map = match crate::stock_filings::load_cik_map(pool).await {
        Ok(m) => m,
        Err(err) => return unavailable_class("source_failure", err),
    };
    let Some(cik) = cik_map.get(&symbol).copied().filter(|c| *c > 0).map(|c| c as u64) else {
        return unavailable_class("not_found", format!("{symbol} has no SEC CIK"));
    };
    let client = crate::safe_http::shared_client();
    let ua = "BlackEclipse/1.0 (research@blackeclipse.local)";
    let url = format!("https://data.sec.gov/submissions/CIK{cik:010}.json");
    let sub_resp = match client
        .get(&url)
        .header("user-agent", ua)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => return unavailable_class("source_failure", format!("SEC submissions HTTP {}", r.status().as_u16())),
        Err(_) => return unavailable_class("source_failure", "SEC submissions feed could not be read"),
    };
    let sub: Value = match sub_resp.json().await {
        Ok(v) => v,
        Err(_) => return unavailable_class("source_failure", "SEC submissions feed returned invalid JSON"),
    };
    let recent = sub.get("filings").and_then(|f| f.get("recent")).and_then(Value::as_object);
    let Some(recent) = recent else {
        return unavailable_class("no_data", format!("no recent SEC filings for {symbol}"));
    };
    let forms = recent.get("form").and_then(Value::as_array);
    let filed = recent.get("filingDate").and_then(Value::as_array);
    let report = recent.get("reportDate").and_then(Value::as_array);
    let acc = recent.get("accessionNumber").and_then(Value::as_array);
    let doc = recent.get("primaryDocument").and_then(Value::as_array);
    let total = forms.map(|a| a.len()).unwrap_or(0);
    let mut filings = Vec::new();
    for i in 0..total {
        if filings.len() >= limit {
            break;
        }
        let form = forms.and_then(|a| a.get(i)).and_then(Value::as_str).unwrap_or("");
        if !form_filter.is_empty() && !form.eq_ignore_ascii_case(&form_filter) {
            continue;
        }
        let accession = acc.and_then(|a| a.get(i)).and_then(Value::as_str).unwrap_or("");
        let primary_doc = doc.and_then(|a| a.get(i)).and_then(Value::as_str).unwrap_or("");
        let filing_url = if !accession.is_empty() && !primary_doc.is_empty() {
            let acc_no_dash = accession.replace('-', "");
            Some(format!("https://www.sec.gov/Archives/edgar/data/{cik}/{acc_no_dash}/{primary_doc}"))
        } else {
            None
        };
        filings.push(json!({
            "form": form,
            "filingDate": filed.and_then(|a| a.get(i)).and_then(Value::as_str),
            "reportDate": report.and_then(|a| a.get(i)).and_then(Value::as_str),
            "accessionNumber": if accession.is_empty() { None } else { Some(accession) },
            "primaryDocument": if primary_doc.is_empty() { None } else { Some(primary_doc) },
            "url": filing_url,
        }));
    }
    let count = filings.len();
    json!({
        "status": "OK",
        "symbol": symbol,
        "market": "US",
        "cik": format!("{cik:010}"),
        "source": "sec_edgar",
        "count": count,
        "filings": filings,
    })
}

fn strip_html_text(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut in_tag = false;
    let mut in_skip = false;
    let mut tag_buf = String::new();
    for ch in raw.chars() {
        if out.len() >= max_chars {
            break;
        }
        if in_tag {
            if ch == '>' {
                let lower = tag_buf.trim().to_ascii_lowercase();
                if lower.starts_with("script") || lower.starts_with("style") {
                    in_skip = true;
                } else if lower.starts_with("/script") || lower.starts_with("/style") {
                    in_skip = false;
                }
                tag_buf.clear();
                in_tag = false;
                if !in_skip && !out.ends_with(' ') && !out.is_empty() {
                    out.push(' ');
                }
            } else if tag_buf.len() < 32 {
                tag_buf.push(ch);
            }
            continue;
        }
        if ch == '<' {
            in_tag = true;
            continue;
        }
        if !in_skip {
            if ch.is_whitespace() {
                if !out.ends_with(' ') && !out.is_empty() {
                    out.push(' ');
                }
            } else {
                out.push(ch);
            }
        }
    }
    out.trim().to_string()
}

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async fn web_fetch_cap(params: &Map<String, Value>) -> Value {
    let url = str_param(params, "url");
    if url.is_empty() {
        return unavailable_class("invalid_request", "url is required");
    }
    let max_chars = params
        .get("maxChars")
        .or_else(|| params.get("max_chars"))
        .and_then(Value::as_u64)
        .unwrap_or(24_000)
        .clamp(500, 100_000) as usize;
    let headers = [
        ("user-agent", BROWSER_UA),
        ("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
        ("accept-language", "en-US,en;q=0.9"),
    ];
    let resp = match crate::safe_http::safe_get(&url, 15_000, 2 * 1024 * 1024, &headers).await {
        Ok(r) => r,
        Err(err) => return unavailable_class("source_failure", err),
    };
    if resp.status >= 400 {
        return unavailable_class("source_failure", format!("HTTP {}", resp.status));
    }
    let content_type = resp
        .headers
        .get("content-type")
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let text = if content_type.contains("html") || resp.text.trim_start().starts_with('<') {
        strip_html_text(&resp.text, max_chars)
    } else {
        resp.text.chars().take(max_chars).collect()
    };
    let text_len = text.len();
    json!({
        "status": "OK",
        "url": url,
        "httpStatus": resp.status,
        "contentType": content_type,
        "chars": text_len,
        "text": text,
    })
}

async fn macro_series_cap(params: &Map<String, Value>) -> Value {
    let series = str_param(params, "series")
        .if_empty_or_else(|| str_param(params, "id"))
        .if_empty_or_else(|| str_param(params, "symbol"))
        .to_uppercase();
    if series.is_empty() || !series.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return unavailable_class("invalid_request", "valid FRED series id is required");
    }
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(120)
        .clamp(1, 2_000) as usize;
    let url = format!("https://fred.stlouisfed.org/graph/fredgraph.csv?id={series}");
    let resp = match crate::safe_http::safe_get(&url, 10_000, 4 * 1024 * 1024, &[]).await {
        Ok(r) => r,
        Err(err) => return unavailable_class("source_failure", err),
    };
    if resp.status >= 400 {
        return unavailable_class("source_failure", format!("FRED HTTP {}", resp.status));
    }
    let mut observations = Vec::new();
    for line in resp.text.lines().skip(1) {
        let mut parts = line.split(',');
        let Some(date) = parts.next().map(str::trim) else { continue };
        let Some(raw_val) = parts.next().map(str::trim) else { continue };
        if date.is_empty() || raw_val.is_empty() || raw_val == "." {
            continue;
        }
        if let Ok(val) = raw_val.parse::<f64>() {
            observations.push(json!({ "date": date, "value": val }));
        }
    }
    if observations.is_empty() {
        return unavailable_class("no_data", format!("no FRED observations for {series}"));
    }
    let start = observations.len().saturating_sub(limit);
    let tail: Vec<Value> = observations.into_iter().skip(start).collect();
    let count = tail.len();
    json!({
        "status": "OK",
        "series": series,
        "provider": "fred",
        "count": count,
        "observations": tail,
    })
}

async fn news_search_cap(pool: &sqlx::SqlitePool, params: &Map<String, Value>) -> Value {
    let query = str_param(params, "query");
    if !query.is_empty() {
        let mut scoped = params.clone();
        scoped.insert("query".into(), json!(format!("{query} news")));
        let web = web_search_cap(pool, &scoped).await;
        if web.get("status").and_then(Value::as_str) == Some("OK") {
            return web;
        }
    }
    news(pool, params).await
}

async fn crypto_market_data_cap(params: &Map<String, Value>) -> Value {
    let vs = {
        let v = str_param(params, "vsCurrency").to_lowercase();
        if v.is_empty() { "usd".to_string() } else { v }
    };
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .clamp(1, 100);
    let url = format!(
        "https://api.coingecko.com/api/v3/coins/markets?vs_currency={vs}&order=market_cap_desc&per_page={limit}&page=1&sparkline=false"
    );
    let resp = match crate::safe_http::safe_get(&url, 10_000, 2 * 1024 * 1024, &[("user-agent", "BlackEclipse/1.0")]).await {
        Ok(r) => r,
        Err(err) => return unavailable_class("source_failure", err),
    };
    if resp.status >= 400 {
        return unavailable_class("source_failure", format!("CoinGecko HTTP {}", resp.status));
    }
    let parsed: Value = match serde_json::from_str(&resp.text) {
        Ok(v) => v,
        Err(_) => return unavailable_class("source_failure", "CoinGecko returned invalid JSON"),
    };
    let Some(items) = parsed.as_array() else {
        return unavailable_class("no_data", "CoinGecko returned unexpected payload");
    };
    let symbol_filter = str_param(params, "symbol").to_lowercase();
    let coins: Vec<Value> = items
        .iter()
        .filter(|c| {
            if symbol_filter.is_empty() {
                return true;
            }
            c.get("symbol")
                .and_then(Value::as_str)
                .map(|s| s.eq_ignore_ascii_case(&symbol_filter))
                .unwrap_or(false)
                || c.get("id")
                    .and_then(Value::as_str)
                    .map(|s| s.eq_ignore_ascii_case(&symbol_filter))
                    .unwrap_or(false)
        })
        .cloned()
        .collect();
    if coins.is_empty() {
        return unavailable_class("no_data", "no matching crypto market data returned");
    }
    let count = coins.len();
    json!({
        "status": "OK",
        "provider": "coingecko",
        "vsCurrency": vs,
        "count": count,
        "coins": coins,
    })
}

trait StrFallback {
    fn if_empty_or_else<F: FnOnce() -> String>(self, f: F) -> String;
}

impl StrFallback for String {
    fn if_empty_or_else<F: FnOnce() -> String>(self, f: F) -> String {
        if self.is_empty() { f() } else { self }
    }
}

async fn provider_key_status_cap(db: &JddsDb) -> Value {
    let keys = crate::provider_vault::list_provider_key_status(db).await;
    json!({
        "status": "OK",
        "keys": keys,
    })
}

async fn coverage_cap(pool: &sqlx::SqlitePool) -> Value {
    let rows = sqlx::query(
        "SELECT m.id AS id, m.country AS country, m.exchange AS exchange, m.enabled AS enabled, \
         COUNT(a.id) AS assets \
         FROM Market m LEFT JOIN Asset a ON a.marketId = m.id AND a.isActive = 1 \
         GROUP BY m.id ORDER BY m.id ASC",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    let markets: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "market": r.try_get::<String, _>("id").unwrap_or_default(),
                "country": r.try_get::<Option<String>, _>("country").ok().flatten(),
                "exchange": r.try_get::<Option<String>, _>("exchange").ok().flatten(),
                "enabled": r.try_get::<i64, _>("enabled").unwrap_or(1) != 0,
                "assets": r.try_get::<i64, _>("assets").unwrap_or(0),
            })
        })
        .collect();
    json!({
        "status": "OK",
        "markets": markets,
        "filings": ["US", "PK"],
        "capabilities": CAPABILITIES.as_slice(),
    })
}

async fn dispatch(state: &DataBridgeState, capability: &str, params: &Map<String, Value>) -> Value {
    let pool = state.db.pool();
    match capability {
        "response_contract" => response_contract(params),
        "world_events" => world_events(pool, params).await,
        "news" => news(pool, params).await,
        "source_health" | "research_health" => source_health(pool).await,
        "provider_key_status" => provider_key_status_cap(&state.db).await,
        "coverage" | "capability_matrix" => coverage_cap(pool).await,
        "fundamentals" => fundamentals(pool, params).await,
        "financial_statements" => financial_statements(pool, params).await,
        "live_quote" => live_quote(pool, params).await,
        "market_snapshot" => market_snapshot(pool, params).await,
        "price_history" => price_history(params).await,
        "market_data" => crate::market_data::fetch_market_data(pool, params).await,
        "custom_dataset_records" => crate::datasets::custom_dataset_records(pool, params).await,
        "web_search" => web_search_cap(pool, params).await,
        "web_fetch" => web_fetch_cap(params).await,
        "news_search" => news_search_cap(pool, params).await,
        "macro_series" => macro_series_cap(params).await,
        "crypto_market_data" => crypto_market_data_cap(params).await,
        "journal_trades" => journal_trades_cap(pool, params).await,
        "mcp_secret_resolve" => mcp_secret_resolve_cap(pool, params).await,
        "sec_filings" | "sec_filing_list" => sec_filing_list_cap(pool, params).await,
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
        sqlx::query("INSERT INTO Price (assetId, price, changePct, marketCap, volume, peRatio, forwardPE, dividendYield, eps, beta, source, updatedAt) VALUES ('a1',190.5,1.25,2950000000000,52000000,30.1,28.5,0.55,6.42,1.3,'yfinance',?1)")
            .bind(iso_from_ms(now_ms()))
            .execute(db.pool()).await.unwrap();
        (db, path)
    }

    async fn post_json(base: &str, body: Value, origin: &str) -> (StatusCode, Value) {
        let client = crate::safe_http::shared_client();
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

        let (status, body) = post_json(&base, json!({"capability": "research_health", "params": {}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["sources"][0]["successCount"], 4);

        let (status, body) = post_json(&base, json!({"capability": "coverage", "params": {}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "OK");
        assert_eq!(body["markets"][0]["market"], "US");

        // response_contract validate (valid, invalid field, malformed JSON) & finalize
        let valid_md = "Verdict.\n```eclipse-response\n{\"blocks\":[{\"type\":\"markdown\",\"markdown\":\"Hello\"},{\"type\":\"callout\",\"tone\":\"info\",\"markdown\":\"Note\"}]}\n```";
        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "validate", "markdown": valid_md}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "OK");
        assert_eq!(body["ok"], true);
        assert_eq!(body["blocks"].as_array().unwrap().len(), 2);

        let bad_md = "```eclipse-response\n{\"blocks\":[{\"type\":\"callout\",\"tone\":\"bogus\",\"markdown\":\"x\"},{\"type\":\"heading\"}]}\n```";
        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "validate", "markdown": bad_md}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], false);
        assert_eq!(body["blocks"][0]["ok"], false);
        assert_eq!(body["blocks"][1]["ok"], false);

        let syntax_md = "```eclipse-response\n{\"blocks\":[}\n```";
        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "validate", "markdown": syntax_md}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], false);
        assert!(body["error"].as_str().unwrap().contains("malformed JSON"));

        // CRLF + inline backticks inside JSON string + unclosed fence edge cases
        let inline_ticks_md = "````eclipse-response\r\n{\"blocks\":[{\"type\":\"markdown\",\"markdown\":\"```py\\nprint(1)\\n```\"}]}\r\n````";
        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "validate", "markdown": inline_ticks_md}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);

        let unclosed_md = "```eclipse-response\n{\"blocks\":[{\"type\":\"markdown\"";
        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "validate", "markdown": unclosed_md}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], false);
        assert!(body["error"].as_str().unwrap().contains("malformed JSON"));

        let (status, body) = post_json(&base, json!({"capability": "response_contract", "params": {"op": "finalize", "markdown": valid_md}}), &base).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["blocks"], 2);
        assert_eq!(body["blockTypes"]["markdown"], 1);
        assert_eq!(body["blockTypes"]["callout"], 1);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
