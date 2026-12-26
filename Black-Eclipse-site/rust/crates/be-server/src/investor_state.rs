//! Native Investor Eye world-state + map-layer routes:
//! `GET /api/investor-eye/state`, `GET|POST /api/investor-eye/layers/{layer}`.
//!
//! Mirrors `src/lib/investor-eye/state.ts` (assembly/provenance/country
//! summaries), `src/lib/investor-eye/layers.ts` domain layer builders and the
//! former Next routes. Events are read from the JDDS `GeopoliticalEvent` store
//! (written by the ingestion pipeline); market observations reuse the native
//! `investor_markets::build_market_observations` path; source status joins the
//! latest `SourceRun` rows.

use std::collections::HashMap;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::header::{HeaderValue, RETRY_AFTER};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::investor_countries::COUNTRIES;
use crate::investor_events::query_events;
use crate::investor_markets::build_market_observations;
use crate::journal_broker_preview::{check_rate, client_key};
use crate::journal_trades::now_ms;

const ALL_LAYERS: [&str; 22] = [
    "events",
    "markets",
    "conflict",
    "shipping",
    "trade",
    "energy",
    "commodities",
    "chokepoints",
    "ports",
    "ais",
    "economy",
    "weather",
    "fires",
    "companies",
    "risk",
    "portfolio",
    "event-heatmap",
    "datacenters",
    "dams",
    "cables",
    "satellites",
    "flights",
];

const SOURCES: [(&str, &str, &[&str]); 5] = [
    ("gdelt", "GDELT", &["EVENTS"]),
    ("usgs", "USGS (earthquakes)", &["NATURAL_EVENTS"]),
    ("news", "Market News (JDDS)", &["EVENTS"]),
    ("firms", "NASA FIRMS (fires)", &["NATURAL_EVENTS"]),
    ("eonet", "NASA EONET (natural events)", &["NATURAL_EVENTS"]),
];

#[derive(Clone)]
struct InvestorStateState {
    db: JddsDb,
}

pub fn build_investor_state_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/state", get(get_state))
        .route(
            "/api/investor-eye/layers/{layer}",
            get(get_layer).post(post_layer),
        )
        .with_state(InvestorStateState { db })
}

fn iso_now() -> String {
    crate::journal_trades::iso_from_ms(now_ms())
}

fn event_id(event: &Value) -> String {
    event
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| event.get("dedupKey").and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

fn string_array(event: &Value, key: &str) -> Vec<String> {
    event
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn severity_weight(severity: &str) -> f64 {
    match severity {
        "critical" => 1.0,
        "high" => 0.75,
        "medium" => 0.45,
        _ => 0.2,
    }
}

fn parse_event_time(event: &Value) -> Option<i64> {
    event
        .get("publishedAt")
        .and_then(Value::as_str)
        .and_then(crate::journal_trades::parse_ms)
}

fn build_country_summaries(events: &[Value], markets: &[Value]) -> Vec<Value> {
    let mut markets_by_iso: HashMap<String, Vec<Value>> = HashMap::new();
    for m in markets {
        if let Some(iso) = m.get("iso2").and_then(Value::as_str) {
            markets_by_iso
                .entry(iso.to_string())
                .or_default()
                .push(m.clone());
        }
    }
    let mut by_iso: HashMap<String, (i64, Option<i64>, Option<String>)> = HashMap::new();
    for event in events {
        let published = event.get("publishedAt").and_then(Value::as_str).map(str::to_string);
        let ts = parse_event_time(event);
        for iso in string_array(event, "countries") {
            let entry = by_iso.entry(iso).or_insert((0, None, None));
            entry.0 += 1;
            if let Some(ts) = ts {
                if entry.1.map(|cur| ts > cur).unwrap_or(true) {
                    entry.1 = Some(ts);
                    entry.2 = published.clone();
                }
            } else if entry.2.is_none() {
                entry.2 = published.clone();
            }
        }
    }
    let mut out: Vec<Value> = Vec::new();
    for def in COUNTRIES {
        let agg = by_iso.get(def.iso2);
        let mkts = markets_by_iso.get(def.iso2).cloned().unwrap_or_default();
        if agg.is_none() && mkts.is_empty() {
            continue;
        }
        let mut obj = Map::new();
        obj.insert("iso2".into(), json!(def.iso2));
        obj.insert("iso3".into(), json!(def.iso3));
        obj.insert("name".into(), json!(def.name));
        obj.insert("region".into(), json!(def.region));
        obj.insert("lon".into(), json!(def.lon));
        obj.insert("lat".into(), json!(def.lat));
        obj.insert("eventCount".into(), json!(agg.map(|a| a.0).unwrap_or(0)));
        if let Some(last) = agg.and_then(|a| a.2.clone()) {
            obj.insert("lastEventAt".into(), json!(last));
        }
        obj.insert("markets".into(), Value::Array(mkts));
        out.push(Value::Object(obj));
    }
    out.sort_by(|a, b| {
        let ca = a.get("eventCount").and_then(Value::as_i64).unwrap_or(0);
        let cb = b.get("eventCount").and_then(Value::as_i64).unwrap_or(0);
        cb.cmp(&ca).then_with(|| {
            a.get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b.get("name").and_then(Value::as_str).unwrap_or("").to_lowercase())
        })
    });
    out
}

fn status_sources(pool: &sqlx::SqlitePool, runs: &[Value]) -> Vec<Value> {
    let _ = pool;
    SOURCES
        .iter()
        .map(|(id, name, caps)| {
            let run = runs
                .iter()
                .find(|r| r.get("source").and_then(Value::as_str) == Some(*id));
            let status = run.and_then(|r| r.get("status")).and_then(Value::as_str);
            let error = run.and_then(|r| r.get("error")).and_then(Value::as_str);
            let state = match run {
                None => "configured",
                Some(_) if status == Some("rate_limited") => "rate_limited",
                Some(_) if error.map(|e| !e.is_empty()).unwrap_or(false) => "error",
                Some(_) => "available",
            };
            let mut obj = Map::new();
            obj.insert("id".into(), json!(id));
            obj.insert("name".into(), json!(name));
            obj.insert("capabilities".into(), json!(caps));
            obj.insert("requiresCredentials".into(), json!(false));
            obj.insert("state".into(), json!(state));
            if let Some(run) = run {
                if error.map(|e| e.is_empty()).unwrap_or(true) {
                    if let Some(finished) = run.get("finishedAt").and_then(Value::as_str) {
                        obj.insert("lastSuccess".into(), json!(finished));
                    }
                }
                if let Some(err) = error.filter(|e| !e.is_empty()) {
                    obj.insert("lastError".into(), json!(err));
                }
                if let Some(lat) = run.get("latencyMs").and_then(Value::as_i64) {
                    obj.insert("latencyMs".into(), json!(lat));
                }
                if let Some(rec) = run.get("recordsAccepted").and_then(Value::as_i64) {
                    obj.insert("recordsLastRun".into(), json!(rec));
                }
            }
            Value::Object(obj)
        })
        .collect()
}

async fn latest_runs(pool: &sqlx::SqlitePool) -> Vec<Value> {
    let rows = sqlx::query(
        "SELECT source, status, error, finishedAt, latencyMs, recordsAccepted \
         FROM SourceRun ORDER BY startedAt DESC LIMIT 60",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    rows.iter()
        .map(|r| {
            json!({
                "source": r.try_get::<String, _>("source").unwrap_or_default(),
                "status": r.try_get::<Option<String>, _>("status").ok().flatten(),
                "error": r.try_get::<Option<String>, _>("error").ok().flatten(),
                "finishedAt": r.try_get::<Option<String>, _>("finishedAt").ok().flatten(),
                "latencyMs": r.try_get::<Option<i64>, _>("latencyMs").ok().flatten(),
                "recordsAccepted": r.try_get::<Option<i64>, _>("recordsAccepted").ok().flatten(),
            })
        })
        .collect()
}

fn freshness_label(provenance: &str, updated_at: Option<&str>) -> String {
    if provenance == "UNAVAILABLE" {
        return "DATA UNAVAILABLE".to_string();
    }
    let Some(updated_at) = updated_at else {
        return provenance.to_string();
    };
    let Some(ts) = crate::journal_trades::parse_ms(updated_at) else {
        return provenance.to_string();
    };
    let age_sec = ((now_ms() - ts) as f64 / 1000.0).round().max(0.0) as i64;
    if age_sec < 90 {
        return format!("UPDATED {age_sec}s AGO");
    }
    let mins = (age_sec as f64 / 60.0).round() as i64;
    if mins < 60 {
        return format!("UPDATED {mins}m AGO");
    }
    let date = &updated_at[..updated_at.len().min(16)];
    let hhmm = date.get(11..16).unwrap_or("");
    format!("{provenance} · {hhmm} UTC")
}

pub(crate) fn build_state_payload(
    hours: f64,
    events: Vec<Value>,
    markets: Vec<Value>,
    market_provenance: &str,
    runs: &[Value],
) -> Value {
    let generated_at = iso_now();
    let provenance = if !events.is_empty() {
        "LIVE"
    } else if market_provenance != "UNAVAILABLE" {
        market_provenance
    } else {
        "UNAVAILABLE"
    };
    let countries = build_country_summaries(&events, &markets);
    let updated_at = if provenance == "UNAVAILABLE" { None } else { Some(generated_at.as_str()) };
    let status = json!({
        "provenance": provenance,
        "updatedAt": updated_at,
        "label": freshness_label(provenance, updated_at),
        "sources": status_sources_dummy(runs),
    });
    json!({
        "generatedAt": generated_at,
        "windowHours": hours,
        "events": events,
        "countries": countries,
        "markets": markets,
        "status": status,
        "eventsUnavailable": provenance == "UNAVAILABLE",
        "lastKnownAt": Value::Null,
    })
}

fn status_sources_dummy(runs: &[Value]) -> Vec<Value> {
    SOURCES
        .iter()
        .map(|(id, name, caps)| {
            let run = runs.iter().find(|r| r.get("source").and_then(Value::as_str) == Some(*id));
            let status = run.and_then(|r| r.get("status")).and_then(Value::as_str);
            let error = run.and_then(|r| r.get("error")).and_then(Value::as_str);
            let state = match run {
                None => "configured",
                Some(_) if status == Some("rate_limited") => "rate_limited",
                Some(_) if error.map(|e| !e.is_empty()).unwrap_or(false) => "error",
                Some(_) => "available",
            };
            let mut obj = Map::new();
            obj.insert("id".into(), json!(id));
            obj.insert("name".into(), json!(name));
            obj.insert("capabilities".into(), json!(caps));
            obj.insert("requiresCredentials".into(), json!(false));
            obj.insert("state".into(), json!(state));
            if let Some(run) = run {
                if error.map(|e| e.is_empty()).unwrap_or(true) {
                    if let Some(finished) = run.get("finishedAt").and_then(Value::as_str) {
                        obj.insert("lastSuccess".into(), json!(finished));
                    }
                }
                if let Some(err) = error.filter(|e| !e.is_empty()) {
                    obj.insert("lastError".into(), json!(err));
                }
                if let Some(lat) = run.get("latencyMs").and_then(Value::as_i64) {
                    obj.insert("latencyMs".into(), json!(lat));
                }
                if let Some(rec) = run.get("recordsAccepted").and_then(Value::as_i64) {
                    obj.insert("recordsLastRun".into(), json!(rec));
                }
            }
            Value::Object(obj)
        })
        .collect()
}

pub(crate) async fn assemble_state(db: &JddsDb, hours: f64) -> Value {
    let pool = db.pool();
    let events = query_events(pool, hours, "", "", "", 1500)
        .await
        .unwrap_or_default();
    let (markets, market_provenance) = build_market_observations(db)
        .await
        .unwrap_or_else(|_| (Vec::new(), "UNAVAILABLE"));
    let runs = latest_runs(pool).await;
    let _ = status_sources;
    build_state_payload(hours, events, markets, market_provenance, &runs)
}

fn hours_from(query: &HashMap<String, String>) -> f64 {
    let raw = query
        .get("hours")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n > 0.0)
        .unwrap_or(24.0);
    raw.min(24.0 * 30.0)
}

async fn get_state(
    State(state): State<InvestorStateState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let hours = hours_from(&query);
    // `refresh=1` (the UI refresh button) runs one bounded ingestion cycle
    // before assembling so the caller gets fresh rows on the next refetch.
    if query.get("refresh").map(|v| v == "1").unwrap_or(false) {
        let _ = crate::investor_ingest::run_ingest(&state.db, hours).await;
    }
    let payload = assemble_state(&state.db, hours).await;
    Json(payload).into_response()
}

/* ------------------------------------------------------------ layers */

fn severity_of(event: &Value) -> &str {
    event.get("severity").and_then(Value::as_str).unwrap_or("low")
}

fn channel_hit(event: &Value, channel: &str) -> bool {
    string_array(event, "channels").iter().any(|c| c == channel)
}

fn event_type(event: &Value) -> &str {
    event.get("eventType").and_then(Value::as_str).unwrap_or("")
}

fn category(event: &Value) -> Option<&str> {
    event.get("category").and_then(Value::as_str)
}

struct DomainSpec<'a> {
    id: &'a str,
    name: &'a str,
    types: &'a [&'a str],
    channels: &'a [&'a str],
    requires_commodity: bool,
    category: Option<&'a str>,
    exclude_category: Option<&'a str>,
}

fn domain_layer(spec: &DomainSpec, events: &[Value]) -> Value {
    let subset: Vec<&Value> = events
        .iter()
        .filter(|e| {
            let lon = e.get("lon").and_then(Value::as_f64);
            let lat = e.get("lat").and_then(Value::as_f64);
            if lon.is_none() || lat.is_none() {
                return false;
            }
            if let Some(cat) = spec.category {
                if category(e) != Some(cat) {
                    return false;
                }
            }
            if let Some(cat) = spec.exclude_category {
                if category(e) == Some(cat) {
                    return false;
                }
            }
            if spec.requires_commodity {
                return !string_array(e, "commodities").is_empty();
            }
            spec.types.contains(&event_type(e))
                || spec.channels.iter().any(|c| channel_hit(e, c))
        })
        .collect();
    let data: Vec<Value> = subset
        .iter()
        .map(|e| {
            let mut obj = Map::new();
            obj.insert("id".into(), json!(format!("evt-{}", event_id(e))));
            obj.insert("lon".into(), e.get("lon").cloned().unwrap_or(json!(0)));
            obj.insert("lat".into(), e.get("lat").cloned().unwrap_or(json!(0)));
            obj.insert("value".into(), json!(severity_weight(severity_of(e))));
            obj.insert("label".into(), json!(e.get("title").and_then(Value::as_str).unwrap_or("")));
            obj.insert("severity".into(), json!(severity_of(e)));
            if let Some(g) = e.get("geoMethod").and_then(Value::as_str) {
                obj.insert("geoMethod".into(), json!(g));
            }
            obj.insert("data".into(), (*e).clone());
            Value::Object(obj)
        })
        .collect();
    json!({
        "id": spec.id,
        "name": spec.name,
        "type": "scatter",
        "data": data,
    })
}

fn build_layer(layer_id: &str, state: &Value) -> Option<Value> {
    let events = state.get("events").and_then(Value::as_array).cloned().unwrap_or_default();
    let countries = state.get("countries").and_then(Value::as_array).cloned().unwrap_or_default();
    let layer = match layer_id {
        "conflict" => domain_layer(&DomainSpec { id: "conflict", name: "Conflict", types: &["conflict", "military", "protest"], channels: &["Defense & Aerospace", "Energy"], requires_commodity: false, category: None, exclude_category: None }, &events),
        "shipping" => domain_layer(&DomainSpec { id: "shipping", name: "Shipping", types: &["shipping"], channels: &["Shipping & Logistics"], requires_commodity: false, category: None, exclude_category: None }, &events),
        "energy" => domain_layer(&DomainSpec { id: "energy", name: "Energy", types: &["energy"], channels: &["Energy"], requires_commodity: false, category: None, exclude_category: None }, &events),
        "weather" => domain_layer(&DomainSpec { id: "weather", name: "Earthquakes", types: &["natural_disaster"], channels: &[], requires_commodity: false, category: None, exclude_category: Some("fire") }, &events),
        "fires" => domain_layer(&DomainSpec { id: "fires", name: "Fires", types: &["natural_disaster"], channels: &[], requires_commodity: false, category: Some("fire"), exclude_category: None }, &events),
        "commodities" => domain_layer(&DomainSpec { id: "commodities", name: "Commodities", types: &[], channels: &[], requires_commodity: true, category: None, exclude_category: None }, &events),
        "trade" => {
            let by_iso: HashMap<String, Value> = countries
                .iter()
                .filter_map(|c| c.get("iso2").and_then(Value::as_str).map(|i| (i.to_string(), c.clone())))
                .collect();
            let mut lines: Vec<Value> = Vec::new();
            for e in &events {
                let is_trade = matches!(event_type(e), "trade" | "tariff" | "shipping")
                    || channel_hit(e, "Trade & Tariffs")
                    || channel_hit(e, "Shipping & Logistics");
                if !is_trade {
                    continue;
                }
                let cs = string_array(e, "countries");
                if cs.len() < 2 {
                    continue;
                }
                for i in 0..cs.len() - 1 {
                    let (Some(a), Some(b)) = (by_iso.get(&cs[i]), by_iso.get(&cs[i + 1])) else { continue };
                    let (Some(alon), Some(alat)) = (a.get("lon").and_then(Value::as_f64), a.get("lat").and_then(Value::as_f64)) else { continue };
                    let (Some(blon), Some(blat)) = (b.get("lon").and_then(Value::as_f64), b.get("lat").and_then(Value::as_f64)) else { continue };
                    let key = event_id(e);
                    lines.push(json!({
                        "id": format!("line-{key}-{i}"),
                        "label": e.get("title").and_then(Value::as_str).unwrap_or(""),
                        "data": {
                            "from": [alon, alat],
                            "to": [blon, blat],
                            "fromName": a.get("name").cloned().unwrap_or(Value::Null),
                            "toName": b.get("name").cloned().unwrap_or(Value::Null),
                            "fromIso": a.get("iso2").cloned().unwrap_or(Value::Null),
                            "toIso": b.get("iso2").cloned().unwrap_or(Value::Null),
                            "event": e,
                            "eventKey": key,
                            "relation": "OBSERVED",
                        }
                    }));
                    break;
                }
            }
            json!({"id": "trade", "name": "Trade", "type": "lines", "data": lines})
        }
        "risk" => {
            let max = countries
                .iter()
                .filter_map(|c| c.get("eventCount").and_then(Value::as_i64))
                .max()
                .unwrap_or(0)
                .max(1) as f64;
            let data: Vec<Value> = countries
                .iter()
                .filter(|c| c.get("eventCount").and_then(Value::as_i64).unwrap_or(0) > 0)
                .map(|c| {
                    let count = c.get("eventCount").and_then(Value::as_i64).unwrap_or(0) as f64;
                    let iso = c.get("iso2").and_then(Value::as_str).unwrap_or("");
                    json!({
                        "id": format!("density-{iso}"),
                        "countryIso": iso,
                        "value": count / max,
                        "label": c.get("name").cloned().unwrap_or(Value::Null),
                        "data": c,
                    })
                })
                .collect();
            json!({"id": "risk", "name": "Event Density", "type": "country-fill", "data": data})
        }
        _ => return None,
    };
    Some(layer)
}

fn layer_meta_name(id: &str) -> &str {
    match id {
        "events" => "Events",
        "markets" => "Markets",
        "conflict" => "Conflict",
        "shipping" => "Shipping",
        "trade" => "Trade",
        "energy" => "Energy",
        "commodities" => "Commodities",
        "economy" => "Economy",
        "weather" => "Earthquakes",
        "fires" => "Fires",
        "companies" => "Companies",
        "risk" => "Risk",
        "portfolio" => "Portfolio",
        other => other,
    }
}

async fn get_layer(
    State(state): State<InvestorStateState>,
    Path(layer_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !ALL_LAYERS.contains(&layer_id.as_str()) {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "unknown_layer", "layer": layer_id})),
        )
            .into_response();
    }
    let hours = hours_from(&query);
    let state_value = assemble_state(&state.db, hours).await;
    let provenance = state_value
        .get("status")
        .and_then(|s| s.get("provenance"))
        .cloned()
        .unwrap_or(json!("UNAVAILABLE"));
    match build_layer(&layer_id, &state_value) {
        Some(layer) => {
            let mut obj = Map::new();
            obj.insert("id".into(), layer.get("id").cloned().unwrap_or(json!(layer_id)));
            obj.insert("name".into(), layer.get("name").cloned().unwrap_or(json!(layer_id)));
            obj.insert("type".into(), layer.get("type").cloned().unwrap_or(json!("scatter")));
            obj.insert("data".into(), layer.get("data").cloned().unwrap_or(json!([])));
            obj.insert("provenance".into(), provenance);
            Json(Value::Object(obj)).into_response()
        }
        None => Json(json!({
            "id": layer_id,
            "name": layer_meta_name(&layer_id),
            "data": [],
            "provenance": "UNAVAILABLE",
            "note": "Layer has no data in this window.",
        }))
        .into_response(),
    }
}

async fn post_layer(
    State(state): State<InvestorStateState>,
    Path(layer_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let rate_key = format!("investor-eye:refresh:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 6, Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "rate_limited", "retryAfterSec": retry_after})),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    if !ALL_LAYERS.contains(&layer_id.as_str()) {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "unknown_layer", "layer": layer_id})),
        )
            .into_response();
    }
    let hours = hours_from(&query);
    let state_value = assemble_state(&state.db, hours).await;
    Json(json!({
        "ok": true,
        "generatedAt": state_value.get("generatedAt").cloned().unwrap_or(Value::Null),
        "provenance": state_value.get("status").and_then(|s| s.get("provenance")).cloned().unwrap_or(json!("UNAVAILABLE")),
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: &str, event_type: &str, severity: &str, countries: &[&str], channels: &[&str], lon: f64, lat: f64) -> Value {
        json!({
            "id": id,
            "dedupKey": id,
            "title": format!("Event {id}"),
            "eventType": event_type,
            "severity": severity,
            "countries": countries,
            "channels": channels,
            "commodities": ["Crude Oil"],
            "lon": lon,
            "lat": lat,
            "geoMethod": "provider",
            "publishedAt": "2026-12-21T10:00:00.000Z",
        })
    }

    #[test]
    fn country_summaries_sort_and_join_markets() {
        let events = vec![
            event("e1", "conflict", "high", &["US", "IR"], &[], -98.5, 39.8),
            event("e2", "conflict", "medium", &["US"], &[], -98.5, 39.8),
        ];
        let markets = vec![json!({"marketId":"US","iso2":"US","name":"United States","symbol":"S&P 500","price":1.0,"changePct":0.0,"provenance":"LIVE"})];
        let countries = build_country_summaries(&events, &markets);
        assert_eq!(countries[0]["iso2"], "US");
        assert_eq!(countries[0]["eventCount"], 2);
        assert_eq!(countries[0]["markets"].as_array().unwrap().len(), 1);
        assert_eq!(countries[1]["iso2"], "IR");
        assert_eq!(countries[1]["eventCount"], 1);
        assert_eq!(countries[1]["markets"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn domain_layers_filter_by_type_channel_category_and_country_pair() {
        let events = vec![
            event("c1", "conflict", "high", &["US", "IR"], &["Defense & Aerospace"], 1.0, 2.0),
            event("s1", "other", "medium", &["US", "CN"], &["Shipping & Logistics"], 3.0, 4.0),
            event("w1", "natural_disaster", "low", &["JP"], &[], 5.0, 6.0),
            event("f1", "natural_disaster", "critical", &["BR"], &[], 7.0, 8.0),
        ];
        let mut f1 = events[3].clone();
        f1["category"] = json!("fire");
        let mut w1 = events[2].clone();
        w1["category"] = json!("earthquake");
        let all = vec![events[0].clone(), events[1].clone(), w1, f1];
        let state = json!({
            "status": {"provenance": "LIVE"},
            "events": all,
            "countries": [
                {"iso2":"US","name":"United States","lon":-98.5,"lat":39.8,"eventCount":2},
                {"iso2":"IR","name":"Iran","lon":53.7,"lat":32.4,"eventCount":1},
                {"iso2":"CN","name":"China","lon":104.2,"lat":35.9,"eventCount":1}
            ]
        });
        let conflict = build_layer("conflict", &state).unwrap();
        assert_eq!(conflict["data"].as_array().unwrap().len(), 1);
        assert_eq!(conflict["data"][0]["value"], 0.75);
        let shipping = build_layer("shipping", &state).unwrap();
        assert_eq!(shipping["data"].as_array().unwrap().len(), 1);
        let trade = build_layer("trade", &state).unwrap();
        assert_eq!(trade["type"], "lines");
        assert_eq!(trade["data"].as_array().unwrap().len(), 1);
        assert_eq!(trade["data"][0]["data"]["fromIso"], "US");
        assert_eq!(trade["data"][0]["data"]["toIso"], "CN");
        assert_eq!(build_layer("weather", &state).unwrap()["data"].as_array().unwrap().len(), 1);
        assert_eq!(build_layer("fires", &state).unwrap()["data"].as_array().unwrap().len(), 1);
        let risk = build_layer("risk", &state).unwrap();
        assert_eq!(risk["data"].as_array().unwrap().len(), 3);
        assert_eq!(risk["data"][0]["value"], 1.0);
        assert!(build_layer("events", &state).is_none());
    }

    #[test]
    fn state_payload_marks_unavailable_when_no_events_or_markets() {
        let state = build_state_payload(24.0, Vec::new(), Vec::new(), "UNAVAILABLE", &[]);
        assert_eq!(state["status"]["provenance"], "UNAVAILABLE");
        assert_eq!(state["eventsUnavailable"], true);
        assert_eq!(state["events"].as_array().unwrap().len(), 0);
        assert_eq!(state["countries"].as_array().unwrap().len(), 0);
        assert_eq!(state["status"]["sources"].as_array().unwrap().len(), 5);
        assert_eq!(state["status"]["sources"][0]["state"], "configured");

        let events = vec![event("e1", "conflict", "high", &["US"], &[], 1.0, 2.0)];
        let state = build_state_payload(24.0, events, Vec::new(), "UNAVAILABLE", &[]);
        assert_eq!(state["status"]["provenance"], "LIVE");
        assert_eq!(state["eventsUnavailable"], false);
        assert_eq!(state["countries"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn layer_route_rejects_unknown_layer() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-state-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = be_db::JddsDb::open(&path, true).await.unwrap();
        let app = build_investor_state_router(db.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let resp = reqwest::get(format!("http://{addr}/api/investor-eye/layers/nope"))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        let body: Value = resp.json().await.unwrap();
        assert_eq!(body["error"], "unknown_layer");
        assert_eq!(body["layer"], "nope");
        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
